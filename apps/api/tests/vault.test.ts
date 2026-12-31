import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "node:net";
import { once } from "node:events";
import { scan } from "../src/modules/documents/inspection.js";
import type { Role } from "@prisma/client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { issueSession } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";
import { readDocument, remove } from "../src/modules/documents/storage.js";

const fixture = Buffer.from("%PDF-1.4\n% confidential test document\n%%EOF\n");

async function account(householdId: string, role: Role) {
  const user = await prisma.user.create({
    data: { email: randomUUID() + "@example.org", householdId, role, mfaSecret: "test" },
  });
  const { token } = await issueSession(prisma, { householdId, role, sub: user.id });
  return { cookie: config.cookie.name + "=" + token, id: user.id };
}

test("vault encrypts files, restricts downloads and grants by family and role", async t => {
  assert.equal(config.env, "test");
  const client = request(createApp());
  const primary = await prisma.household.create({ data: { name: "Test vault" } });
  const other = await prisma.household.create({ data: { name: "Other vault" } });
  const owner = await account(primary.id, "OWNER");
  const admin = await account(primary.id, "ADMIN");
  const advisor = await account(primary.id, "ADVISOR");
  const secondAdvisor = await account(primary.id, "ADVISOR");
  const member = await account(primary.id, "MEMBER");
  const viewer = await account(primary.id, "VIEWER");
  const outsider = await account(other.id, "MEMBER");
  const outsideOwner = await account(other.id, "OWNER");
  const otherMember = await prisma.member.create({ data: { householdId: other.id, fullName: "Other" } });
  const folder = join(config.dataDir, "documents");
  const post = (cookie: string, url = "") =>
    client.post("/api/documents" + url).set("Cookie", cookie).set("Origin", config.webOrigin);
  const upload = (cookie: string) => post(cookie).field("title", "Private").attach("file", fixture, "private.pdf");
  const list = (cookie: string) => client.get("/api/documents").set("Cookie", cookie);

  await upload(member.cookie).expect(403);
  await list(viewer.cookie).expect(403);
  await post(owner.cookie).field("title", "Invalid").attach("file", fixture, "file.png").expect(415);
  const result = await upload(advisor.cookie).expect(201);
  assert(!("storageKey" in result.body));
  const { id, updatedAt } = result.body;
  const row = await prisma.document.findUniqueOrThrow({ where: { id } });
  t.after(async () => {
    await prisma.document.delete({ where: { id } });
    await remove(row);
  });
  assert.equal(row.encryptionVersion, 1);
  const encrypted = await readFile(join(folder, row.storageKey + ".v1"));
  assert(!encrypted.includes(fixture));
  await assert.rejects(readDocument({ ...row, householdId: other.id }));
  assert.deepEqual(await readDocument(row), fixture);
  const previous = await readdir(folder);
  await post(owner.cookie).field("title", "Invalid link").field("relatedMemberId", otherMember.id)
    .attach("file", fixture, "private.pdf").expect(400);
  assert.deepEqual(await readdir(folder), previous);

  const get = (cookie: string) => client.get(`/api/documents/${id}/download`).set("Cookie", cookie);
  const grant = (cookie: string, readerIds: string[], revision = updatedAt) =>
    post(cookie, `/${id}/readers`).send({ readerIds, updatedAt: revision });
  const readers = [member, secondAdvisor];
  const readerIds = readers.map(reader => reader.id);
  const managerView = async () => (await list(owner.cookie).expect(200)).body[0];
  const assertNotShared = async () => {
    for (const reader of readers) {
      assert.deepEqual((await list(reader.cookie).expect(200)).body, []);
      await get(reader.cookie).expect(404);
    }
  };
  await assertNotShared();
  await get(outsideOwner.cookie).expect(404);
  assert.deepEqual((await list(outsideOwner.cookie).expect(200)).body, []);
  await grant(outsideOwner.cookie, []).expect(409);
  await get(viewer.cookie).expect(403);
  await grant(member.cookie, []).expect(403);
  await grant(advisor.cookie, [member.id]).expect(403);
  await grant(admin.cookie, [outsider.id]).expect(400);
  await grant(admin.cookie, [viewer.id]).expect(400);
  await grant(admin.cookie, readerIds).expect(204);
  await grant(admin.cookie, []).expect(409);
  for (const person of [...readers, advisor, owner, admin]) {
    const [doc] = (await list(person.cookie).expect(200)).body;
    assert.equal(doc.id, id);
    if (person === owner || person === admin) {
      assert.equal(doc.uploadedById, advisor.id);
      assert.deepEqual(new Set(doc.readerIds), new Set(readerIds));
    } else {
      assert(!("readerIds" in doc || "uploadedById" in doc));
    }
    const response = await get(person.cookie).expect(200);
    assert.deepEqual(response.body, fixture);
    assert.equal(response.headers["content-disposition"], 'attachment; filename="document.pdf"');
    assert.equal(response.headers["content-type"], "application/octet-stream");
    assert.match(response.headers["cache-control"], /no-store/);
  }
  await grant(owner.cookie, [], (await managerView()).updatedAt).expect(204);
  await assertNotShared();
  assert.equal((await list(advisor.cookie).expect(200)).body[0].id, id);
  await get(advisor.cookie).expect(200);

  // Existing suspended readers may be retained or removed, but never newly added.
  await grant(owner.cookie, readerIds, (await managerView()).updatedAt).expect(204);
  await prisma.user.updateMany({ where: { id: { in: readerIds } }, data: { status: "SUSPENDED" } });
  await grant(admin.cookie, readerIds, (await managerView()).updatedAt).expect(204);
  assert.deepEqual(new Set((await managerView()).readerIds), new Set(readerIds));
  for (const reader of readers) {
    await list(reader.cookie).expect(401);
    await get(reader.cookie).expect(401);
  }
  await grant(admin.cookie, [], (await managerView()).updatedAt).expect(204);
  const cleared = await managerView();
  assert.deepEqual(cleared.readerIds, []);
  for (const reader of readers) await grant(owner.cookie, [reader.id], cleared.updatedAt).expect(400);
  assert.deepEqual((await managerView()).readerIds, []);
  const actions = await prisma.auditLog.findMany({ where: { householdId: primary.id, targetId: id } });
  for (const action of ["document.upload", "document.readers", "document.download.requested", "document.download.sent"]) {
    assert(actions.some(a => a.action === action));
  }
});

test("document titles accept 180 Chinese or English characters and reject 181", async t => {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "Title limits" } });
  const owner = await account(householdId, "OWNER");
  const client = request(createApp());
  const upload = (title: string) => client.post("/api/documents")
    .set("Cookie", owner.cookie).set("Origin", config.webOrigin)
    .field("title", title).attach("file", fixture, "statement.pdf");
  t.after(async () => {
    const rows = await prisma.document.findMany({ where: { householdId } });
    await prisma.document.deleteMany({ where: { householdId } });
    for (const row of rows) await remove(row);
  });
  for (const letter of ["A", "税"]) {
    const title = letter.repeat(180);
    const result = await upload(title).expect(201);
    assert.equal(result.body.title, title);
    await upload(title + letter).expect(400);
  }
  assert.equal(await prisma.document.count({ where: { householdId } }), 2);
  assert.equal(await prisma.auditLog.count({ where: { householdId, action: "document.upload" } }), 2);
});

test("scanner accepts only a clean verdict and sends all file bytes", async t => {
  const responses = ["stream: OK\0", "stream: sample FOUND\0", "stream: ERROR\0", ""];
  const length = Buffer.alloc(4);
  length.writeUInt32BE(fixture.length);
  const expected = Buffer.concat([Buffer.from("zINSTREAM\0"), length, fixture, Buffer.alloc(4)]);
  const server = createServer(socket => {
    let message = Buffer.alloc(0);
    socket.on("data", part => {
      message = Buffer.concat([message, part]);
      if (message.length >= expected.length) {
        assert.deepEqual(message, expected);
        const response = responses.shift();
        assert.notEqual(response, undefined);
        socket.end(response ?? "");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address === "object");
  const inspect = () => scan(fixture, "127.0.0.1", address.port);
  assert.equal(await inspect(), true);
  assert.equal(await inspect(), false);
  await assert.rejects(inspect());
  await assert.rejects(inspect());
});

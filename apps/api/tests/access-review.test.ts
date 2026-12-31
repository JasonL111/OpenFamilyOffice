import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Role, UserStatus } from "@prisma/client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { issueSession } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";

const app = request(createApp());
const review = (id: string) => "/api/documents/access-review/" + id;

async function session({ id, role, householdId }: { id: string; role: Role; householdId: string }) {
  const { token } = await issueSession(prisma, { sub: id, householdId, role });
  return (url: string) => app.get(url).set("Cookie", config.cookie.name + "=" + token);
}

test("access review follows current roles, retained grants and actual document visibility", async t => {
  assert.equal(config.env, "test");
  const { id: home } = await prisma.household.create({ data: { name: "Review" } });
  const { id: other } = await prisma.household.create({ data: { name: "Other" } });
  t.after(async () => {
    await prisma.document.deleteMany({ where: { householdId: { in: [home, other] } } });
  });
  const user = (role: Role, householdId = home) => prisma.user.create({
    data: { householdId, role, email: randomUUID() + "@example.org", mfaSecret: "test" },
  });
  const owner = await session(await user("OWNER"));
  const admin = await session(await user("ADMIN"));
  const { id, email } = await user("ADVISOR");
  const outsider = await user("MEMBER", other);
  await app.get(review(id)).expect(401);
  assert.deepEqual((await owner(review(outsider.id)).expect(404)).body, (await owner(review(randomUUID())).expect(404)).body);
  assert.deepEqual((await admin(review(id)).expect(200)).body.documents, []);

  const additional = await user("MEMBER");
  const document = async (title: string, uploadedById: string | null, readerIds: string[],
    day = 2, householdId = home, encryptionVersion = 1) => {
    const createdAt = new Date(Date.UTC(2026, 0, day)).toISOString();
    const metadata = { id: title + "-" + randomUUID(), title, category: "LEGAL" as const, createdAt };
    await prisma.document.create({ data: {
      ...metadata, householdId, encryptionVersion, uploadedById, readerIds,
      storageKey: randomUUID(), mimeType: "application/pdf", sizeBytes: 100,
    } });
    return { ...metadata, viaRole: false, viaUpload: false, granted: false, allowed: true };
  };
  // Equal timestamps in reverse ID order, with an older record that sorts first by ID.
  const both = await document("D", id, [additional.id, id]);
  const upload = await document("C", id, []);
  const grant = await document("B", null, [id]);
  const unrelated = await document("A", null, [additional.id], 1);
  await document("Legacy", id, [id], 3, home, 0);
  await document("Foreign", outsider.id, [id], 3, other);

  const check = async (role: Role, status: UserStatus, documents: typeof both[]) => {
    const current = await prisma.user.update({ where: { id }, data: { role, status } });
    const report = await (role === "OWNER" ? admin : owner)(review(id)).expect(200);
    assert.deepEqual(report.body, { reader: { id, email, role, status }, documents });
    const get = await session(current);
    if (status === "ACTIVE" && role !== "OWNER" && role !== "ADMIN") await get(review(id)).expect(403);
    const list = await get("/api/documents").expect(status !== "ACTIVE" ? 401 : role === "VIEWER" ? 403 : 200);
    const visible = list.status === 200 ? list.body.map((d: { id: string }) => d.id).sort() : [];
    assert.deepEqual(visible, documents.filter(d => d.allowed).map(d => d.id).sort());
  };
  const grants = [grant, both].map(doc => ({ ...doc, granted: true }));
  const advisor = [grants[0], { ...upload, viaUpload: true }, { ...grants[1], viaUpload: true }];
  const managers = [grants[0], upload, grants[1], unrelated].map(doc => ({ ...doc, viaRole: true }));
  const blocked = (docs: typeof both[]) => docs.map(doc => ({ ...doc, allowed: false }));
  await check("ADVISOR", "ACTIVE", advisor);
  await check("ADVISOR", "SUSPENDED", blocked(advisor));
  await check("ADVISOR", "ACTIVE", advisor);
  await check("MEMBER", "ACTIVE", grants);
  await check("MEMBER", "INVITED", blocked(grants));
  await check("VIEWER", "ACTIVE", blocked(grants));
  await check("ADMIN", "ACTIVE", managers);
  await check("ADMIN", "SUSPENDED", blocked(managers));
  await check("OWNER", "ACTIVE", managers);
});

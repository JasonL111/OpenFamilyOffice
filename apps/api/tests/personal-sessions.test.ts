import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, test } from "node:test";
import type { Role } from "@prisma/client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { newSecret, sealSecret } from "../src/auth/mfa.js";
import { privileged, randomToken, tokenHash } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";

before(() => {
  assert.equal(config.env, "test");
  assert.match(new URL(process.env.DATABASE_URL!).searchParams.get("schema") ?? "", /^test_[a-f0-9]{32}$/);
});

const app = request(createApp());
const path = "/api/auth/sessions";
const revokePath = path + "/revoke-others";
const read = (cookie: string) => app.get(path).set("Cookie", cookie);
const revoke = (cookie: string) => app.post(revokePath).set("Cookie", cookie).set("Origin", config.webOrigin);

async function user(role: Role, householdId?: string) {
  const id = randomUUID();
  return prisma.user.create({ data: {
    id, role, email: id + "@example.org", mfaSecret: privileged(role) ? sealSecret(newSecret(), id) : null,
    household: householdId ? { connect: { id: householdId } } : { create: { name: "Session test" } },
  } });
}

async function session(actor: { id: string; householdId: string; role: Role }, expiresAt = new Date(Date.now() + 3600_000)) {
  const token = randomToken();
  const where = { tokenHash: tokenHash(token) };
  await prisma.session.create({ data: {
    ...where, userId: actor.id, householdId: actor.householdId, role: actor.role, expiresAt,
  } });
  return { cookie: config.cookie.name + "=" + token, expiresAt: expiresAt.toISOString(), where };
}

test("self-service revokes only other valid sessions and audits the actual count once", async () => {
  const owner = await user("OWNER");
  const current = await session(owner);
  const others = await Promise.all([session(owner), session(owner)]);
  const peer = await session(await user("MEMBER", owner.householdId));
  const foreign = await user("ADVISOR");
  const outsider = await session(foreign);
  const invalid = await Promise.all([
    session(owner, new Date(Date.now() - 1000)),
    session({ ...owner, role: "MEMBER" }),
    session({ ...owner, householdId: foreign.householdId }),
  ]);
  const invite = await prisma.inviteToken.create({ data: {
    householdId: owner.householdId, createdById: owner.id, email: randomUUID() + "@example.org",
    tokenHash: tokenHash(randomToken()), expiresAt: new Date(current.expiresAt),
  } });
  const summary = (otherSessions: number) => read(current.cookie).expect("Cache-Control", /no-store/)
    .expect(200, { expiresAt: current.expiresAt, otherSessions });
  await summary(2);
  await app.post(revokePath).set("Cookie", current.cookie).expect(403);
  await app.post(revokePath).set("Cookie", current.cookie).set("Origin", "https://other.invalid").expect(403);
  await revoke(current.cookie).send({ userId: foreign.id }).expect(400);
  await summary(2);
  const result = await revoke(current.cookie).expect(200, { revoked: 2 });
  assert.equal(result.headers["set-cookie"], undefined);
  await summary(0);
  await revoke(current.cookie).send({}).expect(200, { revoked: 0 });
  for (const { cookie } of others) await read(cookie).expect(401);
  for (const { cookie } of [peer, outsider]) await read(cookie).expect(200);
  for (const { where } of invalid) assert.equal(await prisma.session.count({ where }), 1);
  assert.equal(await prisma.inviteToken.count({ where: invite }), 1);
  assert.equal(await prisma.user.count({ where: { id: owner.id, mfaSecret: owner.mfaSecret } }), 1);
  assert.deepEqual(await prisma.auditLog.findMany({
    where: { householdId: owner.householdId, action: "auth.sessions.revoke-others" },
    select: { userId: true, targetType: true, targetId: true, metadata: true },
  }), [{ userId: owner.id, targetType: "User", targetId: owner.id, metadata: { revoked: 2 } }]);
});

test("missing, expired, suspended and unenrolled privileged sessions cannot read or revoke", async () => {
  await app.get(path).expect(401);
  await app.post(revokePath).set("Origin", config.webOrigin).expect(401);
  const actor = await user("ADMIN");
  const valid = await session(actor);
  const expired = await session(actor, new Date(Date.now() - 1000));
  await read(expired.cookie).expect(401);
  await revoke(expired.cookie).expect(401);
  await read(valid.cookie).expect(200, { expiresAt: valid.expiresAt, otherSessions: 0 });
  for (const data of [{ status: "SUSPENDED" as const }, { status: "ACTIVE" as const, mfaSecret: null }]) {
    await prisma.user.update({ where: { id: actor.id }, data });
    // Seed stale rows after the revocation trigger so authentication itself is exercised.
    const stale = await session(actor);
    const other = await session(actor);
    await read(stale.cookie).expect(401);
    await revoke(stale.cookie).expect(401);
    assert.equal(await prisma.session.count({ where: other.where }), 1);
  }
});

test("competing self-service requests leave the winning viewer session active", async () => {
  const actor = await user("VIEWER");
  const pair = await Promise.all([session(actor), session(actor)]);
  const replies = await Promise.all(pair.map(s => revoke(s.cookie)));
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 401]);
  const winner = replies.findIndex(r => r.status === 200);
  assert.deepEqual(replies[winner].body, { revoked: 1 });
  await read(pair[winner].cookie).expect(200, { expiresAt: pair[winner].expiresAt, otherSessions: 0 });
  await read(pair[1 - winner].cookie).expect(401);
  assert.equal(await prisma.auditLog.count({ where: { userId: actor.id, action: "auth.sessions.revoke-others" } }), 1);
});

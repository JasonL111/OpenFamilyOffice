import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { issueSession, tokenHash } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";

const email = () => randomUUID() + "@example.org";
const app = request(createApp());

async function fixture() {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "Access changes" } });
  const owner = await prisma.user.create({ data: { householdId, role: "OWNER", email: email(), mfaSecret: "test" } });
  const target = await prisma.user.create({
    data: { householdId, role: "ADMIN", email: email(), mfaSecret: "test" },
    select: { id: true, email: true, role: true, status: true },
  });
  const { token } = await issueSession(prisma, { sub: owner.id, role: owner.role, householdId });
  const post = (id: string, action: string, body: object) =>
    app.post(`/api/auth/users/${id}/${action}`).set("Origin", config.webOrigin)
      .set("Cookie", config.cookie.name + "=" + token).send(body);
  const { id, ...expected } = target;
  const account = () => prisma.user.findUniqueOrThrow({ where: { id }, select: { email: true, role: true, status: true } });
  const login = () => issueSession(prisma, { sub: target.id, role: target.role, householdId });
  const sessions = () => prisma.session.count({ where: { userId: target.id } });
  const events = () => prisma.auditLog.findMany({
    where: { householdId }, orderBy: { createdAt: "asc" },
    select: { userId: true, targetType: true, targetId: true, action: true, metadata: true },
  });
  const invite = await prisma.inviteToken.create({ data: {
    createdById: target.id, householdId, email: email(), tokenHash: tokenHash(randomUUID()),
    expiresAt: new Date(Date.now() + 3600_000),
  } });
  const invitation = () => prisma.inviteToken.findUniqueOrThrow({ where: { id: invite.id } });
  return { owner, target, expected, account, post, login, sessions, events, invite, invitation };
}

test("stale or incomplete account confirmations cannot alter access, invitations or audit history", async () => {
  const { owner, target, expected, account, post, login, sessions, events, invite, invitation } = await fixture();
  const foreign = await prisma.user.create({ data: { email: email(), household: { create: { name: "Other" } } } });
  const invited = await prisma.user.create({ data: { householdId: owner.householdId, email: email(), status: "INVITED" } });
  await login();
  for (const action of ["status", "revoke-sessions"]) {
    const send = (expected: object, id = target.id) =>
      post(id, action, action === "status" ? { status: "SUSPENDED", expected } : { expected });
    for (const change of [{ email: email() }, { role: "MEMBER" }, { status: "SUSPENDED" }]) {
      await send({ ...expected, ...change }).expect(409);
    }
    for (const key of Object.keys(expected)) {
      await send(Object.fromEntries(Object.entries(expected).filter(([name]) => name !== key))).expect(400);
    }
    for (const id of [foreign.id, owner.id, invited.id, randomUUID()]) await send(expected, id).expect(404);
  }
  assert.deepEqual(await account(), expected);
  assert.equal(await sessions(), 1);
  assert.deepEqual(await invitation(), invite);
  assert.deepEqual(await events(), []);
});

test("one concurrent suspension wins, restoration requires the new state and does not restore sessions or invites", async () => {
  const { owner, target, expected, account, post, login, sessions, events, invite, invitation } = await fixture();
  const subject = { userId: owner.id, targetType: "User", targetId: target.id };
  const suspend = () => post(target.id, "status", { status: "SUSPENDED", expected });
  await login();
  await login();
  const results = await Promise.all([suspend(), suspend()]);
  assert.deepEqual(results.map(r => r.status).sort(), [204, 409]);
  const expired = await invitation();
  assert(expired.expiresAt <= new Date() && expired.expiresAt < invite.expiresAt);
  assert.equal(await sessions(), 0);
  const suspended = { ...subject, action: "auth.status", metadata: { status: "SUSPENDED" } };
  await post(target.id, "status", { status: "ACTIVE", expected }).expect(409);
  assert.deepEqual(await events(), [suspended]);
  const current = { ...expected, status: "SUSPENDED" };
  assert.deepEqual(await account(), current);
  await post(target.id, "status", { status: "ACTIVE", expected: current }).expect(204);
  assert.deepEqual(await account(), expected);
  assert.equal(await sessions(), 0);
  await login();
  await post(target.id, "revoke-sessions", { expected: current }).expect(409);
  assert.equal(await sessions(), 1);
  await post(target.id, "revoke-sessions", { expected }).expect(204);
  assert.equal(await sessions(), 0);
  assert.deepEqual(await invitation(), expired);
  assert.deepEqual(await events(), [
    suspended,
    { ...subject, action: "auth.status", metadata: { status: "ACTIVE" } },
    { ...subject, action: "auth.sessions.revoke", metadata: null },
  ]);
});

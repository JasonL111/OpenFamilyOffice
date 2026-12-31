import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Secret, TOTP } from "otpauth";
import request from "supertest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";
import { newSecret, sealSecret } from "../src/auth/mfa.js";
import { hashPassword } from "../src/auth/password.js";
import { issueSession, tokenHash } from "../src/auth/session.js";

const email = () => randomUUID() + "@example.org";
const password = randomUUID();
const app = request(createApp());
const otp = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret) }).generate();
const cookie = (r: request.Response) => r.get("Set-Cookie")![0].split(";")[0];
const post = (path: string, session?: string) => {
  const req = app.post("/api/auth" + path).set("Origin", config.webOrigin);
  return session ? req.set("Cookie", session) : req;
};
const me = (session: string) => app.get("/api/auth/me").set("Cookie", session);

async function fixture() {
  assert.equal(config.env, "test");
  const id = randomUUID();
  const secret = newSecret();
  const owner = await prisma.user.create({
    data: {
      id, role: "OWNER", email: email(), passwordHash: await hashPassword(password),
      mfaSecret: sealSecret(secret, id), household: { create: { name: "Auth test" } },
    },
  });
  const { token } = await issueSession(prisma, { sub: id, role: owner.role, householdId: owner.householdId });
  return { owner, secret, ownerCookie: config.cookie.name + "=" + token };
}

test("owner login requires a fresh OTP, audits failures and revokes the session on logout", async () => {
  const { owner, secret } = await fixture();
  const credentials = { email: owner.email, password };
  await post("/login").send(credentials).expect(401);
  const code = otp(secret);
  const login = await post("/login").send({ ...credentials, otp: code }).expect(200);
  const session = cookie(login);
  assert.match(login.get("Set-Cookie")![0], /HttpOnly/);
  assert(!("mfaSecret" in login.body));
  await me(session).expect(200);
  await post("/login").send({ ...credentials, otp: code }).expect(401);
  await app.post("/api/auth/logout").set("Cookie", session).set("Origin", "https://other.invalid").expect(403);
  await post("/logout", session).expect(204);
  await me(session).expect(401);
  const failures = await prisma.auditLog.count({
    where: { householdId: owner.householdId, action: "auth.login.failed" },
  });
  assert.equal(failures, 2);
});

test("email-bound invites are single-use under concurrency; suspend, restore and role changes revoke sessions", async () => {
  const { ownerCookie, owner } = await fixture();
  const address = email();
  const credentials = { email: address, password };
  await post("/register").send(credentials).expect(400);
  await post("/invite", ownerCookie).send({ role: "MEMBER" }).expect(400);
  const invite = await post("/invite", ownerCookie).send({ email: address.toUpperCase() }).expect(201);
  const { token, id } = invite.body;
  const row = await prisma.inviteToken.findUniqueOrThrow({ where: { id } });
  assert.equal(row.tokenHash, tokenHash(token));
  const list = await app.get("/api/auth/invites").set("Cookie", ownerCookie).expect(200);
  assert(!("token" in list.body[0]) && !("tokenHash" in list.body[0]));
  await post("/register").send({ ...credentials, token, email: email() }).expect(400);
  const results = await Promise.all([1, 2].map(() => post("/register").send({ ...credentials, token })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 400]);
  const accepted = results.find(r => r.status === 201)!;
  const session = cookie(accepted);
  const path = "/users/" + accepted.body.id;
  await me(session).expect(200);
  await post(path + "/status", session).send({ status: "SUSPENDED" }).expect(403);
  await post("/users/" + owner.id + "/status", ownerCookie).send({ status: "SUSPENDED" }).expect(404);
  await post(path + "/status", ownerCookie).send({ status: "SUSPENDED" }).expect(204);
  await me(session).expect(401);
  await post("/login").send(credentials).expect(401);
  await post(path + "/status", ownerCookie).send({ status: "ACTIVE" }).expect(204);
  await me(session).expect(401);
  const newSession = cookie(await post("/login").send(credentials).expect(200));
  await post(path + "/revoke-sessions", ownerCookie).expect(204);
  await me(newSession).expect(401);
  const stale = cookie(await post("/login").send(credentials).expect(200));
  const where = { id: accepted.body.id };
  await prisma.user.update({ where, data: { role: "VIEWER" } });
  await prisma.user.update({ where, data: { role: "MEMBER" } });
  await me(stale).expect(401);
});

test("administrator invitation requires owner confirmation and authenticator enrollment", async () => {
  const { ownerCookie, secret } = await fixture();
  const address = email();
  const input = { role: "ADMIN", email: address };
  await post("/invite", ownerCookie).send(input).expect(403);
  const invite = await post("/invite", ownerCookie).send({ ...input, otp: otp(secret) }).expect(201);
  const body = { email: address, password, token: invite.body.token };
  const challenge = await post("/register").send(body).expect(202);
  assert(!challenge.headers["set-cookie"]);
  const { enrollment, secret: key } = challenge.body;
  await post("/register").send({ ...body, enrollment: "invalid", otp: otp(key) }).expect(400);
  const admin = await post("/register").send({ ...body, enrollment, otp: otp(key) }).expect(201);
  await me(cookie(admin)).expect(200);
  await post("/invite", cookie(admin)).send({ ...input, email: email() }).expect(403);
  const pending = await post("/invite", cookie(admin)).send({ email: email() }).expect(201);
  await post("/invites/" + pending.body.id + "/revoke", cookie(admin)).expect(204);
  await post("/register").send({ email: pending.body.email, token: pending.body.token, password }).expect(400);

  // The used admin invitation and revoked invitation remain in history.
  // Only the replacement for the same email should still be pending here.
  const { owner: other } = await fixture();
  const createInvite = (createdById: string, householdId: string, expiresAt: Date) =>
    prisma.inviteToken.create({ data: {
      createdById, householdId, expiresAt, email: pending.body.email, tokenHash: tokenHash(randomUUID()),
    } });
  const future = new Date(Date.now() + 3600_000);
  const expired = await createInvite(admin.body.id, admin.body.householdId, new Date(Date.now() - 3600_000));
  const replacement = await createInvite(admin.body.id, admin.body.householdId, future);
  await createInvite(other.id, other.householdId, future);
  const list = (query: string) => app.get("/api/auth/invites" + query).set("Cookie", ownerCookie).expect(200);
  const active = await list("?pending=true");
  const history = await list("");
  const ids = (rows: { id: string }[]) => rows.map(row => row.id).sort();
  assert.deepEqual(ids(active.body), [replacement.id]);
  assert.deepEqual(ids(history.body), [invite.body.id, pending.body.id, expired.id, replacement.id].sort());
  for (const entry of [...active.body, ...history.body]) {
    assert(!("token" in entry) && !("tokenHash" in entry));
  }
});

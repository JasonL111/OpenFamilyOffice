import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { config } from "../src/config.js";
import { openSecret } from "../src/auth/mfa.js";
import { issueSession, randomToken, tokenHash } from "../src/auth/session.js";
import { verifyPassword } from "../src/auth/password.js";

test("offline bootstrap creates one owner and MFA reset revokes active sessions", async t => {
  assert.equal(config.env, "test");
  // Isolate the empty-installation test from other suites and their fixtures.
  const schema = "bootstrap_" + randomUUID().replaceAll("-", "");
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("schema", schema);
  const env = { ...process.env, DATABASE_URL: url.toString() };
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  t.after(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.$disconnect();
  });
  const migrate = spawnSync("prisma", ["migrate", "deploy"], { env });
  assert.equal(migrate.status, 0, "prisma migrate deploy failed for the isolated test schema");

  const email = randomUUID() + "@example.org";
  const password = randomUUID();
  const run = (args: string[], input = "") => spawnSync(process.execPath,
    ["--import", "tsx", "src/auth/bootstrap.ts", ...args], { env, input, encoding: "utf8" });
  const bootstrap = run([email], password + "\n");
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  const owner = await db.user.findUniqueOrThrow({ where: { email } });
  assert.equal(owner.role, "OWNER");
  assert(await verifyPassword(password, owner.passwordHash!));
  const secret = openSecret(owner.mfaSecret!, owner.id);
  assert(bootstrap.stdout.includes(secret));
  assert(!bootstrap.stdout.includes(password));
  assert.equal(run([randomUUID() + "@example.org"], password).status, 1);
  assert.equal(await db.user.count(), 1);

  await issueSession(db, { sub: owner.id, role: owner.role, householdId: owner.householdId });
  const reset = run(["--reset-mfa", email]);
  assert.equal(reset.status, 0, reset.stderr);
  const updated = await db.user.findUniqueOrThrow({ where: { email } });
  const newSecret = openSecret(updated.mfaSecret!, updated.id);
  assert(newSecret !== secret && reset.stdout.includes(newSecret));
  assert.equal(await db.session.count(), 0);
  assert.equal(await db.auditLog.count(), 2);

  await t.test("password reset preserves identity and MFA, revoking only the issuer's outstanding access", async () => {
    const { householdId } = owner;
    const before = await db.user.update({
      where: { email }, data: { mfaLastStep: 12345, status: "SUSPENDED", role: "ADMIN" },
    });
    const other = await db.user.create({
      data: { householdId, email: randomUUID() + "@example.org", role: "ADMIN" },
    });
    // Even stale rows for a suspended user must be removed without reactivating it.
    for (const user of [before, before, other]) {
      await issueSession(db, { sub: user.id, role: user.role, householdId });
    }
    const expiresAt = new Date(Date.now() + 3600_000);
    const invite = (createdById: string, usedAt: Date | null = null) => db.inviteToken.create({
      data: {
        createdById, householdId, email: randomUUID() + "@example.org",
        tokenHash: tokenHash(randomToken()), expiresAt, usedAt,
      },
    });
    const pending = await invite(owner.id);
    const used = await invite(owner.id, new Date());
    const unrelated = await invite(other.id);
    const args = ["--reset-password", email];
    assert.equal(run(args, "short\n").status, 1);
    assert.equal(await db.session.count(), 3);

    const replacement = randomUUID();
    const result = run(args, replacement + "\n");
    assert.equal(result.status, 0, result.stderr);
    for (const value of [replacement, newSecret]) {
      assert(!result.stdout.includes(value) && !result.stderr.includes(value));
    }
    const after = await db.user.findUniqueOrThrow({ where: { email } });
    assert(await verifyPassword(replacement, after.passwordHash!));
    assert(!await verifyPassword(password, after.passwordHash!));
    assert.equal(after.role, before.role);
    assert.equal(after.status, before.status);
    assert.equal(after.mfaSecret, before.mfaSecret);
    assert.equal(after.mfaLastStep, before.mfaLastStep);
    assert.equal(await db.session.count({ where: { userId: owner.id } }), 0);
    assert.equal(await db.session.count({ where: { userId: other.id } }), 1);
    const readInvite = (id: string) => db.inviteToken.findUniqueOrThrow({ where: { id } });
    assert((await readInvite(pending.id)).expiresAt <= new Date());
    assert.deepEqual(await readInvite(used.id), used);
    assert.deepEqual(await readInvite(unrelated.id), unrelated);
    assert.equal(await db.auditLog.count({
      where: { householdId, action: "auth.password.reset", targetType: "User", targetId: owner.id },
    }), 1);
  });
});

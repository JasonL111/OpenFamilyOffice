import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { config } from "../src/config.js";
import { openSecret } from "../src/auth/mfa.js";
import { issueSession } from "../src/auth/session.js";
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
});

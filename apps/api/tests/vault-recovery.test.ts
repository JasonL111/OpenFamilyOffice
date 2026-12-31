import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

test("vault migration verifies existing copies and retains originals until explicit, verified purge", async t => {
  assert.equal(process.env.NODE_ENV, "test");
  assert(process.env.TEST_DATABASE_URL, "A disposable test database is required");
  const schema = "vault_" + randomUUID().replaceAll("-", "");
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.searchParams.set("schema", schema);
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  const dir = await mkdtemp(join(tmpdir(), "ofo-vault-recovery-"));
  t.after(async () => {
    try {
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await db.$disconnect();
      await rm(dir, { recursive: true, force: true });
    }
  });
  const key = () => randomBytes(32).toString("base64");
  const env = {
    ...process.env, DATABASE_URL: url.toString(), DATA_DIR: dir, CLAMAV_HOST: "",
    VAULT_KEY_FILE: "", MFA_KEY_FILE: "", VAULT_KEY: key(), MFA_KEY: key(),
  };
  const deploy = spawnSync("prisma", ["migrate", "deploy"], { env, encoding: "utf8" });
  assert.equal(deploy.status, 0, deploy.stderr);
  const run = (args: string[], expected = 0, vaultKey = env.VAULT_KEY) => {
    const result = spawnSync(process.execPath,
      ["--import", "tsx", "src/modules/documents/migrate.ts", ...args],
      { env: { ...env, VAULT_KEY: vaultKey }, encoding: "utf8" });
    assert.equal(result.status, expected, result.stderr || result.stdout);
    if (expected) assert.match(result.stderr, /Vault migration stopped/);
  };

  const household = await db.household.create({ data: { name: "Recovery fixture" } });
  const original = randomBytes(128);
  const item = await db.document.create({ data: {
    householdId: household.id, title: "Legacy file", mimeType: "application/octet-stream",
    storageKey: randomUUID(), sizeBytes: original.length,
  } });
  const where = { id: item.id };
  const version = async () => (await db.document.findUniqueOrThrow({ where })).encryptionVersion;
  const events = (action: string) => db.auditLog.count({ where: { action, targetId: item.id } });
  const legacy = join(dir, "documents", item.storageKey);
  const sealed = legacy + ".v1";
  await mkdir(join(dir, "documents"));
  await writeFile(legacy, original);
  const purge = ["--purge-legacy"];
  run(purge, 1);
  assert.equal(await version(), 0);
  assert.deepEqual(await readFile(legacy), original);

  run([]);
  assert.equal(await version(), 1);
  const encrypted = await readFile(sealed);
  assert(!encrypted.includes(original));
  run([]);
  assert.deepEqual(await readFile(sealed), encrypted);
  assert.deepEqual(await readFile(legacy), original);
  assert.equal(await events("document.migrated"), 1);

  run([], 1, key());
  run(purge, 1, key());
  assert.deepEqual(await readFile(legacy), original);
  assert.deepEqual(await readFile(sealed), encrypted);

  // Model an interruption after writing the new file but before committing
  // the metadata. An existing copy can be reused only if its contents match.
  await db.document.update({ where, data: { encryptionVersion: 0 } });
  const changed = randomBytes(original.length);
  await writeFile(legacy, changed);
  run([], 1);
  assert.equal(await version(), 0);
  assert.deepEqual(await readFile(legacy), changed);
  assert.deepEqual(await readFile(sealed), encrypted);
  await writeFile(legacy, original);
  run([]);
  assert.equal(await version(), 1);
  assert.deepEqual(await readFile(sealed), encrypted);

  // A same-size mismatch on either side must stop deletion.
  await writeFile(legacy, changed);
  run(purge, 1);
  assert.deepEqual(await readFile(legacy), changed);
  assert.deepEqual(await readFile(sealed), encrypted);
  await writeFile(legacy, original);
  await writeFile(sealed, randomBytes(encrypted.length));
  run(purge, 1);
  assert.deepEqual(await readFile(legacy), original);
  assert.equal(await events("document.purge.requested"), 0);

  await writeFile(sealed, encrypted);

  // A mismatch later in the traversal must also preserve the first original.
  const later = await db.document.create({ data: {
    id: item.id + "2", householdId: household.id, title: "Second legacy file",
    mimeType: item.mimeType, storageKey: randomUUID(), sizeBytes: original.length,
  } });
  const laterPath = join(dir, "documents", later.storageKey);
  await writeFile(laterPath, original);
  run([]);
  await writeFile(laterPath, changed);
  run(purge, 1);
  assert.deepEqual(await readFile(legacy), original);
  assert.deepEqual(await readFile(laterPath), changed);
  assert.equal(await events("document.purge.requested"), 0);
  await writeFile(laterPath, original);
  run(purge);
  await assert.rejects(readFile(laterPath), { code: "ENOENT" });
  await assert.rejects(readFile(legacy), { code: "ENOENT" });
  run(purge);
  assert.equal(await events("document.purge.requested"), 1);
  assert.deepEqual(await readFile(sealed), encrypted);
});

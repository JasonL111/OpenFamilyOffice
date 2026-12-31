// Use a dedicated disposable PostgreSQL database. Never inherit runtime keys.
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";

if (!process.env.TEST_DATABASE_URL) throw Error("Set TEST_DATABASE_URL to a disposable test database");
const url = new URL(process.env.TEST_DATABASE_URL);
const schema = "test_" + randomUUID().replaceAll("-", "");
url.searchParams.set("schema", schema);
const folder = mkdtempSync(join(tmpdir(), "ofo-tests-"));
const env = {
  ...process.env, NODE_ENV: "test", DATABASE_URL: url.toString(), DATA_DIR: folder,
  WEB_ORIGIN: "http://localhost:5173", COOKIE_SECURE: "false", CLAMAV_HOST: "",
  VAULT_KEY_FILE: "", MFA_KEY_FILE: "",
  VAULT_KEY: randomBytes(32).toString("base64"), MFA_KEY: randomBytes(32).toString("base64"),
};
const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
const run = (bin, args) => spawnSync(bin, args, { env, stdio: "inherit" }).status;
try {
  if (run("prisma", ["migrate", "deploy"]) !== 0) throw Error("Test migrations failed");
  const files = readdirSync("tests").filter(f => f.endsWith(".test.ts")).map(f => join("tests", f));
  process.exitCode = run("tsx", ["--test", "--test-concurrency=1", ...files]) ?? 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
  await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.$disconnect();
}

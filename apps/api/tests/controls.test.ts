import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { deliverBatch } from "../src/audit-export.js";
import { prisma } from "../src/db.js";
import { config } from "../src/config.js";
import { audit } from "../src/middleware/audit.js";
import type { Request } from "express";

test("production config fails closed without HTTPS, separate keys, secure cookies and scanner", () => {
  const run = (patch: NodeJS.ProcessEnv) => spawnSync(process.execPath,
    ["--import", "tsx", "src/config.ts"], {
      env: { ...process.env, NODE_ENV: "production", WEB_ORIGIN: "https://family.example",
        COOKIE_SECURE: "true", CLAMAV_HOST: "scanner", ...patch },
    }).status;
  assert.equal(run({}), 0);
  for (const bad of [
    { WEB_ORIGIN: "http://family.example" }, { COOKIE_SECURE: "false" },
    { VAULT_KEY: "" }, { MFA_KEY: process.env.VAULT_KEY! }, { CLAMAV_HOST: "" },
  ]) assert.equal(run(bad), 1);
});

test("failed audit rolls back the mutation; failed deliveries remain pending", async () => {
  assert.equal(config.env, "test");
  const { id } = await prisma.household.create({ data: { name: "Audit" } });
  const req = { session: { householdId: id, sub: randomUUID(), role: "OWNER" } } as Request;
  await assert.rejects(prisma.$transaction(async tx => {
    await tx.member.create({ data: { householdId: id, fullName: "Pending" } });
    await audit(req, "member.create", undefined, undefined, tx); // missing actor FK
  }), { code: "P2003" });
  assert.equal(await prisma.member.count({ where: { householdId: id } }), 0);
  const endpoint = new URL("https://monitor.example/");
  const row = await prisma.auditLog.create({ data: { householdId: id, action: "test" } });
  await assert.rejects(deliverBatch(endpoint, "test", async () => new Response(null, { status: 503 })));
  assert.equal(await prisma.auditReceipt.count({ where: { eventId: row.id } }), 0);
  const sent = new Set<string>();
  const sink: typeof fetch = async (_, options) => {
    const event = JSON.parse(String(options?.body));
    assert.equal(new Headers(options?.headers).get("Idempotency-Key"), event.id);
    assert(!sent.has(event.id));
    sent.add(event.id);
    return new Response(null, { status: 204 });
  };
  while (await deliverBatch(endpoint, "test", sink) === 100) { /* drain backlog */ }
  assert(sent.has(row.id));
  assert.equal(await deliverBatch(endpoint, "test", sink), 0);
});

test("record rejections do not block new audit events or rotate back into receipts prematurely", async () => {
  assert.equal(config.env, "test");
  const { id } = await prisma.household.create({ data: { name: "Replay test" } });
  const endpoint = new URL("https://monitor.example/");
  const ids = Array.from({ length: 100 }, () => randomUUID());
  await prisma.auditLog.createMany({
    data: ids.map(eventId => ({ id: eventId, householdId: id, action: "retry" })),
  });
  const rejected = new Set<string>();
  const sink: typeof fetch = async (_, options) => {
    const event = JSON.parse(String(options?.body));
    if (event.action === "retry") {
      rejected.add(event.id);
      return new Response(null, { status: 422 });
    }
    return new Response(null, { status: 204 });
  };
  await assert.rejects(deliverBatch(endpoint, "test", sink), /individual records/);
  assert.equal(rejected.size, 100);
  const fresh = await prisma.auditLog.create({ data: { householdId: id, action: "new" } });
  rejected.clear();
  await assert.rejects(deliverBatch(endpoint, "test", sink), /individual records/);
  assert.equal(rejected.size, 20);
  assert(await prisma.auditReceipt.findUnique({ where: { eventId: fresh.id } }));
  assert.equal(await prisma.auditReceipt.count({ where: { eventId: { in: ids } } }), 0);
  const previous = new Set(rejected);
  rejected.clear();
  await assert.rejects(deliverBatch(endpoint, "test", sink), /individual records/);
  assert([...rejected].every(eventId => !previous.has(eventId)));
  const success = async () => new Response(null, { status: 204 });
  for (let i = 0; i < 5; i++) assert.equal(await deliverBatch(endpoint, "test", success), 20);
  assert.equal(await deliverBatch(endpoint, "test", success), 0);
  assert.equal(await prisma.auditReceipt.count({ where: { eventId: { in: ids } } }), 100);
});

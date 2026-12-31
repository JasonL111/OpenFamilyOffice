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

test("record rejections do not block new audit events or rotate back into receipts prematurely", async t => {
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
  const latest = await prisma.auditRejection.findFirstOrThrow({
    where: { eventId: { in: ids } }, orderBy: { lastAttemptAt: "desc" },
  });
  // The worker's clock is five minutes behind the database.
  t.mock.timers.enable({ apis: ["Date"], now: latest.lastAttemptAt.getTime() - 300_000 });
  const retried = new Set<string>();
  for (let round = 0; round < 5; round++) {
    rejected.clear();
    await assert.rejects(deliverBatch(endpoint, "test", sink), /individual records/);
    assert.equal(rejected.size, 20);
    for (const eventId of rejected) retried.add(eventId);
    assert.equal(retried.size, (round + 1) * 20);
    if (!round) assert(await prisma.auditReceipt.findUnique({ where: { eventId: fresh.id } }));
    t.mock.timers.tick(1000);
  }
  t.mock.timers.reset();
  assert.deepEqual(retried, new Set(ids));
  assert.equal(await prisma.auditRejection.count({
    where: { eventId: { in: ids }, attempts: 2, lastStatus: 422, lastAttemptAt: { gte: latest.lastAttemptAt } },
  }), 100);
  assert.equal(await prisma.auditReceipt.count({ where: { eventId: { in: ids } } }), 0);
  const success = async () => new Response(null, { status: 204 });
  for (let i = 0; i < 5; i++) assert.equal(await deliverBatch(endpoint, "test", success), 20);
  assert.equal(await deliverBatch(endpoint, "test", success), 0);
  assert.equal(await prisma.auditReceipt.count({ where: { eventId: { in: ids } } }), 100);
});

test("fresh and rejected events both progress before a rate limit stops delivery", async () => {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "Rate limited audit" } });
  const endpoint = new URL("https://monitor.example/");
  const enqueue = (count: number, action: string) => prisma.auditLog.createMany({
    data: Array.from({ length: count }, () => ({ householdId, action })),
  });
  await enqueue(20, "retry");
  await assert.rejects(deliverBatch(endpoint, "test", async () => new Response(null, { status: 422 })), /individual records/);
  await enqueue(90, "fresh");
  const calls: string[] = [];
  const acknowledged = new Set<string>();
  const sink: typeof fetch = async (_, options) => {
    const { id, action } = JSON.parse(String(options?.body));
    calls.push(action);
    if (calls.length === 11) return new Response(null, { status: 429 });
    assert(!acknowledged.has(id), "an acknowledged event was sent again");
    acknowledged.add(id);
    return new Response(null, { status: 204 });
  };
  await assert.rejects(deliverBatch(endpoint, "test", sink), /did not acknowledge/);
  assert.equal(calls.length, 11);
  assert.equal(calls[0], "fresh");
  assert(calls.slice(0, 10).includes("retry"));
  const receipts = () => prisma.auditReceipt.count({ where: { event: { householdId } } });
  assert.equal(await receipts(), 10);
  assert.equal(await deliverBatch(endpoint, "test", sink), 100);
  assert.equal(await deliverBatch(endpoint, "test", sink), 0);
  assert.equal(acknowledged.size, 110);
  assert.equal(await receipts(), 110);
});

test("response cleanup cannot hide acknowledgements, record rejections or service failures", async () => {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "Interrupted delivery" } });
  const endpoint = new URL("https://monitor.example/");
  const ids = [0, 1, 2, 3].map(i => householdId + "-" + i);
  await prisma.auditLog.createMany({
    data: ids.map(id => ({ id, householdId, action: "interrupted" })),
  });
  const sent: string[] = [];
  await assert.rejects(deliverBatch(endpoint, "test", async (_, options) => {
    sent.push(JSON.parse(String(options?.body)).id);
    const status = [200, 422, 503][sent.length - 1];
    const body = new ReadableStream({
      start(controller) { if (status === 200) controller.error(new Error("body interrupted")); },
      cancel() { throw new Error("cleanup failed"); },
    });
    return new Response(body, { status });
  }), /did not acknowledge/);
  assert.deepEqual(sent, ids.slice(0, 3));
  const where = { eventId: { in: ids } };
  assert.deepEqual(await prisma.auditReceipt.findMany({ where, select: { eventId: true } }),
    [{ eventId: ids[0] }]);
  assert.deepEqual(await prisma.auditRejection.findMany({ where, select: { eventId: true, lastStatus: true } }),
    [{ eventId: ids[1], lastStatus: 422 }]);

  await assert.rejects(deliverBatch(endpoint, "test", async () => { throw new Error("offline"); }), /offline/);
  const replayed: string[] = [];
  const accept: typeof fetch = async (_, options) => {
    const eventId = JSON.parse(String(options?.body)).id;
    assert.equal(new Headers(options?.headers).get("Idempotency-Key"), eventId);
    replayed.push(eventId);
    return new Response(null, { status: 204 });
  };
  assert.equal(await deliverBatch(endpoint, "test", accept), 3);
  assert.deepEqual(replayed.sort(), ids.slice(1));
  assert.equal(await deliverBatch(endpoint, "test", accept), 0);
  assert.equal(await prisma.auditReceipt.count({ where }), 4);
});

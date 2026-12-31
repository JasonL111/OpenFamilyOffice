import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import request from "supertest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";
import { createReadinessProbe, databaseReady } from "../src/readiness.js";

test("internal readiness and public liveness return only uncached status", async () => {
  assert.equal(config.env, "test");
  const app = request(createApp());
  for (const path of ["/ready", "/api/health"]) {
    await app.get(path).expect("Cache-Control", /no-store/).expect(200, { ok: true });
  }
  await app.get("/api/ready").expect(404);
});

test("a read-only connection or missing application schema is not ready", async () => {
  assert.equal(config.env, "test");
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    assert.equal(await databaseReady(tx), false);
  });
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL search_path TO pg_catalog`;
    assert.equal(await databaseReady(tx), false);
  });
  assert.equal(await databaseReady(), true);
});

test("concurrent probes share one check even after the response deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (value: boolean) => void;
  const blocked = new Promise<boolean>(resolve => { finish = resolve; });
  let calls = 0;
  const probe = createReadinessProbe(async () => ++calls === 1 ? blocked : true, 50);
  for (let round = 0; round < 2; round++) {
    const results = Promise.all([probe(), probe(), probe()]);
    await nextTurn();
    t.mock.timers.tick(50);
    assert.deepEqual(await results, [false, false, false]);
    assert.equal(calls, 1);
  }
  finish(true);
  await nextTurn();
  assert.equal(await probe(), true);
  assert.equal(calls, 2);
});

test("a failed check returns only false and does not poison later probes", async () => {
  let attempts = 0;
  const probe = createReadinessProbe(async () => {
    if (++attempts === 1) throw new Error("private diagnostic");
    return attempts > 2;
  }, 100);
  assert.equal(await probe(), false);
  assert.equal(await probe(), false);
  assert.equal(await probe(), true);
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Role } from "@prisma/client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { issueSession } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";

const app = request(createApp());
const quote = (close: string | number, expectedLatestId: string | null = null) =>
  ({ close, currency: "USD", expectedLatestId });

async function actor(householdId: string, role: Role) {
  const { id: sub } = await prisma.user.create({
    data: { email: randomUUID() + "@example.org", householdId, role, mfaSecret: "test" },
  });
  const { token } = await issueSession(prisma, { sub, role, householdId });
  const cookie = config.cookie.name + "=" + token;
  return {
    get: (path = "snapshot") => app.get("/api/portfolio/" + path).set("Cookie", cookie),
    save: (id: string, body: object) => app.post(`/api/portfolio/instruments/${id}/prices`)
      .set("Cookie", cookie).set("Origin", config.webOrigin).send(body),
  };
}

async function fixture() {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "Pricing" } });
  const owner = await actor(householdId, "OWNER");
  const { id: instrumentId } = await prisma.instrument.create({
    data: { householdId, name: "Fund", symbol: "TEST", assetClass: "FUND" },
  });
  const holdings = [];
  for (const name of ["A", "B"]) {
    const account = await prisma.account.create({
      data: { householdId, name, type: "BROKERAGE" }, select: { id: true, name: true, currency: true },
    });
    const { id } = await prisma.holding.create({ data: { householdId, accountId: account.id, instrumentId, quantity: "1" } });
    holdings.push({ id, account });
  }
  const audits = () => prisma.auditLog.findMany({
    where: { householdId, action: "price.create", targetType: "Price" }, select: { targetId: true },
  });
  return { householdId, owner, holdings, instrumentId, audits };
}

test("a shared price is appended once per version and rounded after class aggregation", async () => {
  const { householdId, owner, holdings, instrumentId, audits } = await fixture();
  const admin = await actor(householdId, "ADMIN");
  const missing = (await admin.get().expect(200)).body;
  assert.equal(missing.allocation, null);
  assert.equal(typeof missing.allocationError, "string");
  assert.equal(missing.holdings.length, 2);
  for (const row of missing.holdings) assert.equal(row.latestPrice, null);
  await owner.get("allocation").expect(409);

  const results = await Promise.all([owner, admin].map(user => user.save(instrumentId, quote("-0.005"))));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  const first = results.find(r => r.status === 201)!.body;
  assert.deepEqual(first, { id: first.id, date: new Date(first.date).toISOString(), close: "-0.00500000" });
  await admin.save(instrumentId, quote(1)).expect(409);
  const allocation = { currency: "USD", byClass: { FUND: "-0.01" } };
  const report = (await owner.get().expect(200)).body;
  assert.deepEqual(report.allocation, allocation);
  assert.equal(report.allocationError, null);
  assert.equal(report.holdings.length, 2);
  for (const { id, account } of holdings) {
    assert.deepEqual(report.holdings.find((h: { id: string }) => h.id === id), {
      id, quantity: "1", account, latestPrice: first,
      instrument: { id: instrumentId, name: "Fund", symbol: "TEST", currency: "USD", assetClass: "FUND" },
    });
  }
  const zero = (await admin.save(instrumentId, quote(0, first.id)).expect(201)).body;
  assert.equal(zero.close, "0.00000000");
  assert.equal((await owner.get().expect(200)).body.allocation.byClass.FUND, "0.00");
  await owner.save(instrumentId, quote(1, first.id)).expect(409);
  const max = "99999999999999999999.99999999";
  const last = (await owner.save(instrumentId, quote(max, zero.id)).expect(201)).body;
  assert.equal(last.close, max);
  const history = await prisma.price.findMany({ where: { instrumentId }, orderBy: { date: "asc" } });
  assert.deepEqual(history.map(p => ({ id: p.id, date: p.date.toISOString(), close: p.close.toFixed(8) })), [first, zero, last]);
  assert.deepEqual((await audits()).map(a => a.targetId).sort(), history.map(p => p.id).sort());
  assert.equal(await prisma.valuation.count({ where: { account: { householdId } } }), 0);
  for (const role of ["MEMBER", "ADVISOR", "VIEWER"] as const) {
    const reader = await actor(householdId, role);
    await reader.get().expect(403);
    await reader.save(instrumentId, quote(1, last.id)).expect(403);
    assert.deepEqual((await reader.get("allocation").expect(200)).body,
      { currency: "USD", byClass: { FUND: "200000000000000000000.00" } });
  }
});

test("unavailable instruments, invalid input, inconsistent currencies and future quotes reject writes", async () => {
  const { householdId, owner, instrumentId, holdings, audits } = await fixture();
  const other = await fixture();
  await app.get("/api/portfolio/snapshot").expect(401);
  await app.post(`/api/portfolio/instruments/${instrumentId}/prices`).set("Origin", config.webOrigin).send(quote(1)).expect(401);
  await other.owner.save(instrumentId, quote(1)).expect(404);
  for (const scope of [householdId, null]) {
    const unused = await prisma.instrument.create({ data: { name: "Unused", assetClass: "PRIVATE", householdId: scope } });
    await owner.save(unused.id, quote(1)).expect(404);
  }
  for (const close of ["1".repeat(21), "0.000000001", "NaN", "1e3", 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    await owner.save(instrumentId, quote(close)).expect(400);
  }
  await owner.save(instrumentId, { close: "1", currency: "USD" }).expect(400);
  await owner.save(instrumentId, { close: "1", expectedLatestId: null }).expect(400);
  await owner.save(instrumentId, { ...quote(1), date: new Date().toISOString() }).expect(400);
  await owner.save(instrumentId, { ...quote(1), currency: "EUR" }).expect(409);
  const previous = await prisma.price.create({
    data: { instrumentId, date: new Date("2025-01-01T00:00:00Z"), close: "1" },
  });
  const where = { id: holdings[1].account.id };
  await prisma.account.update({ where, data: { currency: "EUR" } });
  await owner.save(instrumentId, quote(1, previous.id)).expect(409);
  const report = (await owner.get().expect(200)).body;
  assert.equal(report.allocation, null);
  assert.equal(typeof report.allocationError, "string");
  await owner.get("allocation").expect(409);
  await prisma.account.update({ where, data: { currency: "USD" } });
  const future = await prisma.price.create({
    data: { instrumentId, date: new Date(Date.now() + 86_400_000), close: "2" },
  });
  await owner.save(instrumentId, quote(1, future.id)).expect(409);
  await other.owner.get("allocation").expect(409);
  const isolated = (await other.owner.get().expect(200)).body;
  assert.equal(isolated.holdings.length, 2);
  for (const row of isolated.holdings) {
    assert.equal(row.instrument.id, other.instrumentId);
    assert.equal(row.latestPrice, null);
  }
  const history = await prisma.price.findMany({ where: { instrumentId }, orderBy: { date: "asc" } });
  assert.deepEqual(history.map(p => p.id), [previous.id, future.id]);
  assert.deepEqual(await audits(), []);
});

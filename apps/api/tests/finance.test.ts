import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Role } from "@prisma/client";
import request from "supertest";
import { createApp } from "../src/app.js";
import { issueSession } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { prisma } from "../src/db.js";
import { amount, quantity } from "../src/modules/accounts/finance.js";

const snapshot = "/accounts/net-worth/snapshot";

test("reject amounts or quantities that would be rounded on storage", () => {
  for (const value of ["0.009", "1e3", "9".repeat(27), "NaN", Number.MAX_SAFE_INTEGER + 1, 0.1]) {
    assert.equal(amount.safeParse(value).success, false);
  }
  for (const value of ["0.000000001", "0", "-1", "invalid", "9".repeat(21)]) {
    assert.equal(quantity.safeParse(value).success, false);
  }
  assert.equal(amount.parse("-" + "9".repeat(26) + ".99"), "-" + "9".repeat(26) + ".99");
  assert.equal(quantity.parse("0.00000001"), "0.00000001");
});

async function actor(householdId: string, role: Role) {
  const user = await prisma.user.create({
    data: { role, householdId, email: randomUUID() + "@example.org", mfaSecret: "test" },
  });
  const { token } = await issueSession(prisma, { sub: user.id, householdId, role });
  const cookie = config.cookie.name + "=" + token;
  const api = request(createApp());
  return {
    get: (path: string) => api.get("/api" + path).set("Cookie", cookie),
    post: (path: string, body: object) =>
      api.post("/api" + path).set("Cookie", cookie).set("Origin", config.webOrigin).send(body),
  };
}

test("household, role, financial precision, reporting, and audit controls", async () => {
  assert.equal(config.env, "test");
  const a = await prisma.household.create({ data: { name: "Primary", baseCurrency: "CNY" } });
  const b = await prisma.household.create({ data: { name: "Other" } });
  const owner = await actor(a.id, "OWNER");
  const admin = await actor(a.id, "ADMIN");
  const other = await actor(b.id, "OWNER");
  const account = { name: "Cash", type: "BANK" };
  const person = await owner.post("/members", { fullName: "Test", notes: "private" }).expect(201);
  const entity = await prisma.entity.create({ data: { householdId: a.id, name: "Test", type: "TRUST" } });
  await other.post("/accounts", { ...account, ownerMemberId: person.body.id }).expect(404);
  await other.post("/accounts", { ...account, ownerEntityId: entity.id }).expect(404);
  await owner.post("/accounts", { ...account, ownerMemberId: person.body.id, ownerEntityId: entity.id }).expect(400);
  await owner.post("/accounts", { ...account, currency: "USD" }).expect(409);
  const bank = await admin.post("/accounts", { ...account, ownerMemberId: person.body.id }).expect(201);
  assert.equal(bank.body.currency, "CNY");
  const loan = await owner.post("/accounts", { name: "Loan", type: "LOAN", ownerEntityId: entity.id }).expect(201);
  assert.deepEqual((await other.get("/accounts").expect(200)).body, []);
  await request(createApp()).get("/api" + snapshot).expect(401);
  const zero = { assets: "0.00", liabilities: "0.00", netWorth: "0.00" };
  assert.deepEqual((await admin.get(snapshot).expect(200)).body, {
    summary: { ...zero, currency: "CNY", partial: true }, history: [],
  });
  const bankPath = `/accounts/${bank.body.id}/valuations`;
  const valuation = { date: "2026-03-01", value: "900719925474099123456789.12" };
  await other.post(bankPath, valuation).expect(404);
  await admin.post(bankPath, { ...valuation, currency: "USD" }).expect(409);
  await admin.post(bankPath, { ...valuation, value: "0.001" }).expect(400);
  await admin.post(bankPath, valuation).expect(201);
  const partialSummary = (await admin.get("/accounts/net-worth").expect(200)).body;
  assert.equal(partialSummary.partial, true);
  const partialHistory = (await admin.get("/accounts/net-worth/history").expect(200)).body;
  assert.deepEqual(partialHistory, [
    { date: "2026-03-01", netWorth: valuation.value, currency: "CNY", partial: true },
  ]);
  assert.deepEqual((await admin.get(snapshot).expect(200)).body, { summary: partialSummary, history: partialHistory });
  await owner.post(`/accounts/${loan.body.id}/valuations`, { date: "2026-03-02", value: "-0.01" }).expect(201);
  await owner.post(bankPath, { date: "2026-03-03", value: "3.12" }).expect(201);
  await owner.post(bankPath, { date: "2026-03-03T13:00:00Z", value: "1.23" }).expect(201);
  const summary = { assets: "1.23", liabilities: "0.01", netWorth: "1.22", currency: "CNY", partial: false };
  const history = [
    { date: "2026-03-01", netWorth: valuation.value, currency: "CNY", partial: true },
    { date: "2026-03-02", netWorth: "900719925474099123456789.11", currency: "CNY", partial: false },
    { date: "2026-03-03", netWorth: "1.22", currency: "CNY", partial: false },
  ];
  assert.deepEqual((await owner.get("/accounts/net-worth/history").expect(200)).body, history);
  for (const manager of [owner, admin]) {
    assert.deepEqual((await manager.get(snapshot).expect(200)).body, { summary, history });
  }
  assert.deepEqual((await other.get(snapshot).expect(200)).body, {
    summary: { ...zero, currency: "USD", partial: false }, history: [],
  });
  for (const role of ["MEMBER", "ADVISOR", "VIEWER"] as const) {
    const limited = await actor(a.id, role);
    for (const path of ["/accounts", "/members", "/portfolio/holdings"]) {
      await limited.get(path).expect(403);
      await limited.post(path, {}).expect(403);
    }
    await limited.post(bankPath, valuation).expect(403);
    assert.deepEqual((await limited.get("/accounts/net-worth").expect(200)).body, summary);
    assert.deepEqual((await limited.get(snapshot).expect(200)).body, { summary, history });
  }
  const holding = {
    accountId: bank.body.id, instrumentName: "Local fund", symbol: "TEST",
    assetClass: "FUND", quantity: "0.00000001",
  };
  await other.post("/portfolio/holdings", holding).expect(404);
  await admin.post("/portfolio/holdings", { ...holding, currency: "USD" }).expect(409);
  const position = (await admin.post("/portfolio/holdings", holding).expect(201)).body;
  const repeat = (await admin.post("/portfolio/holdings", holding).expect(201)).body;
  assert.equal(position.instrumentId, repeat.instrumentId);
  await admin.get("/portfolio/allocation").expect(409);
  // Sum two half-cent positions before rounding to currency precision.
  await prisma.price.create({
    data: { instrumentId: position.instrumentId, date: new Date(), close: "500000.00" },
  });
  assert.deepEqual((await admin.get("/portfolio/allocation").expect(200)).body, {
    currency: "CNY", byClass: { FUND: "0.01" },
  });
  const foreign = await other.post("/accounts", account).expect(201);
  const remote = await other.post("/portfolio/holdings", {
    ...holding, accountId: foreign.body.id, instrumentName: "Other fund",
  }).expect(201);
  assert.notEqual(remote.body.instrumentId, position.instrumentId);
  assert.equal(remote.body.instrument.name, "Other fund");
  const log = await prisma.auditLog.findMany({ where: { householdId: a.id } });
  for (const action of ["account.create", "member.create", "holding.create", "valuation.upsert"]) {
    assert(log.some(entry => entry.action === action && entry.targetId));
  }
  // Legacy records with incompatible currencies must never be silently summed.
  await prisma.valuation.create({
    data: { accountId: bank.body.id, date: new Date("2026-02-01"), currency: "USD", value: "1" },
  });
  // Even when the latest balances are valid, a mixed history invalidates the snapshot.
  assert.deepEqual((await admin.get("/accounts/net-worth").expect(200)).body, summary);
  await admin.get(snapshot).expect(409);
  await prisma.valuation.create({
    data: { accountId: bank.body.id, date: new Date("2026-04-01"), currency: "USD", value: "1" },
  });
  await admin.get("/accounts/net-worth").expect(409);
  await admin.get("/accounts/net-worth/history").expect(409);
  await admin.get(snapshot).expect(409);
  await prisma.instrument.update({ where: { id: position.instrumentId }, data: { currency: "USD" } });
  await admin.get("/portfolio/allocation").expect(409);
});

test("valuations preserve distinct milliseconds and report the last balance of each UTC day", async () => {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "UTC balances", baseCurrency: "USD" } });
  const owner = await actor(householdId, "OWNER");
  const account = await owner.post("/accounts", { name: "Cash", type: "BANK" }).expect(201);
  const accountId = account.body.id;
  const save = (date: string, value: string) => owner.post(`/accounts/${accountId}/valuations`, { date, value });
  const count = () => prisma.valuation.count({ where: { accountId } });
  const audits = () => prisma.auditLog.count({ where: { householdId, targetId: accountId, action: "valuation.upsert" } });
  const first = await save("2024-02-29T23:59:59.123Z", "10.01").expect(201);
  await save("2024-02-29T23:59:59.123001Z", "99.99").expect(400);
  assert.equal(await count(), 1);
  assert.equal(await audits(), 1);
  const original = await prisma.valuation.findUniqueOrThrow({ where: { id: first.body.id } });
  assert.equal(original.value.toFixed(2), "10.01");

  const revision = await save("2024-02-29T23:59:59.123000Z", "11.02").expect(201);
  assert.equal(revision.body.id, first.body.id);
  assert.equal(revision.body.value, "11.02");
  const newer = await save("2024-02-29T23:59:59.124Z", "12.03").expect(201);
  assert.notEqual(newer.body.id, first.body.id);
  const backfill = await save("2024-02-29", "5.00").expect(201);
  assert.equal(backfill.body.date, "2024-02-29T00:00:00.000Z");
  assert.equal(await count(), 3);

  const checkReports = async (points: [string, string][]) => {
    const value = points[points.length - 1][1];
    const [row] = (await owner.get("/accounts").expect(200)).body;
    assert.equal(row.valuations[0].value, value);
    const summary = (await owner.get("/accounts/net-worth").expect(200)).body;
    assert.equal(summary.netWorth, value);
    const history = (await owner.get("/accounts/net-worth/history").expect(200)).body;
    assert.deepEqual(history, points.map(([date, netWorth]) => ({ date, netWorth, currency: "USD", partial: false })));
    assert.deepEqual((await owner.get(snapshot).expect(200)).body, { summary, history });
  };
  await checkReports([["2024-02-29", "12.03"]]);
  await save("2024-03-01T00:00:00Z", "14.05").expect(201);
  await checkReports([["2024-02-29", "12.03"], ["2024-03-01", "14.05"]]);
  assert.equal(await audits(), 5);
});

test("concurrent first holdings share a ticker without losing positions or audit records", async () => {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "Shared ticker", baseCurrency: "USD" } });
  const owner = await actor(householdId, "OWNER");
  const accounts = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    prisma.account.create({ data: { householdId, type: "BROKERAGE", name: `Broker ${i}` } })));
  const save = (accountId: string, fields: object) =>
    owner.post("/portfolio/holdings", { accountId, assetClass: "FUND", quantity: "1", ...fields });
  const fund = { instrumentName: "Original fund", symbol: "SHARED" };
  const created = await Promise.all(accounts.map(({ id }, i) =>
    save(id, { ...fund, quantity: String(i + 1) }).expect(201)));
  const instruments = await prisma.instrument.findMany({ where: { householdId } });
  assert.equal(instruments.length, 1);
  const instrumentId = instruments[0].id;
  const rows = await prisma.holding.findMany({ where: { householdId } });
  assert.equal(rows.length, accounts.length);
  created.forEach(({ body }, i) => {
    const row = rows.find(r => r.id === body.id);
    assert.equal(row?.accountId, accounts[i].id);
    assert.equal(row?.instrumentId, instrumentId);
    assert.equal(row?.quantity.toFixed(), String(i + 1));
  });
  const auditWhere = { householdId, action: "holding.create", targetType: "Holding" };
  const log = await prisma.auditLog.findMany({ where: auditWhere });
  assert.deepEqual(log.map(entry => entry.targetId).sort(), rows.map(row => row.id).sort());

  const reused = await save(accounts[0].id, { ...fund, instrumentName: "Other name" }).expect(201);
  assert.equal(reused.body.instrumentId, instrumentId);
  assert.equal(reused.body.instrument.name, fund.instrumentName);
  const untickered = { instrumentName: "Private fund" };
  const first = await save(accounts[0].id, untickered).expect(201);
  const second = await save(accounts[1].id, untickered).expect(201);
  assert.equal(new Set([instrumentId, first.body.instrumentId, second.body.instrumentId]).size, 3);

  await prisma.instrument.update({ where: { id: instrumentId }, data: { currency: "EUR" } });
  await save(accounts[0].id, fund).expect(409);
  assert.equal(await prisma.instrument.count({ where: { householdId } }), 3);
  assert.equal(await prisma.holding.count({ where: { householdId } }), accounts.length + 3);
  assert.equal(await prisma.auditLog.count({ where: auditWhere }), accounts.length + 3);
});

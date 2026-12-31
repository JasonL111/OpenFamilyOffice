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
const path = (id: string) => `/api/accounts/${id}/valuations`;
const time = (ms: number) => new Date(Date.UTC(2026, 0, 2, 0, 0, 0, ms)).toISOString();

async function reader(householdId: string, role: Role) {
  const user = await prisma.user.create({
    data: { householdId, role, email: randomUUID() + "@example.org", mfaSecret: "test" },
  });
  const { token } = await issueSession(prisma, { sub: user.id, householdId, role });
  return (id: string) => app.get(path(id)).set("Cookie", config.cookie.name + "=" + token);
}

async function fixture() {
  assert.equal(config.env, "test");
  const { id: householdId } = await prisma.household.create({ data: { name: "History", baseCurrency: "CNY" } });
  const account = (name: string) => prisma.account.create({ data: { householdId, name, currency: "CNY", type: "BANK" } });
  const { id } = await account("Checking");
  return { id, householdId, account, owner: await reader(householdId, "OWNER") };
}

test("valuation pages preserve exact amounts and exclude the cursor after a new latest entry", async () => {
  const { id, householdId, account, owner } = await fixture();
  const admin = await reader(householdId, "ADMIN");
  const amounts = ["9".repeat(26) + ".99", "0.00", "-0.01"];
  const rows = Array.from({ length: 50 }, (_, i) => ({
    date: time(30 - i), currency: "CNY", value: amounts[i] ?? `${i}.50`,
  }));
  await prisma.valuation.createMany({ data: rows.map(row => ({ accountId: id, ...row })) });
  const empty = { valuations: [], nextBefore: null };
  const savings = await account("Savings");
  assert.deepEqual((await owner(savings.id).expect(200)).body, empty);
  const first = (await owner(id).expect(200)).body;
  assert.deepEqual(first, { valuations: rows.slice(0, 25), nextBefore: rows[24].date });

  const newest = { date: time(31), currency: "CNY", value: "1.25" };
  await prisma.valuation.create({ data: { accountId: id, ...newest } });
  const second = await admin(id).query({ before: first.nextBefore }).expect(200);
  assert.deepEqual(second.body, { valuations: rows.slice(25), nextBefore: null });
  assert.deepEqual((await owner(id).query({ before: rows[49].date }).expect(200)).body, empty);
  assert.deepEqual((await owner(id).expect(200)).body, {
    valuations: [newest, ...rows.slice(0, 24)], nextBefore: rows[23].date,
  });
});

test("only household managers can read history and only a single UTC millisecond cursor is valid", async () => {
  const { id, householdId, owner } = await fixture();
  await app.get(path(id)).expect(401);
  for (const role of ["ADVISOR", "MEMBER", "VIEWER"] as const) {
    const read = await reader(householdId, role);
    await read(id).expect(403);
  }
  const other = await fixture();
  assert.deepEqual((await owner(other.id).expect(404)).body, (await owner(randomUUID()).expect(404)).body);
  for (const before of ["", "2026-01-02", "2026-02-30T00:00:00.000Z", "2026-01-02T00:00:00Z",
    "2026-01-02T00:00:00.0001Z", "2026-01-02T00:00:00.000+00:00"]) {
    await owner(id).query({ before }).expect(400);
  }
  await owner(id).query(`before=${time(1)}&before=${time(0)}`).expect(400);
  await owner(id).query({ before: time(0), limit: 1 }).expect(400);
});

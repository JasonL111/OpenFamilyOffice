import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium" });
});
after(async () => { await browser?.close(); });

const origin = "https://test.invalid";
const holdings = "/api/portfolio/holdings";
const snapshot = "/api/portfolio/snapshot";
const prices = "/api/portfolio/instruments/fund-id/prices";
const accounts = "/api/accounts";
const draft = {
  accountId: "A", instrumentName: "Test fund", symbol: "TEST",
  assetClass: "FUND", quantity: "9007199254740993.00000001",
};
// Two units in the price-entry fixture. Keep both mock totals exact.
const fundTotals = new Map([
  ["9007199254740993.12345678", "18014398509481986.25"],
  ["123.45678901", "246.91"],
]);

async function fixture(t, { failRead = null, rejectFirst = false, withFund = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  const received = Promise.withResolvers();
  const firstSave = Promise.withResolvers();
  page.on("pageerror", err => errors.push(err.message));
  t.after(async () => {
    firstSave.resolve();
    await context.close();
    assert.deepEqual(errors, []);
  });
  const state = { failRead, posts: [], pricePosts: [] };
  const account = { id: "A", name: "Brokerage A", type: "BROKERAGE", currency: "USD" };
  const holding = body => ({
    id: "holding-id", account, quantity: body.quantity, latestPrice: null,
    instrument: { id: "fund-id", currency: "USD", name: body.instrumentName, symbol: body.symbol, assetClass: body.assetClass },
  });
  const rows = withFund ? [holding({ ...draft, quantity: "2" })] : [];
  const byClass = {};
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (p === "/api/auth/me") return json({ id: "owner", role: "OWNER", householdId: "home", email: "owner@test.invalid" });
    if (p === holdings && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      state.posts.push(body);
      received.resolve();
      if (rejectFirst && state.posts.length === 1) {
        await firstSave.promise;
        return json({ error: "Holding rejected" }, 400);
      }
      const row = holding(body);
      rows.push(row);
      return json(row, 201);
    }
    if (p === prices && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      state.pricePosts.push(body);
      received.resolve();
      if (rejectFirst && state.pricePosts.length === 1) {
        await firstSave.promise;
        return json({ error: "Price rejected" }, 400);
      }
      const revision = state.pricePosts.length;
      const price = { id: "price-" + revision, date: new Date(Date.UTC(2026, 9, 20, 15, revision)).toISOString(), close: body.close };
      rows[0].latestPrice = price;
      byClass.FUND = fundTotals.get(body.close);
      return json(price, 201);
    }
    if (p === state.failRead) return json({ error: "Read unavailable" }, 503);
    if (p === snapshot && route.request().method() === "GET") {
      const missing = rows.some(row => !row.latestPrice);
      return json({
        holdings: rows, allocation: missing ? null : { currency: "USD", byClass },
        allocationError: missing ? "Allocation unavailable until all holdings have prices." : null,
      });
    }
    if (p === accounts) return json([account]);
    if (p === "/portfolio" || p.startsWith("/assets/")) {
      const asset = p === "/portfolio" ? "/index.html" : p;
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    return route.abort();
  });
  await page.goto(origin + "/portfolio");
  const button = name => page.getByRole("button", { name, exact: true });
  const add = button("Add");
  const field = label => page.locator("form label").filter({ hasText: label }).locator("input, select");
  const fields = ["Account", "Instrument Name", "Symbol", "Class", "Quantity"].map(field);
  const fill = async () => {
    await fields[0].selectOption(draft.accountId);
    await fields[1].fill(draft.instrumentName);
    await fields[2].fill(draft.symbol);
    await fields[3].selectOption(draft.assetClass);
    await fields[4].fill(draft.quantity);
  };
  const retry = async () => {
    const path = state.failRead;
    state.failRead = null;
    await Promise.all([page.waitForResponse(origin + path), button("Retry").click()]);
    await page.getByRole("button", { name: "Add", exact: true, disabled: false }).waitFor();
  };
  return { page, state, received, firstSave, button, add, fields, fill, retry };
}

for (const failRead of [snapshot, accounts]) {
  test("initial " + failRead + " failure blocks additions until read retry succeeds", async t => {
    const { page, state, add, retry } = await fixture(t, { failRead });
    await page.getByRole("alert").waitFor();
    assert(await add.isDisabled());
    assert.equal(await page.getByText("No holdings yet.").count(), 0);
    await retry();
    await page.getByText("No holdings yet.").waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.deepEqual(state.posts, []);
  });
}

test("double-clicking Add locks the draft and a rejected post preserves it for retry", { timeout: 60_000 }, async t => {
  const { page, state, received, firstSave, add, fields, fill } = await fixture(t, { rejectFirst: true });
  await fill();
  await Promise.all([received.promise, add.dblclick()]);
  assert(await page.getByRole("button", { name: "Saving…" }).isDisabled());
  for (const field of fields) assert(await field.isDisabled());
  assert.deepEqual(state.posts, [draft]);
  firstSave.resolve();
  await page.getByRole("alert").waitFor();
  assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), Object.values(draft));
  await add.click();
  await page.getByRole("cell", { name: draft.quantity, exact: true }).waitFor();
  assert.deepEqual(state.posts, [draft, draft]);
});

test("retry after a saved holding and failed refresh only reloads the list", async t => {
  const { page, state, add, fill, retry } = await fixture(t);
  await fill();
  state.failRead = snapshot;
  await add.click();
  await page.getByRole("alert").filter({ hasText: "Holding saved" }).waitFor();
  assert(await add.isDisabled());
  assert.equal(await page.getByText("No holdings yet.").count(), 0);
  assert.deepEqual(state.posts, [draft]);
  await retry();
  await page.getByRole("cell", { name: draft.quantity, exact: true }).waitFor();
  assert.deepEqual(state.posts, [draft]);
});

test("price entry locks the draft, preserves precision and uses the latest price revision", { timeout: 60_000 }, async t => {
  const { page, state, button, received, firstSave, retry } = await fixture(t, { withFund: true, rejectFirst: true });
  const record = button("Record price");
  const save = button("Save price");
  const input = page.getByLabel("Unit price (USD)");
  const first = { close: "9007199254740993.12345678", currency: "USD", expectedLatestId: null };
  await record.click();
  await page.getByText("FUND · TEST · Latest unit price Missing").waitFor();
  await input.fill(first.close);
  await Promise.all([received.promise, save.dblclick()]);
  assert(await input.isDisabled());
  assert(await button("Cancel").isDisabled());
  assert.deepEqual(state.pricePosts, [first]);
  firstSave.resolve();
  await page.getByRole("alert").filter({ hasText: "Price rejected" }).waitFor();
  assert.equal(await input.inputValue(), first.close);
  await save.click();
  await page.getByText(/18,014,398,509,481,986\.25/).waitFor();
  assert.deepEqual(state.pricePosts, [first, first]);

  const revision = { close: "123.45678901", currency: "USD", expectedLatestId: "price-2" };
  await record.click();
  await page.getByText("FUND · TEST · Latest unit price USD 9,007,199,254,740,993.12345678").waitFor();
  await input.fill(revision.close);
  state.failRead = snapshot;
  await save.click();
  await page.getByRole("alert").filter({ hasText: "Price saved" }).waitFor();
  assert.deepEqual(state.pricePosts, [first, first, revision]);
  await retry();
  await page.getByText(/246\.91/).waitFor();
  assert.deepEqual(state.pricePosts, [first, first, revision]);
  assert.deepEqual(state.posts, []);
});

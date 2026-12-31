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
const missing = "/accounts?valuation=missing";
const draft = { date: "2026-02-15", value: "9007199254740993.01" };

async function fixture(t, { failFirstSave = true, failFirstRead = false, path = "/accounts", value = "42.00" } = {}) {
  const context = await browser.newContext({ serviceWorkers: "block", timezoneId: "America/Los_Angeles" });
  const page = await context.newPage();
  const errors = [];
  const posts = [];
  const firstSave = Promise.withResolvers();
  page.on("pageerror", err => errors.push(err.message));
  t.after(async () => {
    firstSave.resolve();
    await context.close();
    assert.deepEqual(errors, []);
  });
  const accounts = ["A", "B"].map(id => ({
    id, name: "Account " + id, type: "BANK", currency: "USD", valuations: [],
  }));
  accounts[0].valuations.push({ date: "2026-01-23T15:30:00.000Z", currency: "USD", value });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (p === "/api/auth/me") return json({ id: "owner", role: "OWNER", householdId: "home", email: "owner@test.invalid" });
    if (p === "/api/members") return json([]);
    if (p === "/api/accounts") {
      if (!failFirstRead) return json(accounts);
      failFirstRead = false;
      return json({ error: "List unavailable" }, 503);
    }
    if (p.endsWith("/valuations") && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      posts.push({ path: p, body });
      if (failFirstSave && posts.length === 1) {
        await firstSave.promise;
        return json({ error: "Temporarily unavailable" }, 503);
      }
      const value = { date: body.date + "T00:00:00.000Z", value: body.value, currency: "USD" };
      const target = accounts.find(a => p === `/api/accounts/${a.id}/valuations`);
      if (!target) return json({ error: "Account not found" }, 404);
      target.valuations = [value];
      return json(value, 201);
    }
    if (p === "/accounts" || p.startsWith("/assets/")) {
      const asset = p === "/accounts" ? "/index.html" : p;
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    return route.abort();
  });

  await page.goto(origin + path);
  const row = id => page.getByRole("row").filter({ hasText: "Account " + id });
  const record = id => row(id).getByRole("button", { name: "Record Valuation" });
  const date = page.locator('input[type="date"]');
  const amount = page.locator('input[inputmode="decimal"]');
  const fill = async () => {
    await date.fill(draft.date);
    await amount.fill(draft.value);
  };
  return { page, row, record, date, amount, fill, posts, firstSave };
}

test("switching accounts or cancelling discards the previous valuation draft", async t => {
  const { page, record, date, amount, fill } = await fixture(t);
  const openEmpty = async id => {
    await record(id).click();
    await page.locator("h3").filter({ hasText: "Account " + id }).waitFor();
    assert.equal(await date.inputValue(), "");
    assert.equal(await amount.inputValue(), "");
  };
  await openEmpty("A");
  await fill();
  await openEmpty("B");
  await fill();
  await page.getByRole("button", { name: "Cancel" }).click();
  await date.waitFor({ state: "hidden" });
  await openEmpty("B");
});

test("a pending save locks the target and fields, then a failed save can be retried exactly once", async t => {
  const { page, row, record, date, amount, fill, posts, firstSave } = await fixture(t);
  const save = page.getByRole("button", { name: "Save", exact: true });
  const cancel = page.getByRole("button", { name: "Cancel" });
  await record("A").click();
  await fill();
  const expected = { path: "/api/accounts/A/valuations", body: draft };
  await Promise.all([page.waitForRequest(origin + expected.path), save.dblclick()]);
  for (const control of [save, cancel, record("A"), record("B"), date, amount]) {
    assert(await control.isDisabled());
  }
  assert.deepEqual(posts, [expected]);
  firstSave.resolve();
  await page.getByRole("alert").waitFor();
  await page.locator("h3").filter({ hasText: "Account A" }).waitFor();
  assert.equal(await date.inputValue(), draft.date);
  assert.equal(await amount.inputValue(), draft.value);
  await Promise.all([page.waitForResponse(origin + "/api/accounts"), save.click()]);
  await date.waitFor({ state: "hidden" });
  await row("A").getByText("9,007,199,254,740,993.01", { exact: false }).waitFor();
  assert.deepEqual(posts, [expected, expected]);
});

test("UTC time and a same-day warning distinguish a later intraday valuation", async t => {
  const { page, row, record, date } = await fixture(t);
  await row("A").filter({ hasText: "15:30:00" }).waitFor();
  await record("A").click();
  await date.fill("2026-01-23");
  await page.getByText(/later valuation/i).waitFor();
});

test("zero counts as valued and a first valuation removes the missing account", async t => {
  const { page, row, record, date, amount, fill, posts } = await fixture(t, { value: "0.00", failFirstSave: false });
  await page.getByText("1 of 2 accounts valued").waitFor();
  await record("A").click();
  await fill();
  await page.getByRole("link", { name: "Show missing valuations" }).click();
  await page.waitForURL(origin + missing);
  await row("A").waitFor({ state: "hidden" });
  await record("B").click();
  assert.equal(await date.inputValue(), "");
  assert.equal(await amount.inputValue(), "");
  await fill();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("All accounts have a valuation.").waitFor();
  await page.getByText("2 of 2 accounts valued").waitFor();
  assert.equal(await row("B").count(), 0);
  assert.deepEqual(posts, [{ path: "/api/accounts/B/valuations", body: draft }]);
  await page.getByRole("link", { name: "Show all accounts" }).click();
  await page.waitForURL(origin + "/accounts");
  await row("A").filter({ hasText: "USD 0.00" }).waitFor();
  await row("B").filter({ hasText: "9,007,199,254,740,993.01" }).waitFor();
});

async function retryList(page) {
  const retry = page.getByRole("button", { name: "Retry account list" });
  await retry.waitFor();
  assert.equal(await page.getByText(/accounts? valued|No accounts yet|All accounts have a valuation/).count(), 0);
  await Promise.all([page.waitForResponse(origin + "/api/accounts"), retry.click()]);
  await page.getByRole("alert").waitFor({ state: "hidden" });
}

test("a failed initial read shows no coverage until retry, and a negative balance is valued", async t => {
  const { page, row, posts } = await fixture(t, { path: missing, value: "-1.00", failFirstRead: true });
  await retryList(page);
  await page.getByText("1 of 2 accounts valued").waitFor();
  await row("B").waitFor();
  assert.equal(await row("A").count(), 0);
  assert.deepEqual(posts, []);
});

test("a successful save followed by a failed refresh only retries the read", async t => {
  const { page, record, date, fill, posts } = await fixture(t, { path: missing, failFirstSave: false });
  await record("B").click();
  await fill();
  await page.route(origin + "/api/accounts", route =>
    route.fulfill({ status: 503, json: { error: "Refresh unavailable" } }), { times: 1 });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Saved, but" }).waitFor();
  await date.waitFor({ state: "hidden" });
  await retryList(page);
  await page.getByText("All accounts have a valuation.").waitFor();
  assert.deepEqual(posts, [{ path: "/api/accounts/B/valuations", body: draft }]);
});

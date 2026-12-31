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
const snapshotURL = origin + "/api/accounts/net-worth/snapshot";
const initial = "USD 9,007,199,254,740,993.01";

function snapshot(netWorth, partial = false) {
  const currency = "USD";
  return {
    summary: { assets: netWorth, liabilities: "0.00", netWorth, currency, partial },
    history: [
      { date: "2026-01-01", netWorth: "9007199254740993.00", currency, partial },
      { date: "2026-01-02", netWorth, currency, partial },
    ],
  };
}

async function fixture(t) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  const actor = { id: "reader", role: "VIEWER", householdId: "home", email: "reader@test.invalid" };
  const state = { data: snapshot("9007199254740993.01", true), delay: null };
  page.on("pageerror", err => errors.push(err.message));
  t.after(async () => {
    state.delay?.resolve();
    await context.close();
    assert.deepEqual(errors, []);
  });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: actor });
    if (url.href === snapshotURL) {
      const { data, delay } = state;
      if (delay) {
        delay.started.resolve();
        await delay.promise;
      }
      return data ? route.fulfill({ json: data })
        : route.fulfill({ status: 503, json: { error: "Snapshot unavailable" } });
    }
    if (url.pathname.startsWith("/api/")) errors.push(url.pathname);
    if (url.pathname === "/" || url.pathname === "/login" || url.pathname.startsWith("/assets/")) {
      const asset = url.pathname.startsWith("/assets/") ? url.pathname : "/index.html";
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    return route.abort();
  });
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const displayed = async expected => {
    await page.locator(".stat").first().filter({ hasText: expected }).waitFor();
    assert((await page.locator("svg circle title").last().textContent()).includes(expected));
  };
  await page.goto(origin);
  await displayed(initial);
  return { page, state, actor, focus, displayed };
}

test("one snapshot renders exact balances, marks partial results and updates on focus", async t => {
  const { page, state, focus, displayed } = await fixture(t);
  await page.getByText(/Totals exclude accounts/).waitFor();
  assert.equal(await page.locator("svg circle").last().getAttribute("fill"), "var(--surface)");
  const [before, after] = await page.locator("svg circle").evaluateAll(points => points.map(p => Number(p.getAttribute("cy"))));
  assert(before > after, "the one-cent increase should be visible");
  state.data = snapshot("234.56");
  await focus();
  await displayed("USD 234.56");
  assert.equal(await page.getByText(/Totals exclude accounts/).count(), 0);
  assert.equal(await page.locator("svg circle").last().getAttribute("fill"), "var(--accent)");
});

test("only managers can review missing valuations when current totals are partial", async t => {
  const { page, actor, state, displayed, focus } = await fixture(t);
  const review = page.getByRole("link", { name: "Review missing valuations", exact: true });
  // The fixture rejects any account-detail request, including a list prefetch.
  for (const role of ["VIEWER", "MEMBER", "ADVISOR", "OWNER", "ADMIN"]) {
    if (actor.role !== role) {
      actor.role = role;
      await page.reload();
      await displayed(initial);
    }
    if (role === "OWNER" || role === "ADMIN") {
      assert.equal(await review.getAttribute("href"), "/accounts?valuation=missing", role);
    } else {
      assert.equal(await review.count(), 0, role);
    }
  }
  state.data = snapshot("234.56");
  state.data.history[0].partial = true;
  await focus();
  await displayed("USD 234.56");
  assert.equal(await review.count(), 0, "a partial historical point does not imply a missing valuation today");
});

test("a failed refresh clears both old views and allows a retry", async t => {
  const { page, state, focus, displayed } = await fixture(t);
  state.data = null;
  await focus();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByText(initial, { exact: false }).count(), 0);
  assert.equal(await page.locator("svg").count(), 0);
  state.data = snapshot("321.09");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await displayed("USD 321.09");
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("a late snapshot cannot overwrite a newer refresh", { timeout: 60_000 }, async t => {
  const { page, state, focus, displayed } = await fixture(t);
  state.data = snapshot("111.00");
  const gate = { ...Promise.withResolvers(), started: Promise.withResolvers() };
  state.delay = gate;
  try {
    const [old] = await Promise.all([page.waitForRequest(snapshotURL), focus()]);
    await gate.started.promise;
    state.delay = null;
    state.data = snapshot("222.00");
    await focus();
    await displayed("USD 222.00");
    gate.resolve();
    await (await old.response())?.finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(".stat").first().textContent(), "USD 222.00");
    assert.match(await page.locator("svg circle title").last().textContent(), /USD 222\.00/);
  } finally {
    gate.resolve();
  }
});

for (const change of [{ householdId: "other" }, { role: "MEMBER" }]) {
  test(`a change to ${Object.keys(change)[0]} removes the prior dashboard and returns to login`, async t => {
    const { page, actor, focus } = await fixture(t);
    Object.assign(actor, change);
    await focus();
    await page.waitForURL(origin + "/login");
    await page.getByRole("button", { name: "Sign in" }).waitFor();
    assert.equal(await page.locator(".stat, svg").count(), 0);
    assert.equal(await page.getByText(actor.email).count(), 0);
  });
}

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
const actor = { role: "OWNER", id: "one", email: "test@example.org", householdId: "household" };
const balance = "987.65";

async function fixture(t, active = true) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const errors = [];
  context.on("page", page => page.on("pageerror", err => errors.push(err.message)));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  const session = { active, failLogout: false, failLogin: false };
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (p === "/api/auth/login") {
      if (session.failLogin) return json({ error: "Invalid credentials" }, 401);
      session.active = true;
      return json(actor);
    }
    if (p === "/api/auth/logout") {
      if (session.failLogout) return json({ error: "Service unavailable" }, 503);
      session.active = false;
      return route.fulfill({ status: 204 });
    }
    if (p.startsWith("/api/") && !session.active) return json({ error: "Session expired" }, 401);
    if (p === "/api/auth/me") return json(actor);
    if (p === "/api/accounts/net-worth/snapshot") {
      return json({
        summary: { assets: balance, liabilities: "0.00", netWorth: balance, currency: "USD", partial: false },
        history: [],
      });
    }
    if (p === "/" || p === "/login" || p.startsWith("/assets/")) {
      const asset = p.startsWith("/assets/") ? p : "/index.html";
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    return route.abort();
  });
  const open = async () => {
    const page = await context.newPage();
    await page.goto(origin);
    if (session.active) await page.locator(".stat").first().filter({ hasText: balance }).waitFor();
    return page;
  };
  return { session, open };
}

async function expectSignedOut(page) {
  await page.waitForURL(origin + "/login");
  await page.getByRole("button", { name: "Sign in" }).waitFor();
  assert.equal(await page.getByText(actor.email).count(), 0);
  assert.equal(await page.locator(".stat").count(), 0);
}

test("protected 401 unmounts the private view", async t => {
  const { open, session } = await fixture(t);
  const page = await open();
  session.active = false;
  await page.getByRole("link", { name: "Accounts" }).click();
  await expectSignedOut(page);
});

test("a restored tab rechecks its session", async t => {
  const { open, session } = await fixture(t);
  const page = await open();
  session.active = false;
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expectSignedOut(page);
});

test("sign out clears other tabs even without a navigation", async t => {
  const { open } = await fixture(t);
  const first = await open();
  const second = await open();
  await first.getByRole("button", { name: "Sign out" }).click();
  await Promise.all([expectSignedOut(first), expectSignedOut(second)]);
});

test("logout failure hides private data, warns and allows retry", async t => {
  const { open, session } = await fixture(t);
  const page = await open();
  session.failLogout = true;
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.locator(".stat").count(), 0);
  assert(session.active);
  session.failLogout = false;
  await page.getByRole("button", { name: "Retry sign out" }).click();
  await expectSignedOut(page);
  assert(!session.active);
});

test("login 401 shows an error and a subsequent login keeps the current tab active", async t => {
  const { open, session } = await fixture(t, false);
  const page = await open();
  await expectSignedOut(page);
  session.failLogin = true;
  await page.getByPlaceholder("Email").fill(actor.email);
  await page.getByPlaceholder("Password").fill("synthetic-input");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText("Invalid credentials").waitFor();
  session.failLogin = false;
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.locator(".stat").first().filter({ hasText: balance }).waitFor();
});

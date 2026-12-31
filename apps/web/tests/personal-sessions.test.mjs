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
const sessions = "/api/auth/sessions";
const revoke = sessions + "/revoke-others";
const expiresAt = "2099-05-01T14:30:00.000Z";

async function fixture(t, role = "VIEWER") {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  const gate = Promise.withResolvers();
  const state = { count: 2, status: 200, reads: 0, posts: [] };
  page.on("pageerror", err => errors.push(err.message));
  t.after(async () => {
    gate.resolve();
    await context.close();
    assert.deepEqual(errors, []);
  });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (p === "/api/auth/me") return json({ id: "self", email: "self@test.invalid", householdId: "home", role });
    if (p === "/api/accounts/net-worth/snapshot") {
      return json({ summary: { assets: "0.00", liabilities: "0.00", netWorth: "0.00", currency: "USD", partial: false }, history: [] });
    }
    if (p === sessions && request.method() === "GET") {
      state.reads++;
      return state.status === 200 ? json({ expiresAt, otherSessions: state.count })
        : json({ error: "Session check unavailable" }, state.status);
    }
    if (p === revoke && request.method() === "POST") {
      state.posts.push(request.postData() ?? "");
      await gate.promise;
      const revoked = state.count;
      state.count = 0;
      if (state.lostResponse) return route.abort();
      return json({ revoked });
    }
    if (p.startsWith("/api/")) errors.push("Unexpected API request: " + p);
    if (["/", "/sessions", "/login"].includes(p) || p.startsWith("/assets/")) {
      const asset = p.startsWith("/assets/") ? p : "/index.html";
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    return route.abort();
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const start = button("Sign out other sessions");
  const count = n => page.getByTestId("other-sessions").filter({ hasText: new RegExp(`^${n}$`) }).waitFor();
  await page.goto(origin);
  await page.getByRole("link", { name: "Sessions", exact: true }).click();
  await page.waitForURL(origin + "/sessions");
  await count(2);
  return { page, state, gate, button, start, count };
}

test("a viewer can cancel or confirm once and stay signed in on this device", async t => {
  const { page, state, gate, button, start, count } = await fixture(t);
  assert.equal(await page.locator("main time").getAttribute("datetime"), expiresAt);
  await start.click();
  await button("Cancel").click();
  assert.deepEqual(state.posts, []);
  await start.click();
  const reads = state.reads;
  await Promise.all([page.waitForRequest(origin + revoke), button("Confirm sign out").dblclick()]);
  assert.equal(await page.locator("main button:enabled").count(), 0);
  gate.resolve();
  await page.getByText("Signed out 2 other sessions.", { exact: true }).waitFor();
  await count(0);
  assert(await start.isDisabled());
  assert(state.reads > reads);
  assert.deepEqual(state.posts, [""]);
  assert.equal(page.url(), origin + "/sessions");
  assert(await button("Sign out").isVisible());
});

test("refresh after a successful revocation and failed reload never submits again", async t => {
  const { page, state, gate, button, start, count } = await fixture(t, "OWNER");
  await start.click();
  state.status = 503;
  gate.resolve();
  await button("Confirm sign out").click();
  await page.getByRole("alert").waitFor();
  assert.deepEqual(state.posts, [""]);
  const reads = state.reads;
  state.status = 200;
  await button("Refresh").click();
  await count(0);
  assert(state.reads > reads);
  assert.deepEqual(state.posts, [""]);
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("a lost sign-out response triggers a read without replaying the change", async t => {
  const { page, state, gate, button, start, count } = await fixture(t, "MEMBER");
  state.lostResponse = true;
  gate.resolve();
  await start.click();
  await button("Confirm sign out").click();
  await page.getByRole("alert").filter({ hasText: "Could not confirm" }).waitFor();
  await count(0);
  assert(await start.isDisabled());
  assert.deepEqual(state.posts, [""]);
});

test("returning to the page refreshes the count and a protected 401 clears session details", async t => {
  const { page, state, button, count } = await fixture(t, "ADVISOR");
  state.count = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await count(1);
  state.status = 401;
  await button("Refresh").click();
  await page.waitForURL(origin + "/login");
  await button("Sign in").waitFor();
  assert.equal(await page.getByTestId("other-sessions").count(), 0);
  assert.equal(await page.locator("time").count(), 0);
  assert.deepEqual(state.posts, []);
});

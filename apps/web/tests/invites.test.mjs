import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium" });
});
after(async () => { await browser?.close(); });

const origin = "https://test.invalid";
const pending = origin + "/api/auth/invites?pending=true";
const owner = { id: "owner", email: "owner@test.invalid", role: "OWNER", householdId: "home", status: "ACTIVE" };
const recipient = "recipient@test.invalid";

async function fixture(t, shortLived = false) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", err => errors.push(err.name));
  page.on("dialog", dialog => dialog.accept());
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  if (shortLived) await page.clock.install();
  const token = randomBytes(32).toString("hex");
  const state = { invites: [], unavailable: false, writes: [], checks: 0 };
  // Store only a match flag, never the invitation or real clipboard contents.
  await page.exposeFunction("recordCopy", value => {
    state.writes.push(value === origin + "/register#token=" + token);
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: value => window.recordCopy(value) } });
  });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (p === "/api/auth/me") {
      state.checks++;
      return json(owner);
    }
    if (p === "/api/members") return json([]);
    if (p === "/api/auth/users") return json([owner]);
    if (p === "/api/auth/invite" && route.request().method() === "POST") {
      const now = await page.evaluate(() => Date.now());
      const expiresAt = new Date(now + (shortLived ? 15_000 : 86_400_000)).toISOString();
      const invite = { id: "first", email: recipient, role: "MEMBER", expiresAt };
      state.invites = [{ ...invite, usedAt: null, createdById: owner.id }];
      return json({ ...invite, token }, 201);
    }
    if (url.href === pending) {
      if (state.unavailable) return json({ error: "Service unavailable" }, 503);
      const now = await page.evaluate(() => Date.now());
      return json(state.invites.filter(i => !i.usedAt && Date.parse(i.expiresAt) > now));
    }
    if (p === "/api/auth/invites/first/revoke" && route.request().method() === "POST") {
      if (!state.invites.length) return json({ error: "Invite not available" }, 404);
      state.invites = [];
      return route.fulfill({ status: 204 });
    }
    if (p === "/members" || p.startsWith("/assets/")) {
      const asset = p === "/members" ? "/index.html" : p;
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    return route.abort();
  });

  await page.goto(origin + "/members");
  await page.getByRole("cell", { name: owner.email }).waitFor();
  const button = name => page.getByRole("button", { name, exact: true });
  const generate = button("Generate Invite");
  await page.locator("form").filter({ has: generate }).getByLabel("Email").fill(recipient);
  await generate.click();
  const copy = button("Copy Link");
  const revoke = button("Revoke");
  await copy.waitFor();
  await revoke.waitFor();
  const expectCleared = async () => {
    await page.getByRole("button", { name: /^(Copy Link|Copied!)$/ }).waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.body.innerText.includes("/register#token=")), false);
  };
  return { page, state, copy, revoke, expectCleared };
}

test("an active invitation copies correctly and local revocation clears the link and row", async t => {
  const { page, state, copy, revoke, expectCleared } = await fixture(t);
  await copy.click();
  await page.getByRole("button", { name: "Copied!" }).waitFor();
  assert.deepEqual(state.writes, [true]);
  await revoke.click();
  await revoke.waitFor({ state: "hidden" });
  await expectCleared();
  assert.equal(state.invites.length, 0);
});

test("short-lived invitations disappear before the next session check", async t => {
  const { page, state, revoke, expectCleared } = await fixture(t, true);
  const checks = state.checks;
  await page.clock.fastForward(16_000);
  await revoke.waitFor({ state: "hidden", timeout: 3000 });
  await expectCleared();
  assert.equal(state.checks, checks);
});

test("focus removes a used link even if another invite for that email remains pending", async t => {
  const { page, state, revoke, expectCleared } = await fixture(t);
  const original = state.invites[0];
  state.invites.push({ ...original, id: "replacement" });
  original.usedAt = new Date().toISOString();
  await Promise.all([
    page.waitForResponse(pending),
    page.evaluate(() => window.dispatchEvent(new Event("focus"))),
  ]);
  await expectCleared();
  await revoke.waitFor();
});

test("copy rechecks pending invites and skips a remotely revoked link", async t => {
  const { page, state, copy, revoke, expectCleared } = await fixture(t);
  state.invites = [];
  await Promise.all([page.waitForResponse(pending), copy.click()]);
  await revoke.waitFor({ state: "hidden" });
  await expectCleared();
  assert.deepEqual(state.writes, []);
});

test("a late copy check cannot undo a newer refresh", async t => {
  const { page, state, copy, expectCleared } = await fixture(t);
  const snapshot = [...state.invites];
  const delayed = Promise.withResolvers();
  await page.route(pending, route => delayed.resolve(route), { times: 1 });
  await copy.click();
  const first = await delayed.promise;
  state.invites = [];
  await Promise.all([
    page.waitForResponse(pending),
    page.evaluate(() => window.dispatchEvent(new Event("focus"))),
  ]);
  await expectCleared();
  await first.fulfill({ json: snapshot });
  await page.getByRole("alert").filter({ hasText: "list changed" }).waitFor();
  await expectCleared();
  assert.deepEqual(state.writes, []);
});

test("a stale revoke reports the 404 and reloads the pending list", async t => {
  const { page, state, revoke, expectCleared } = await fixture(t);
  state.invites = [];
  await Promise.all([page.waitForResponse(r => r.status() === 404), page.waitForResponse(pending), revoke.click()]);
  await page.getByRole("alert").waitFor();
  await revoke.waitFor({ state: "hidden" });
  await expectCleared();
});

test("copy hides an unverified link without writing when the pending list is unavailable", async t => {
  const { page, state, copy, expectCleared } = await fixture(t);
  state.unavailable = true;
  const [response] = await Promise.all([page.waitForResponse(pending), copy.click()]);
  assert.equal(response.status(), 503);
  await expectCleared();
  assert.deepEqual(state.writes, []);
  state.unavailable = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await copy.waitFor();
  assert.deepEqual(state.writes, []);
});

test("a rejected new invitation still reconciles pending records", async t => {
  const { page, state, revoke, expectCleared } = await fixture(t);
  state.invites = [];
  await page.route(origin + "/api/auth/invite", route =>
    route.fulfill({ status: 400, json: { error: "Invite rejected" } }));
  const generate = page.getByRole("button", { name: "Generate Invite" });
  await page.locator("form").filter({ has: generate }).getByLabel("Email").fill(recipient);
  await Promise.all([page.waitForResponse(pending), generate.click()]);
  await page.getByRole("alert").filter({ hasText: "Invite rejected" }).waitFor();
  await revoke.waitFor({ state: "hidden" });
  await expectCleared();
});

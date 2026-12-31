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
const users = "/api/auth/users";
const statusPath = users + "/target/status";
const revokePath = users + "/target/revoke-sessions";
const expected = { email: "target@test.invalid", role: "ADMIN", status: "ACTIVE" };
const actions = /^(Suspend|Restore|Sign out everywhere)$/;

async function fixture(t, role = "OWNER") {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const actor = { id: "actor", role, email: "actor@test.invalid", householdId: "home", status: "ACTIVE" };
  const target = { id: "target", ...expected };
  const accounts = [actor, target,
    { id: "pending", email: "pending@test.invalid", role: "MEMBER", status: "INVITED" },
    { id: "paused", email: "paused@test.invalid", role: "ADVISOR", status: "SUSPENDED" }];
  const state = { accept: true, dialogs: [], posts: [], gate: null, failRead: false, conflict: false };
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  page.on("dialog", dialog => {
    state.dialogs.push(dialog.message());
    return state.accept ? dialog.accept() : dialog.dismiss();
  });
  t.after(async () => {
    state.gate?.resolve();
    await context.close();
    assert.deepEqual(errors, []);
  });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (request.method() === "POST" && [statusPath, revokePath].includes(p)) {
      const body = request.postDataJSON();
      state.posts.push({ path: p, body });
      if (state.gate) await state.gate.promise;
      if (state.conflict) {
        Object.assign(target, { role: "MEMBER", status: "SUSPENDED" });
        return json({ error: "Account changed" }, 409);
      }
      if (p === statusPath) target.status = body.status;
      return route.fulfill({ status: 204 });
    }
    if (request.method() !== "GET") errors.push(request.method() + " " + p);
    if (p === "/api/auth/me") return json(actor);
    if (p === "/api/members" || url.href === origin + "/api/auth/invites?pending=true") return json([]);
    if (p === users) return state.failRead ? json({ error: "Accounts unavailable" }, 503) : json(accounts);
    if (p === "/members" || p.startsWith("/assets/")) {
      const asset = p === "/members" ? "/index.html" : p;
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    if (p.startsWith("/api/")) errors.push(p);
    return route.abort();
  });
  await page.goto(origin + "/members");
  const row = email => page.getByRole("row").filter({ hasText: email });
  const account = row(expected.email);
  await account.waitFor();
  const button = name => account.getByRole("button", { name, exact: true });
  return { page, state, row, account, button };
}

test("suspension confirms once, locks all account actions and retries only the failed read", async t => {
  const { page, state, row, button } = await fixture(t);
  for (const email of ["actor@test.invalid", "pending@test.invalid"]) {
    assert.equal(await row(email).getByRole("button", { name: actions }).count(), 0);
  }
  state.accept = false;
  await button("Suspend").click();
  assert.deepEqual(state.posts, []);
  assert(state.dialogs[0].includes(expected.email));
  assert.match(state.dialogs[0], /ADMIN/);
  assert.match(state.dialogs[0], /invitations/i);

  state.accept = true;
  state.gate = Promise.withResolvers();
  await Promise.all([page.waitForRequest(origin + statusPath), button("Suspend").dblclick()]);
  assert.equal(state.dialogs.length, 2);
  assert.equal(await page.getByRole("button", { name: actions, disabled: false }).count(), 0);
  state.failRead = true;
  state.gate.resolve();
  const retry = page.getByRole("button", { name: "Retry accounts" });
  await retry.waitFor();
  await page.getByRole("status").filter({ hasText: "Access suspended for " + expected.email }).waitFor();
  assert.deepEqual(state.posts, [{ path: statusPath, body: { expected, status: "SUSPENDED" } }]);
  assert.equal(await page.getByRole("button", { name: actions }).count(), 0);
  state.failRead = false;
  await Promise.all([page.waitForResponse(origin + users), retry.click()]);
  await button("Restore").waitFor();
  assert.equal(state.posts.length, 1);
});

test("a stale sign-out reloads the changed account before the owner can confirm restoration", async t => {
  const { page, state, account, button } = await fixture(t);
  state.conflict = true;
  await Promise.all([
    page.waitForResponse(r => r.url() === origin + revokePath && r.status() === 409),
    page.waitForResponse(origin + users),
    button("Sign out everywhere").click(),
  ]);
  await page.getByRole("alert").waitFor();
  await button("Restore").waitFor();
  assert(state.dialogs[0].includes(expected.email));
  assert.match(state.dialogs[0], /ADMIN/);
  assert.match(await account.innerText(), /MEMBER/);
  assert.equal(await button("Sign out everywhere").count(), 0);
  state.conflict = false;
  await button("Restore").click();
  await button("Suspend").waitFor();
  assert(state.dialogs[1].includes(expected.email));
  assert.match(state.dialogs[1], /MEMBER/);
  assert.match(state.dialogs[1], /grants/i);
  const changed = { ...expected, role: "MEMBER", status: "SUSPENDED" };
  assert.deepEqual(state.posts, [
    { path: revokePath, body: { expected } },
    { path: statusPath, body: { status: "ACTIVE", expected: changed } },
  ]);
});

test("an unavailable directory hides previously loaded actions until an independent retry", async t => {
  const { page, state, button } = await fixture(t);
  state.failRead = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const retry = page.getByRole("button", { name: "Retry accounts" });
  await retry.waitFor();
  assert.equal(await page.getByRole("button", { name: actions }).count(), 0);
  state.failRead = false;
  await retry.click();
  await button("Suspend").waitFor();
  assert.deepEqual(state.posts, []);
});

test("an administrator can view accounts without owner controls", async t => {
  const { page, state } = await fixture(t, "ADMIN");
  assert.equal(await page.getByRole("button", { name: actions }).count(), 0);
  assert.deepEqual(state.posts, []);
});

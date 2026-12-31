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
const draft = { fullName: "Morgan Reed", relation: "Sibling", email: "morgan@test.invalid" };

async function fixture(t) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const owner = { id: "owner", role: "OWNER", email: "owner@test.invalid", householdId: "home", status: "ACTIVE" };
  const gate = Promise.withResolvers();
  const state = { posts: [], invites: 0, members: [], failRead: false };
  const errors = [];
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
    if (request.method() === "POST" && p === "/api/members") {
      const body = request.postDataJSON();
      state.posts.push(body);
      if (state.posts.length === 1) {
        await gate.promise;
        return json({ error: "Member unavailable" }, 503);
      }
      const member = { ...body, id: "new" };
      state.members.push(member);
      return json(member, 201);
    }
    if (request.method() === "POST" && p === "/api/auth/invite") {
      state.invites++;
      await gate.promise;
      return json({ error: "Invite rejected" }, 400);
    }
    if (request.method() !== "GET") errors.push(request.method() + " " + p);
    if (p === "/api/auth/me") return json(owner);
    if (p === "/api/auth/users") return state.failRead ? json({ error: "Unavailable" }, 503) : json([owner]);
    if (p === "/api/members") return json(state.members);
    if (url.href === origin + "/api/auth/invites?pending=true") return json([]);
    if (p === "/members" || p.startsWith("/assets/")) {
      const asset = p === "/members" ? "/index.html" : p;
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    if (p.startsWith("/api/")) errors.push(p);
    return route.abort();
  });
  await page.goto(origin + "/members");
  await page.getByRole("cell", { name: owner.email }).waitFor();
  const button = name => page.getByRole("button", { name, exact: true });
  return { page, state, gate, button };
}

test("adding locks the draft, preserves it on rejection and only rereads after a successful retry", async t => {
  const { page, state, gate, button } = await fixture(t);
  const add = button("Add");
  const form = page.locator("form").filter({ has: add });
  const fields = ["Full Name", "Relation", "Email"].map(label => form.getByLabel(label));
  const values = Object.values(draft);
  for (const [i, field] of fields.entries()) await field.fill(values[i]);
  await Promise.all([page.waitForRequest(origin + "/api/members"), add.dblclick()]);
  for (const control of [...fields, add]) assert(await control.isDisabled());
  gate.resolve();
  await page.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "Add", exact: true, disabled: false }).waitFor();
  assert.deepEqual(await Promise.all(fields.map(field => field.inputValue())), values);
  assert.deepEqual(state.posts, [draft]);
  state.failRead = true;
  await add.click();
  await page.getByText("Member added.", { exact: true }).waitFor();
  const retry = button("Retry accounts");
  await retry.waitFor();
  assert(await add.isDisabled());
  state.failRead = false;
  await Promise.all([page.waitForResponse(origin + "/api/auth/users"), retry.click()]);
  await page.getByRole("cell", { name: draft.fullName }).waitFor();
  await page.getByRole("button", { name: "Add", exact: true, disabled: false }).waitFor();
  assert.deepEqual(state.posts, [draft, draft]);
  assert.equal(state.invites, 0);
});

test("a pending admin invitation locks every input until the rejection arrives", async t => {
  const { page, state, gate, button } = await fixture(t);
  const generate = button("Generate Invite");
  const form = page.locator("form").filter({ has: generate });
  const email = form.getByLabel("Email");
  const role = form.getByLabel("Role");
  const code = form.getByLabel("Fresh owner authenticator code");
  await email.fill(draft.email);
  await role.selectOption("ADMIN");
  await code.fill("123456");
  await Promise.all([page.waitForRequest(origin + "/api/auth/invite"), generate.click()]);
  for (const control of [email, role, code, generate]) assert(await control.isDisabled());
  gate.resolve();
  await page.getByRole("alert").filter({ hasText: "Invite rejected" }).waitFor();
  await page.getByRole("button", { name: "Generate Invite", disabled: false }).waitFor();
  for (const field of [email, role, code]) assert(await field.isEditable());
  assert.equal(state.invites, 1);
  assert.deepEqual(state.posts, []);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium" });
});
after(async () => { await browser?.close(); });

const origin = "https://test.invalid";
const title = "Test statement";
const bytes = Buffer.from("%PDF-1.4\nSynthetic test document\n%%EOF\n");
const users = [
  { id: "paused", email: "paused@test.invalid", role: "MEMBER", status: "SUSPENDED" },
  { id: "other", email: "other@test.invalid", role: "MEMBER", status: "SUSPENDED" },
  { id: "member", email: "member@test.invalid", role: "MEMBER", status: "ACTIVE" },
  { id: "advisor", email: "advisor@test.invalid", role: "ADVISOR", status: "ACTIVE" },
];

async function fixture(t, role, downloadStatus = 200) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  const state = { visible: true, readerIds: ["paused", "member"], downloadStatus };
  page.on("pageerror", err => errors.push(err.message));
  t.after(async () => {
    state.usersGate?.resolve();
    state.saveGate?.resolve();
    await context.close();
    assert.deepEqual(errors, []);
  });
  const timestamp = "2026-01-01T00:00:00.000Z";
  const doc = { id: "one", title, category: "TAX", createdAt: timestamp, updatedAt: timestamp };
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (p === "/api/auth/me") return json({ id: role.toLowerCase(), role, householdId: "home", email: "actor@test.invalid" });
    if (p === "/api/auth/users") {
      if (state.usersGate) await state.usersGate.promise;
      return json(users);
    }
    if (p === "/api/documents") {
      if (state.listFailure) return json({ error: "List unavailable" }, 503);
      const grant = role === "OWNER" ? { uploadedById: "advisor", readerIds: state.readerIds } : {};
      const rows = state.visible ? [{ ...doc, ...grant }] : [];
      if (state.extra) rows.push({ ...doc, ...grant, id: "two", title: "Another statement" });
      return json(rows);
    }
    if (p === "/api/documents/one/readers" && route.request().method() === "POST") {
      if (state.saveGate) await state.saveGate.promise;
      state.readerIds = route.request().postDataJSON().readerIds;
      return route.fulfill({ status: 204 });
    }
    if (p === "/api/documents/one/download") {
      if (state.downloadStatus === 401) return json({ error: "Session expired" }, 401);
      if (state.downloadStatus === 503) return json({ error: "Vault busy" }, 503);
      if (state.downloadStatus === 404) {
        state.visible = false;
        return json({ error: "Document not found" }, 404);
      }
      return route.fulfill({
        body: bytes, contentType: "application/octet-stream",
        headers: { "Content-Disposition": 'attachment; filename="document.pdf"' },
      });
    }
    if (p === "/documents" || p === "/login" || p.startsWith("/assets/")) {
      const asset = p.startsWith("/assets/") ? p : "/index.html";
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    return route.abort();
  });
  await page.goto(origin + "/documents");
  const link = page.getByText(title, { exact: true });
  await link.waitFor();
  const refresh = () => Promise.all([
    page.waitForResponse(origin + "/api/documents"),
    page.evaluate(() => window.dispatchEvent(new Event("focus"))),
  ]);
  return { page, link, state, doc, refresh };
}

test("owner can retain or remove a suspended reader without granting new or implicit access", async t => {
  const { page, state } = await fixture(t, "OWNER");
  const edit = page.getByRole("button", { name: "Manage access" });
  const paused = page.getByRole("checkbox", { name: /paused@test.invalid/ });
  const save = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(origin + "/api/documents/one/readers"),
      page.getByRole("button", { name: "Save access" }).click(),
    ]);
    return response.request().postDataJSON().readerIds.sort();
  };
  await edit.click();
  assert(await paused.isChecked());
  await page.getByText("advisor@test.invalid", { exact: false }).waitFor();
  const ineligible = page.getByRole("checkbox", { name: /other@test.invalid|advisor@test.invalid/, disabled: false });
  assert.equal(await ineligible.count(), 0);
  assert.deepEqual(await save(), ["member", "paused"]);
  await edit.click();
  await paused.uncheck();
  state.saveGate = Promise.withResolvers();
  const [request] = await Promise.all([
    page.waitForRequest(origin + "/api/documents/one/readers"),
    page.getByRole("button", { name: "Save access" }).click(),
  ]);
  assert(await paused.isDisabled());
  assert(await page.getByRole("checkbox", { name: /member@test.invalid/ }).isDisabled());
  state.saveGate.resolve();
  assert.deepEqual(request.postDataJSON().readerIds, ["member"]);
  await page.getByText("Access saved.", { exact: true }).waitFor();
});

test("refresh keeps a same-version draft but closes changed or unverified access editors", async t => {
  const { page, state, doc, refresh } = await fixture(t, "OWNER");
  const edit = page.getByRole("button", { name: "Manage access" });
  const save = page.getByRole("button", { name: "Save access" });
  const paused = page.getByRole("checkbox", { name: /paused@test.invalid/ });
  await edit.click();
  await paused.uncheck();
  state.extra = true;
  await refresh();
  await page.getByText("Another statement", { exact: true }).waitFor();
  assert.equal(await paused.isChecked(), false);
  const controls = [
    edit.first(), edit.last(), page.getByLabel("Search titles"), page.getByLabel("Filter by category"),
    page.getByRole("button", { name: "Upload", exact: true }),
  ];
  for (const control of controls) assert(await control.isDisabled());
  await page.getByRole("button", { name: "Cancel" }).click();
  for (const control of controls) assert(await control.isEnabled());

  await edit.first().click();
  await save.waitFor();
  doc.updatedAt = "2026-02-01T00:00:00.000Z";
  await refresh();
  await save.waitFor({ state: "hidden" });
  await edit.first().click();
  assert(await paused.isChecked());
  state.listFailure = true;
  await refresh();
  await save.waitFor({ state: "hidden" });
  await page.getByRole("alert").filter({ hasText: "List unavailable" }).waitFor();
});

test("late reader results cannot reopen an editor for a removed document", async t => {
  const { page, state, link, refresh } = await fixture(t, "OWNER");
  state.usersGate = Promise.withResolvers();
  const [request] = await Promise.all([
    page.waitForRequest(origin + "/api/auth/users"),
    page.getByRole("button", { name: "Manage access" }).click(),
  ]);
  state.visible = false;
  await refresh();
  await link.waitFor({ state: "hidden" });
  state.usersGate.resolve();
  await (await request.response())?.finished();
  await page.getByRole("button", { name: "Upload", exact: true, disabled: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Save access" }).count(), 0);
});

test("member returning to the vault loses the revoked title on refresh", async t => {
  const { page, link, state, refresh } = await fixture(t, "MEMBER");
  state.visible = false;
  await refresh();
  await link.waitFor({ state: "hidden" });
  assert.equal(page.url(), origin + "/documents");
});

test("a download with an expired session returns the advisor to sign-in", async t => {
  const { page, link } = await fixture(t, "ADVISOR", 401);
  await link.click();
  await page.waitForURL(origin + "/login");
  await page.getByRole("button", { name: "Sign in" }).waitFor();
});

test("a missing download alerts the advisor and refreshes the vault in place", async t => {
  const { page, link } = await fixture(t, "ADVISOR", 404);
  await Promise.all([page.waitForResponse(origin + "/api/documents"), link.click()]);
  await page.getByRole("alert").waitFor();
  await link.waitFor({ state: "hidden" });
  assert.equal(page.url(), origin + "/documents");
});

test("retrying a busy vault preserves the filename and bytes", async t => {
  const { page, link, state } = await fixture(t, "MEMBER", 503);
  await link.click();
  await page.getByRole("alert").filter({ hasText: "Vault busy" }).waitFor();
  state.downloadStatus = 200;
  const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.equal(file.suggestedFilename(), "document.pdf");
  assert.deepEqual(await readFile(await file.path()), bytes);
  assert.equal(page.url(), origin + "/documents");
});

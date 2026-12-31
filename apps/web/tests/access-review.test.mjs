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
const reviewPath = "/api/documents/access-review/";
const doc = { id: "one", title: "Test statement", category: "TAX", createdAt: "2026-01-01T00:00:00.000Z" };

async function fixture(t, role) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const advisor = { id: "advisor", email: "advisor@test.invalid", role: "ADVISOR", status: "ACTIVE" };
  const manager = { id: "manager", email: "manager@test.invalid", role: "OWNER", status: "ACTIVE" };
  const state = { advisor, reads: [], gate: null, fail: false };
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  t.after(async () => {
    state.gate?.resolve();
    await context.close();
    assert.deepEqual(errors, []);
  });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    if (url.origin !== origin || request.method() !== "GET") {
      errors.push(request.method() + " " + p);
      return route.abort();
    }
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (p === "/api/auth/me") return json({ id: "actor", role, householdId: "home", email: "actor@test.invalid" });
    if (p === "/api/accounts/net-worth/snapshot") return json({
      summary: { currency: "USD", assets: "0.00", liabilities: "0.00", netWorth: "0.00", partial: false }, history: [],
    });
    if (p === "/api/documents" && role !== "VIEWER") {
      const grants = ["OWNER", "ADMIN"].includes(role) ? { uploadedById: advisor.id, readerIds: [advisor.id] } : {};
      return json([{ ...doc, updatedAt: doc.createdAt, ...grants }]);
    }
    if (p === "/api/auth/users") {
      state.reads.push(p);
      return json([advisor, manager]);
    }
    if (p.startsWith(reviewPath)) {
      state.reads.push(p);
      const reader = [advisor, manager].find(u => p === reviewPath + u.id);
      if (!reader) return json({ error: "Unknown reader" }, 404);
      if (reader === advisor && state.gate) await state.gate.promise;
      if (state.fail) return json({ error: "Review unavailable" }, 503);
      return json({ reader, documents: [{ ...doc, viaRole: reader === manager,
        viaUpload: reader === advisor, granted: reader === advisor, allowed: reader.status === "ACTIVE" }] });
    }
    if (p === "/documents" || p.startsWith("/assets/")) {
      const asset = p === "/documents" ? "/index.html" : p;
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    if (p.startsWith("/api/")) errors.push(p);
    return route.abort();
  });
  await page.goto(origin + "/documents");
  if (role === "VIEWER") await page.getByRole("heading", { name: "Dashboard" }).waitFor();
  else await page.getByText(doc.title, { exact: true }).waitFor();
  assert.deepEqual(state.reads, []);
  const open = page.getByRole("button", { name: "Review by user" });
  const panel = page.getByRole("region", { name: "Access review" });
  const select = panel.getByLabel("Review user");
  const row = panel.getByRole("row").filter({ hasText: doc.title });
  return { page, state, open, panel, select, row };
}

test("non-managers never see or preload the review", async t => {
  for (const role of ["ADVISOR", "MEMBER", "VIEWER"]) {
    const { open, panel } = await fixture(t, role);
    assert.equal(await open.count(), 0, role);
    assert.equal(await panel.count(), 0, role);
  }
});

test("owner sees both sources, a suspension on focus and a read-only retry after failure", async t => {
  const { page, state, open, panel, select, row } = await fixture(t, "OWNER");
  const refresh = panel.getByRole("button", { name: "Refresh review" });
  await open.click();
  await select.locator('option[value="advisor"]').waitFor({ state: "attached" });
  assert.deepEqual(state.reads, ["/api/auth/users"]);
  await select.selectOption("advisor");
  await row.getByText("Allowed", { exact: true }).waitFor();
  assert.match(await row.innerText(), /Advisor upload/);
  assert.match(await row.innerText(), /Direct grant/);

  state.advisor.status = "SUSPENDED";
  state.gate = Promise.withResolvers();
  await Promise.all([
    page.waitForRequest(origin + reviewPath + "advisor"),
    page.evaluate(() => window.dispatchEvent(new Event("focus"))),
  ]);
  await row.waitFor({ state: "hidden" });
  state.gate.resolve();
  await row.getByText("Blocked", { exact: true }).waitFor();
  assert.match(await row.innerText(), /Direct grant/);
  state.fail = true;
  await refresh.click();
  await panel.getByRole("alert").waitFor();
  assert.equal(await row.count(), 0);
  state.fail = false;
  state.advisor.status = "ACTIVE";
  await refresh.click();
  await row.getByText("Allowed", { exact: true }).waitFor();
  assert.equal(await panel.getByRole("alert").count(), 0);
  assert.equal(state.reads.filter(p => p === reviewPath + "advisor").length, 4);
  await panel.getByRole("button", { name: "Close review" }).click();
  await panel.waitFor({ state: "hidden" });
});

test("a late advisor response cannot overwrite the admin's new selection", async t => {
  const { page, state, open, select, row } = await fixture(t, "ADMIN");
  await open.click();
  state.gate = Promise.withResolvers();
  const [old] = await Promise.all([
    page.waitForRequest(origin + reviewPath + "advisor"),
    select.selectOption("advisor"),
  ]);
  await select.selectOption("manager");
  await row.filter({ hasText: "Manager role" }).waitFor();
  state.gate.resolve();
  await (await old.response())?.finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await select.inputValue(), "manager");
  assert.match(await row.innerText(), /Manager role/);
  assert.doesNotMatch(await row.innerText(), /Advisor upload|Direct grant/);
});

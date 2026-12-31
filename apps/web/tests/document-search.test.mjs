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
const term = "qUaRtZ";
const date = "2026-01-01T00:00:00.000Z";
const doc = (id, title, category) => ({ id, title, category, createdAt: date, updatedAt: date });
const tax = doc("tax", "Quartz return", "TAX");
const lease = doc("lease", "Café 租约", "CONTRACT");
const report = doc("report", "Annual report", "STATEMENT");

async function fixture(t, role) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  const gate = Promise.withResolvers();
  const state = { docs: [tax, lease], posts: 0, failList: false };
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
    if (/quartz/i.test(url.href + (request.postData() ?? ""))) errors.push("Search term left the page");
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (url.pathname === "/api/auth/me") {
      return json({ id: "actor", email: "actor@test.invalid", role, householdId: "home" });
    }
    if (url.pathname === "/api/documents") {
      if (request.method() === "GET") {
        return state.failList ? json({ error: "List unavailable" }, 503) : json(state.docs);
      }
      if (request.method() === "POST") {
        if (++state.posts === 1) {
          await gate.promise;
          return json({ error: "File scanner unavailable" }, 503);
        }
        state.docs = [report, ...state.docs];
        state.failList = true;
        return json(report, 201);
      }
    }
    if (url.pathname === "/documents" || url.pathname.startsWith("/assets/")) {
      const asset = url.pathname === "/documents" ? "/index.html" : url.pathname;
      return route.fulfill({ path: fileURLToPath(new URL("../dist" + asset, import.meta.url)) });
    }
    if (url.pathname.startsWith("/api/")) errors.push("Unexpected API request");
    return route.abort();
  });
  const text = value => page.getByText(value, { exact: true });
  const search = page.getByRole("searchbox", { name: "Search titles" });
  const category = page.getByRole("combobox", { name: "Filter by category" });
  await page.goto(origin + "/documents");
  await text(tax.title).waitFor();
  return { page, search, category, text, state, gate };
}

test("title and category filters stay local and follow changes to a member's grants", async t => {
  const { page, search, category, text, state } = await fixture(t, "MEMBER");
  await search.fill("  CAFE\u0301 租  ");
  await text("1 of 2 documents").waitFor();
  assert(await text(lease.title).isVisible());
  await search.fill(term);
  await text(tax.title).waitFor();
  assert(await text("1 of 2 documents").isVisible());
  assert.equal(await text(lease.title).count(), 0);
  await category.selectOption("CONTRACT");
  await text("No matching documents.").waitFor();
  await category.selectOption("TAX");
  await text(tax.title).waitFor();
  assert.equal(page.url(), origin + "/documents");

  state.docs = [lease];
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await text("No matching documents.").waitFor();
  assert.equal(await text(tax.title).count(), 0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await text(lease.title).waitFor();
  assert.equal(await search.inputValue(), "");
  assert.equal(await text(tax.title).count(), 0);
});

test("rejected upload preserves the draft and retrying a failed refresh only reloads the list", async t => {
  const { page, search, category, text, state, gate } = await fixture(t, "ADVISOR");
  const all = await category.inputValue();
  await search.fill(term);
  await category.selectOption("TAX");
  const title = page.locator('input[name="title"]');
  const type = page.locator('select[name="category"]');
  const file = page.locator('input[name="file"]');
  const submit = page.locator("form").filter({ has: file }).locator('button[type="submit"]');
  await title.fill(report.title);
  await type.selectOption(report.category);
  await file.setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") });
  await text("1 of 2 documents").waitFor();
  await Promise.all([
    page.waitForRequest(r => r.method() === "POST" && r.url() === origin + "/api/documents"),
    submit.click(),
  ]);
  for (const field of [title, type, file, submit]) assert(await field.isDisabled());
  gate.resolve();
  await page.getByRole("alert").filter({ hasText: "File scanner unavailable" }).waitFor();
  assert.equal(await title.inputValue(), report.title);
  assert.equal(await type.inputValue(), report.category);
  assert.equal(await file.evaluate(input => input.files[0]?.name), "report.pdf");
  assert.equal(await search.inputValue(), term);
  assert.equal(await category.inputValue(), "TAX");

  await submit.click();
  const retry = page.getByRole("button", { name: "Retry list" });
  await retry.waitFor();
  await page.getByText(/Document uploaded\./).waitFor();
  assert.equal(await text(tax.title).count(), 0);
  assert.equal(await text(report.title).count(), 0);
  assert.equal(await text("No matching documents.").count(), 0);
  assert.equal(state.posts, 2);
  state.failList = false;
  await retry.click();
  for (const item of [tax, lease, report]) await text(item.title).waitFor();
  assert.equal(await search.inputValue(), "");
  assert.equal(await category.inputValue(), all);
  assert.equal(await title.inputValue(), "");
  assert.equal(await file.evaluate(input => input.files.length), 0);
  assert.equal(state.posts, 2);
});

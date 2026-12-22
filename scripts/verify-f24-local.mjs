// Run from the project root with node scripts/verify-f24-local.mjs. Chrome, loopback only.
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { fixture } from "./f17-fixture.mjs";

fixture.auditLogs.find(log => log.entityId === "sample-tab").userId = "admin";
const origin = "http://127.0.0.1:5194";
const key = "game-parlour-management-system/v1";
const server = await createServer({
  envDir: false,
  cacheDir: "node_modules/.vite-f24",
  define: { "import.meta.env.VITE_SUPABASE_URL": "undefined", "import.meta.env.VITE_SUPABASE_ANON_KEY": "undefined" },
  server: { host: "127.0.0.1", port: 5194, strictPort: true, hmr: false }
});
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const dialog = page => page.getByRole("dialog");
const method = page => dialog(page).getByRole("combobox", { name: /^Payment Mode/ });
const issue = page => button(dialog(page), "Issue Final Bill");
const state = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
const card = (page, name) => page.locator(".pos-card").filter({ hasText: name });
const errors = [];
let browser;

async function scenario(name, test) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async prompt => {
    errors.push(prompt.message());
    await prompt.dismiss();
  });
  await page.addInitScript(({ key, fixture }) => {
    if (window !== window.top) return;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(fixture));
    window.print = () => { throw Error("Unexpected print"); };
  }, { key, fixture });
  try {
    await page.goto(origin);
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password", { exact: true }).fill("local-pos");
    await button(page, "Sign In").click();
    await expect(page.locator(".pos-floor")).toBeVisible();
    await test(page);
    expect(errors).toEqual([]);
    console.log("Passed", name);
  } catch (error) {
    console.error(name, errors, await dialog(page).allInnerTexts());
    throw error;
  } finally {
    await page.close();
  }
}

async function showCheck(page) {
  await expect(issue(page)).toBeDisabled();
  await button(page, "Print Customer Copy").click();
  await button(page, "Shown on screen").click();
  await expect(issue(page)).toBeEnabled();
}

async function food(page) {
  await card(page, "Sara").click();
  await page.locator(".pos-products button").filter({ hasText: "Fries" }).click();
  await button(page, "Close bill").click();
  await expect(method(page)).toHaveValue("");
  await showCheck(page);
}

async function invalid(page, submit, focus) {
  const before = await state(page);
  await submit.click();
  await expect(dialog(page).getByRole("alert").filter({ hasText: "Choose a payment method" }).first()).toBeVisible();
  await expect(focus).toBeFocused();
  await expect(focus).toHaveAttribute("aria-invalid", "true");
  await expect(focus).toBeInViewport();
  expect(await state(page)).toEqual(before);
}

async function save(page) {
  const pending = await method(page).inputValue() === "deferred";
  await issue(page).dblclick();
  // Local printer is unavailable. A checkout can queue multiple receipt copies.
  const notice = page.getByRole("dialog", { name: /Saved bill/ });
  if (!pending) await expect(notice).toBeVisible();
  await expect.poll(async () => (await state(page)).bills.length).toBe(3);
  for (let copy = 0; copy < 4 && await notice.isVisible(); copy++) {
    await button(notice, "Clear this print notice").click();
  }
  await expect(notice).toHaveCount(0);
  const { bills } = await state(page);
  expect(bills).toHaveLength(3);
  return bills.find(bill => !bill.id.startsWith("prior"));
}

try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome", headless: true });
  await scenario("food, cancel, re-open, double tap, replacement", async page => {
    await food(page);
    const beforePreview = await state(page);
    await expect(page.getByTitle("Unpaid customer copy")).toBeVisible();
    expect(await state(page)).toEqual(beforePreview);
    await invalid(page, issue(page), method(page));
    await method(page).selectOption("cash");
    await button(dialog(page), "Cancel").click();
    await button(page, "Close bill").click();
    await expect(method(page)).toHaveValue("");
    await showCheck(page);
    await method(page).selectOption("upi");
    const bill = await save(page);
    expect((await state(page)).payments).toMatchObject([{ mode: "upi", amount: 140 }]);
    await button(page, "Bill Register").click();
    await button(page.getByRole("row").filter({ hasText: bill.billNumber }), "Replace").click();
    await expect(method(page)).toHaveValue("");
    await method(page).selectOption("cash");
    await dialog(page).getByLabel("Customer Name").fill("Different customer");
    await expect(method(page)).toHaveValue("");
    await dialog(page).getByLabel("Replacement Reason").fill("Local correction");
    await invalid(page, button(dialog(page), "Issue Replacement Bill"), method(page));
  });

  await scenario("full split requires two positive amounts", async page => {
    await food(page);
    await method(page).selectOption("split");
    const cash = dialog(page).getByLabel(/Cash Amount/);
    const upi = dialog(page).getByLabel(/UPI Amount/);
    await cash.fill("-50");
    await issue(page).click();
    await expect(cash).toBeFocused();
    await expect(cash).toHaveValue("-50");
    await cash.fill("140");
    const before = await state(page);
    await issue(page).click();
    await expect(dialog(page).getByRole("alert").first()).toBeVisible();
    expect(await state(page)).toEqual(before);
    await expect(cash).toHaveValue("140");
    await expect(upi).toBeFocused();
    await cash.fill("60");
    await upi.fill("80");
    await save(page);
    expect((await state(page)).payments.map(p => [p.mode, p.amount]).sort()).toEqual([["cash", 60], ["upi", 80]]);
  });

  await scenario("group settlement with a separate split", async page => {
    await button(page, "Bill Register").click();
    await page.getByRole("button", { name: /Receivables/ }).click();
    const row = page.getByRole("row").filter({ hasText: "Aman" });
    await button(row, "View").click();
    await page.getByLabel("Select all pending bills").check();
    await button(row, "Settle").click();
    const confirm = button(dialog(page), "Confirm Settlement");
    await expect(method(page)).toHaveValue("");
    await invalid(page, confirm, method(page));
    await method(page).selectOption("split");
    await dialog(page).getByLabel(/Cash Amount/).fill("60");
    await dialog(page).getByLabel(/UPI Amount/).fill("140");
    await confirm.evaluate(button => { button.click(); button.click(); });
    await expect(confirm).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: /Saved bill/ })).toBeVisible();
    const { bills, payments } = await state(page);
    expect(bills.map(b => b.amountDue)).toEqual([0, 0]);
    expect(new Set(payments.map(p => p.settlementGroupId)).size).toBe(1);
    expect(payments.reduce((sum, p) => sum + p.amount, 0)).toBe(200);
  });

  Object.assign(fixture.sessions[0], { playMode: "solo", ltpEligible: true });
  for (const dashboard of [false, true]) {
    await scenario((dashboard ? "Dashboard" : "POS") + " LTP and previous dues", async page => {
      if (dashboard) {
        await button(page, "Live Dashboard").click();
        await button(page.locator(".station-card").filter({ hasText: "Pool 03" }), "Close Bill").click();
      } else {
        await card(page, "Pool 03").click();
        await button(page, "Review & issue bill →").click();
      }
      const ltp = dialog(page).getByLabel(/LTP Result/);
      const panel = page.locator(".previous-dues-panel");
      const previous = panel.getByRole("combobox");
      await expect(panel).toContainText("0 of 2 selected");
      await expect(method(page)).toHaveValue("");
      await invalid(page, button(page, "Print Customer Copy"), ltp);
      await expect(method(page)).toHaveAttribute("aria-invalid", "true");
      await method(page).selectOption("cash");
      await button(page, "Print Customer Copy").click();
      await expect(ltp).toBeFocused();
      await expect(method(page)).toHaveValue("cash");
      await ltp.selectOption("lost");
      await button(panel, "Select all").click();
      await expect(previous).toHaveValue("");
      await showCheck(page);
      await invalid(page, issue(page), previous);
      await previous.selectOption("upi");
      await panel.getByLabel(/LOCAL-DUE-1/).uncheck();
      await expect(previous).toHaveValue("");
      await previous.selectOption("upi");
      await expect(method(page)).toHaveValue("cash");
      await showCheck(page);
      const bill = await save(page);
      const { payments, sessions } = await state(page);
      expect(sessions[0].status).toBe("closed");
      expect(payments).toHaveLength(2);
      expect(payments.find(p => p.billId === bill.id)).toMatchObject({ mode: "cash", amount: bill.total });
      expect(payments.find(p => p.billId !== bill.id)).toMatchObject({ mode: "upi", amount: 80 });
    });
  }

  for (const upfront of [false, true]) {
    await scenario("Pay Later, upfront split " + upfront + ", repeated settlements", async page => {
      await food(page);
      const modal = dialog(page);
      await method(page).selectOption("deferred");
      if (upfront) {
        await modal.getByLabel(/Collect Upfront/).fill("50");
        const mode = modal.getByRole("combobox", { name: /Upfront Mode/ });
        await invalid(page, issue(page), mode);
        await expect(modal.getByLabel(/Collect Upfront/)).toHaveValue("50");
        await mode.selectOption("split");
        const before = await state(page);
        await issue(page).click();
        await expect(mode).toHaveValue("split");
        expect(await state(page)).toEqual(before);
        await modal.getByLabel(/Cash Amount/i).fill("20");
        await modal.getByLabel(/UPI Amount/i).fill("30");
      }
      const bill = await save(page);
      expect(bill.amountDue).toBe(upfront ? 90 : 140);
      expect((await state(page)).payments).toHaveLength(upfront ? 2 : 0);
      await button(page, "Bill Register").click();
      const row = page.getByRole("row").filter({ hasText: bill.billNumber });
      const confirm = button(modal, "Confirm Settlement");
      await button(row, "Settle").click();
      await expect(method(page)).toHaveValue("");
      await invalid(page, confirm, method(page));
      if (upfront) {
        await method(page).selectOption("cash");
        await modal.getByLabel(/Cash Amount/).fill("40");
      } else {
        await method(page).selectOption("split");
        await modal.getByLabel(/Amount to Collect/).fill("40");
        await modal.getByLabel(/Cash Amount/).fill("15");
        await modal.getByLabel(/UPI Amount/).fill("20");
        const before = await state(page);
        await confirm.click();
        await expect(modal.getByRole("alert").first()).toBeVisible();
        expect(await state(page)).toEqual(before);
        await expect(modal.getByLabel(/Cash Amount/)).toHaveValue("15");
        await modal.getByLabel(/UPI Amount/).fill("25");
      }
      await confirm.evaluate(button => { button.click(); button.click(); });
      await expect(modal).toHaveCount(0);
      await button(row, "Settle").click();
      await expect(method(page)).toHaveValue("");
      await method(page).selectOption("upi");
      await modal.getByRole("button", { name: /Pay Full Amount/ }).click();
      await confirm.click();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByRole("dialog", { name: /Saved bill/ })).toBeVisible();
      const { bills, payments } = await state(page);
      expect(bills.find(b => b.id === bill.id)).toMatchObject({ amountDue: 0, amountPaid: 140 });
      expect(payments.map(p => [p.mode, p.amount]).sort()).toEqual([
        ...(upfront ? [["cash", 20], ["upi", 30], ["cash", 40]] : [["cash", 15], ["upi", 25]]), ["upi", upfront ? 50 : 100]
      ].sort());
    });
  }
} finally {
  await browser?.close();
  await server.close();
}

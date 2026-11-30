// Run from the checkout root: node scripts/f01-previous-dues-browser.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

const key = "game-parlour-management-system/v1";
const who = { customerId: "f01-guest", customerName: "F01 Guest", customerPhone: "9000000001" };
const button = (region, name) => region.getByRole("button", { name, exact: true });

function fixture(kind, count) {
  const createdAt = new Date(Date.now() - 45 * 60_000).toISOString();
  const user = { id: "qa", name: "QA", username: "qa", password: "f01-test", role: "admin", active: true };
  const item = {
    id: "drink",
    name: "F01 Drink",
    category: "Food",
    price: 60,
    stockQty: 100,
    isReusable: false,
    active: true,
    unit: "piece"
  };
  const line = {
    id: "item-1",
    inventoryItemId: item.id,
    name: item.name,
    quantity: 1,
    unitPrice: 60,
    addedAt: createdAt
  };
  const station = { id: "station", name: "F01 Table", mode: "timed", active: true, ltpEnabled: false };
  const price = {
    id: "price",
    stationId: station.id,
    label: "All day",
    startMinute: 0,
    endMinute: 1440,
    hourlyRate: 300
  };
  const bills = Array.from({ length: count + 1 }, (_, i) => {
    const total = (1001 + 100 * i) / 100;
    return {
      ...who,
      ...(i === count && { customerId: "other", customerName: "Other Guest", customerPhone: "9000000002" }),
      id: "old-" + i,
      billNumber: "F01-" + i,
      status: "pending",
      issuedAt: new Date(Date.parse(createdAt) - (count - i) * 60_000).toISOString(),
      createdAt,
      issuedByUserId: user.id,
      total,
      subtotal: total,
      amountDue: total,
      amountPaid: 0,
      totalDiscountAmount: 0,
      billDiscountAmount: 0,
      paymentMode: "deferred",
      roundOffEnabled: false,
      roundOffAmount: 0,
      lineDiscounts: [],
      lines: [],
      receiptType: "digital"
    };
  });
  return {
    users: [user],
    customers: [{ id: who.customerId, name: who.customerName, phone: who.customerPhone, createdAt }],
    businessProfile: { name: "F01 venue", logoText: "F01", address: "Test", primaryPhone: "", receiptFooter: "" },
    inventoryCategories: ["Food"],
    inventoryItems: [item],
    stations: [station],
    pricingRules: [price],
    bills,
    payments: [],
    auditLogs: [],
    sessions:
      kind === "session"
        ? [
            {
              ...who,
              id: "session",
              stationId: station.id,
              stationNameSnapshot: station.name,
              mode: "timed",
              status: "active",
              startedAt: createdAt,
              items: [line],
              pricingSnapshot: [price],
              pauseLogIds: [],
              playMode: "group"
            }
          ]
        : [],
    customerTabs: kind === "tab" ? [{ ...who, id: "tab", createdAt, status: "open", items: [line] }] : []
  };
}

async function snapshot(page) {
  return page.evaluate((key) => {
    const { bills, payments, auditLogs } = JSON.parse(localStorage.getItem(key));
    const receipts = Object.keys(localStorage)
      .filter((k) => k.startsWith("bp-receipt-outbox-v1:"))
      .map((k) => JSON.parse(localStorage.getItem(k)).document.billId)
      .sort();
    return { bills, payments, auditLogs, receipts };
  }, key);
}

async function scenario(browser, origin, kind, count, selection, mode) {
  const context = await browser.newContext({ viewport: { width: kind === "tab" ? 390 : 1200, height: 850 } });
  try {
    // Every request stays on the ephemeral local server, including when an actual printer is installed.
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const seed = fixture(kind, count);
    await page.addInitScript(
      ({ key, seed }) => {
        if (window.top === window && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(seed));
      },
      { key, seed }
    );
    await page.goto(origin);
    await page.getByLabel("Username").fill("qa");
    await page.getByLabel("Password", { exact: true }).fill("f01-test");
    await button(page, "Sign In").click();
    const open = button(page, "Close Bill");
    await open.click();
    const before = await snapshot(page);
    const dialog = page.getByRole("dialog").filter({ has: button(page, "Issue Bill") });
    const dues = dialog.locator(".previous-dues-panel");
    const boxes = dues.getByRole("checkbox");
    const checked = dues.locator("input:checked");
    const select = button(dues, "Select all");
    const clear = button(dues, "Deselect all");
    const selected =
      selection === "none" ? [] : selection === "subset" ? [0, count - 1] : Array.from({ length: count }, (_, i) => i);
    if (count) {
      await expect(boxes).toHaveCount(count);
      await expect(checked).toHaveCount(count);
      for (const control of [select, clear]) {
        await control.scrollIntoViewIfNeeded();
        const bounds = await control.boundingBox();
        assert.ok(
          bounds && bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width,
          "bulk control outside viewport"
        );
      }
      await clear.focus();
      await clear.press("Enter");
      await expect(checked).toHaveCount(0);
      await expect(dialog.locator(".previous-due-line")).toHaveCount(0);
      await boxes.first().check();
      await select.click();
      await expect(checked).toHaveCount(count);
      await boxes.last().uncheck();
      await expect(checked).toHaveCount(count - 1);
      await button(dialog, "Cancel").click();
      assert.deepEqual(await snapshot(page), before, "cancel or selection wrote financial data");
      await open.click();
      await expect(checked).toHaveCount(count);
      await dues.getByRole("combobox").selectOption(mode);
      await clear.click();
      if (selection === "all") await select.click();
      else for (const i of selected) await boxes.nth(i).check();
      await expect(checked).toHaveCount(selected.length);
      await expect(dialog.locator(".previous-due-line")).toHaveCount(selected.length);
      const total = selected.reduce((sum, i) => sum + Math.round(seed.bills[i].total * 100), 0) / 100;
      const tender = dues.getByRole("textbox");
      assert.equal(Number(await tender.first().inputValue()), total);
      if (selection === "part-payment") {
        await tender.first().fill("11.01");
        await tender.first().blur();
      }
      if (mode === "split") {
        assert.equal(Number(await tender.last().inputValue()), 0);
        await tender.first().fill("1");
        await tender.last().fill((total - 1).toFixed(2));
        await tender.last().blur();
      }
    } else await expect(dues).toHaveCount(0);
    assert.deepEqual(await snapshot(page), before);
    await button(dialog, "Issue Bill").click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    const after = await snapshot(page);
    assert.equal(after.bills.length, before.bills.length + 1);
    const issued = after.bills.find((b) => !before.bills.some((old) => old.id === b.id));
    assert.ok(issued);
    const paid = (selection === "part-payment" ? [0, 1] : selected).map((i) => seed.bills[i].id);
    const linked = after.payments.filter((p) => p.relatedCheckoutBillId === issued.id);
    assert.deepEqual([...new Set(linked.map((p) => p.billId))].sort(), [...paid].sort());
    for (const old of before.bills) {
      const current = after.bills.find((b) => b.id === old.id);
      if (paid.includes(old.id)) {
        const expectedPayment =
          selection === "part-payment" && old.id === "old-1" ? 100 : Math.round(old.amountDue * 100);
        const due = Math.round(old.amountDue * 100) - expectedPayment;
        assert.equal(current.amountDue, due / 100);
        assert.equal(current.status, due ? "pending" : "issued");
        const paidPaise = linked
          .filter((p) => p.billId === old.id)
          .reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
        assert.equal(paidPaise, expectedPayment);
      } else assert.deepEqual(current, old);
    }
    assert.deepEqual(
      after.auditLogs
        .filter((a) => a.action === "bill_settled")
        .map((a) => a.entityId)
        .sort(),
      [...paid].sort()
    );
    const settled = paid.filter((id) => after.bills.find((b) => b.id === id).status === "issued");
    assert.deepEqual(after.receipts, [issued.id, issued.id, ...settled].sort());
    assert.equal(after.payments.filter((p) => p.billId === issued.id).length, 1);
    if (kind === "tab") assert.equal(issued.total, 60);
    assert.deepEqual(errors, []);
    console.log("PASS", kind, count, selection, mode);
  } finally {
    await context.close();
  }
}

const server = await createServer({
  envDir: false,
  logLevel: "error",
  define: { "import.meta.env.VITE_SUPABASE_URL": '""', "import.meta.env.VITE_SUPABASE_ANON_KEY": '""' },
  server: { host: "127.0.0.1", port: 0, hmr: false }
});
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (existsSync(macChrome) ? macChrome : undefined);
  const browser = await chromium.launch({ executablePath });
  try {
    for (const kind of ["session", "tab"]) {
      for (const args of [
        [0, "none", "cash"],
        [1, "none", "upi"],
        [8, "all", "cash"],
        [10, "subset", "split"],
        [3, "part-payment", "upi"]
      ]) {
        await scenario(browser, origin, kind, ...args);
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}

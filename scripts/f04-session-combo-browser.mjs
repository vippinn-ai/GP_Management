// Local browser acceptance. Start from the checkout root.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

const storageKey = "game-parlour-management-system/v1";
const button = (region, name) => region.getByRole("button", { name, exact: true });
const now = new Date("2026-12-01T09:00:00Z");
const startedAt = new Date(now - 60 * 60000).toISOString();

function fixture(status) {
  const station = {
    id: "station",
    name: status === "paused" ? "Snooker" : "PlayStation",
    mode: "timed",
    active: true,
    ltpEnabled: false
  };
  const rule = {
    id: "price",
    stationId: station.id,
    label: "All day",
    startMinute: 0,
    endMinute: 1440,
    hourlyRate: 120
  };
  const customer = { customerId: "guest", customerName: "Test Guest", customerPhone: "9000000001" };
  const paused = status === "paused";
  const item = (id, name, price, stockQty) => ({
    id,
    name,
    price,
    stockQty,
    category: "Food",
    isReusable: false,
    active: true,
    unit: "piece"
  });
  const combo = {
    id: "meal",
    name: "Snack and drink",
    type: "consumables",
    active: true,
    price: 75,
    includedMinutes: 0,
    stationIds: [],
    fixedItems: [{ sellableOptionId: "chips", quantity: 1 }],
    definitionRevision: 1,
    choiceGroups: [{ id: "beverage", label: "Choose drink", requiredQuantity: 1, optionIds: ["juice", "cola"] }],
    createdAt: startedAt,
    updatedAt: startedAt
  };
  return {
    users: [{ id: "qa", name: "QA", username: "qa", password: "f04-test", role: "admin", active: true }],
    customers: [
      { id: customer.customerId, name: customer.customerName, phone: customer.customerPhone, createdAt: startedAt }
    ],
    businessProfile: { name: "F04 venue", logoText: "F04", address: "Test", primaryPhone: "", receiptFooter: "" },
    inventoryCategories: ["Food"],
    inventoryItems: [
      item("chips", "Salted chips", 45, 3),
      item("juice", "Apple juice", 50, 2),
      item("cola", "Cola", 40, 1)
    ],
    combos: [
      combo,
      { ...combo, id: "archived", name: "Archived meal", active: false },
      { ...combo, id: "game", type: "game", stationIds: ["station"], name: "Game pot", includedMinutes: 30 }
    ],
    stations: [station],
    pricingRules: [rule],
    bills: [],
    payments: [],
    auditLogs: [],
    customerTabs: [],
    sessionPauseLogs: paused
      ? [{ id: "pause", sessionId: "session", pausedAt: new Date(now - 15 * 60000).toISOString() }]
      : [],
    sessions: [
      {
        ...customer,
        id: "session",
        stationId: station.id,
        stationNameSnapshot: station.name,
        mode: "timed",
        status,
        startedAt,
        items: [],
        pricingSnapshot: [rule],
        pauseLogIds: paused ? ["pause"] : [],
        playMode: "group"
      }
    ]
  };
}

async function signIn(page) {
  await page.getByLabel("Username").fill("qa");
  await page.getByLabel("Password", { exact: true }).fill("f04-test");
  await button(page, "Sign In").click();
}

async function persisted(page) {
  return page.evaluate(
    (key) => ({
      state: JSON.parse(localStorage.getItem(key)),
      receipts: Object.keys(localStorage)
        .filter((k) => k.startsWith("bp-receipt-outbox-v1:"))
        .map((k) => JSON.parse(localStorage.getItem(k)).document)
    }),
    storageKey
  );
}

async function scenario(browser, origin, status) {
  const context = await browser.newContext({
    viewport: { width: status === "paused" ? 420 : 1280, height: 900 }
  });
  try {
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(now);
    const seed = fixture(status);
    await page.addInitScript(
      ({ key, seed }) => {
        if (window.top === window && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(seed));
      },
      { key: storageKey, seed }
    );
    await page.goto(origin);
    await signIn(page);
    await button(page, "Manage").click();
    const dialog = page.getByRole("dialog");
    const sessionBefore = (await persisted(page)).state.sessions[0];
    for (let count = 1; count <= 2; count++) {
      await button(dialog, "Add food/drink combo").click();
      const picker = dialog.getByRole("combobox", { name: "Food/drink combo", exact: true });
      await expect(picker.locator("option")).toHaveCount(2);
      const meal = picker.getByRole("option", { name: /Snack and drink/ });
      await expect(meal).toHaveCount(1);
      await picker.selectOption(await meal.getAttribute("value"));
      await dialog.getByRole("combobox", { name: /Choose drink/ }).selectOption("juice");
      await button(dialog, "Apply combo").click();
      await expect.poll(async () => (await persisted(page)).state.sessions[0].comboApplications?.length).toBe(count);
    }
    const search = dialog.getByRole("textbox", { name: "Search inventory item" });
    await search.fill("Salted chips");
    await search.press("Enter");
    await button(dialog, "Add Item").click();
    await expect.poll(async () => (await persisted(page)).state.sessions[0].items.length).toBe(5);
    await page.reload();
    const { state } = await persisted(page);
    await signIn(page);
    const current = state.sessions[0];
    for (const field of ["status", "stationId", "startedAt", "pricingSnapshot", "pauseLogIds", "playMode"]) {
      assert.deepEqual(current[field], sessionBefore[field], field);
    }
    assert.equal(new Set(current.comboApplications.map((a) => a.id)).size, 2);
    assert.deepEqual(
      state.inventoryItems.map((i) => i.stockQty),
      [3, 2, 1]
    );
    await button(page, "Manage").click();
    await button(dialog, "Proceed to Checkout").click();
    await button(dialog, "Issue Bill").click();
    await expect(button(dialog, "Issue Bill")).toHaveCount(0);
    await page.reload();
    const after = await persisted(page);
    const [bill] = after.state.bills;
    assert.equal(after.state.bills.length, 1);
    assert.equal(after.state.payments.filter((p) => p.billId === bill.id).length, 1);
    assert.equal(after.state.sessions[0].status, "closed");
    const gameCharge = status === "paused" ? 90 : 120;
    assert.equal(bill.total, gameCharge + 150 + 45);
    assert.deepEqual(
      bill.lines.filter((l) => l.type === "session_charge").map((l) => l.total),
      [gameCharge]
    );
    assert.deepEqual(
      bill.lines.filter((l) => l.type === "combo_package").map((l) => l.total),
      [75, 75]
    );
    assert.deepEqual(
      bill.lines.filter((l) => l.type === "inventory_item" && l.comboApplicationId).map((l) => l.total),
      [0, 0, 0, 0]
    );
    assert.equal(
      bill.lines.some((l) => l.type === "combo_detail"),
      false
    );
    assert.deepEqual(
      after.state.inventoryItems.map((i) => i.stockQty),
      [0, 0, 1]
    );
    assert.equal(after.receipts.length, 2);
    for (const receipt of after.receipts) {
      assert.equal(receipt.billId, bill.id);
      assert.match(receipt.html, /Snack and drink/);
      assert.doesNotMatch(receipt.html, /0 min.*play included/);
    }
    assert.deepEqual(errors, []);
    console.log("PASS", status, "two combos, extra item, checkout, stock and receipt copies");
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
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (existsSync(chrome) ? chrome : undefined)
  });
  try {
    for (const status of ["active", "paused"])
      await scenario(browser, "http://127.0.0.1:" + server.httpServer.address().port, status);
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}

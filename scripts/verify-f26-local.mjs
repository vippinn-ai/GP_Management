// Start scripts/f17-local-review.mjs first. Isolated Chrome contexts, loopback only.
import { expect } from "@playwright/test";
import { scenario, button, card, item, data, browser } from "./f17-harness.mjs";

function seed(state) {
  state.auditLogs.find(log => log.entityId === "sample-tab").userId = "admin";
  Object.assign(state.inventoryItems[1], { name: "Maggi", stockQty: 3, price: 60 });
}
async function order(page, game) {
  const name = game ? "Pool 03" : "Sara";
  const copies = [];
  await page.route("http://127.0.0.1:18765/**", route => {
    const request = route.request();
    if (request.url().endsWith("/status")) return route.fulfill({json:{ready:true,token:"test",printer:"Local mock"}});
    if (!request.url().endsWith("/receipts")) return route.abort();
    copies.push(...request.postDataJSON().copies);
    return route.fulfill({json:{accepted:true,acceptedCount:copies.length}});
  });
  await card(page, name).tap();
  const product = item(page, "Maggi");
  const row = page.locator(".pos-lines p").filter({hasText: "Maggi"});
  const plus = button(page, "Increase Maggi");
  const minus = button(page, "Decrease Maggi");
  async function check(q) {
    await expect(row).toHaveCount(q ? 1 : 0);
    if (q) {
      await expect(row).toContainText("Maggi × " + q);
      await expect(row.locator("b")).toContainText(String(q * 60));
    }
    const state = await data(page);
    const lines = (game ? state.sessions : state.customerTabs)[0].items;
    expect(lines.reduce((n, l) => n + l.quantity, 0)).toBe(q);
    expect(state.inventoryItems[1].stockQty).toBe(3);
    const movements = (state.stockMovements ?? []).filter(m => m.itemId === "item1");
    expect(movements.reduce((n, m) => n + m.quantity, 0)).toBe(game && q ? -q : 0);
  }
  await product.tap();
  await check(1);
  const saved = await data(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "game-parlour-management-system/v1") {
        Storage.prototype.setItem = original;
        throw new DOMException("Full", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
  await plus.tap();
  await expect(page.getByText(/Local save failed/)).toBeVisible();
  expect(await data(page)).toEqual(saved);
  await check(1);
  await product.tap();
  await check(2);
  await plus.tap();
  await check(3);
  await expect(product).toBeDisabled();
  const before = await data(page);
  page.once("dialog", d => d.dismiss());
  await plus.tap();
  expect(await data(page)).toEqual(before);
  await minus.tap();
  await check(2);
  await page.reload();
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", {exact:true}).fill("local-pos");
  await button(page, "Sign In").click();
  await card(page, name).tap();
  await check(2);
  await minus.tap();
  await check(1);
  page.once("dialog", d => d.dismiss());
  await minus.tap();
  await check(1);
  page.once("dialog", d => d.accept());
  await minus.tap();
  await check(0);
  await product.tap();
  await plus.dblclick();
  await check(3);
  await minus.tap();
  await check(2);
  await button(page, game ? "Review & issue bill →" : "Close bill").click();
  await page.getByLabel("Payment Mode", {exact:true}).selectOption("cash");
  await button(page, "Print Customer Copy").click();
  await button(page, "Paper copy received").click();
  await button(page, "Issue Final Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  await expect.poll(() => copies.length).toBe(2);
  expect(copies.map(c => c.copy).sort()).toEqual(["CUSTOMER","VENUE"]);
  for (const copy of copies) {
    const rows = await page.evaluate(html => [...new DOMParser().parseFromString(html, "text/html")
      .querySelectorAll("tbody tr")].map(row => row.textContent).filter(text => text.includes("Maggi")), copy.html);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/Maggi.*2.*60.*120/);
  }
  const { bills, inventoryItems, payments, stockMovements } = await data(page);
  const sales = stockMovements.filter(m => m.type === "sale" && m.relatedBillId === bills[0].id);
  expect(sales.reduce((n,m) => n + m.quantity, 0)).toBe(-2);
  const sold = bills[0].lines.filter(l => l.inventoryItemId === "item1");
  expect(sold.reduce((n, l) => n + l.quantity, 0)).toBe(2);
  expect(sold.reduce((n, l) => n + l.total, 0)).toBe(120);
  expect(payments[0].amount).toBe(bills[0].total);
  expect(inventoryItems[1].stockQty).toBe(1);
}
async function packs(page) {
  await card(page, "Pool 03").tap();
  const minus = button(page,"Decrease Maggi");
  await minus.dblclick();
  await expect(page.locator(".pos-lines")).toContainText("Maggi × 1 · Pack of 10");
  const state = await data(page);
  expect(state.sessions[0].items[0].quantity).toBe(1);
  expect(state.stockMovements.filter(m => m.type === "session_reservation_void").map(m => m.quantity)).toEqual([10,10]);
  await button(page,"Increase Maggi").tap();
  await expect(page.locator(".pos-lines")).toContainText("Maggi × 2 · Pack of 10");
  await minus.tap();
  await expect(page.locator(".pos-lines")).toContainText("Maggi × 1 · Pack of 10");
}
try {
  await scenario("rapid taps respect stock held on unbilled games", async page => {
    await card(page, "Pool 03").tap();
    await item(page,"Maggi").tap();
    const plus = button(page,"Increase Maggi");
    await expect(plus).toBeVisible();
    const warnings = [];
    page.on("dialog", async prompt => { warnings.push(prompt.message()); await prompt.dismiss(); });
    await plus.dblclick();
    await expect.poll(() => warnings.length).toBe(1);
    expect(warnings[0]).toMatch(/not enough stock/i);
    await expect(page.locator(".pos-lines")).toContainText("Maggi × 2");
    expect((await data(page)).sessions[0].items).toHaveLength(2);
  }, "admin", 768, state => {
    seed(state);
    state.sessions.push({...state.sessions[0], id:"held", stationId:"station1", stationNameSnapshot:"Pool 02",
      customerName:"Other", status:"closed", closeDisposition:"hopped", endedAt:new Date().toISOString(),
      items:[{id:"held-line",inventoryItemId:"item1",name:"Maggi",quantity:1,unitPrice:60,addedAt:new Date().toISOString()}]});
  });
  await scenario("multi-pack game line and rapid minus", packs, "admin", 640, state => {
    seed(state);
    Object.assign(state.inventoryItems[1], {stockQty:30, cigarettePack:{size:10,packPrice:500}});
    state.sessions[0].items.push({id:"pack", inventoryItemId:"item1", name:"Maggi", soldAsPackOf:10, quantity:3, unitPrice:500, addedAt:new Date().toISOString()});
  });
  for (const game of [true, false]) {
    await scenario(game ? "game quantities" : "food tab quantities", page => order(page, game), "admin", 768, seed);
  }
} finally {
  await browser.close();
}

// Run against scripts/f17-local-review.mjs only. Each checkout starts in its own browser context.
import { expect } from "@playwright/test";
import { scenario, button, dialog, card, item, data, sampleGame, browser } from "./f17-harness.mjs";

function seedInventory(state) {
  const base = state.inventoryItems[0];
  state.inventoryItems.push(
    { ...base, id: "flask", name: "Water flask", stockQty: 1, isReusable: true, price: 25 },
    {
      ...base,
      id: "momos",
      name: "Momos",
      category: "Food",
      stockQty: 12,
      barcode: "500001",
      sellBaseItem: false,
      saleVariants: [
        { id: "plate", name: "Six momos", price: 80, stockUnitsPerSale: 6, barcode: "500006", active: true },
        { id: "retired", name: "Retired plate", price: 60, stockUnitsPerSale: 4, active: false }
      ]
    },
    {
      ...base,
      id: "pack",
      name: "Test sticks",
      category: "Cigarettes",
      price: 15,
      stockQty: 21,
      cigarettePack: { size: 10, packPrice: 130 }
    },
    { ...base, id: "inactive", name: "Retired drink", active: false }
  );
  state.stations.find((s) => s.name === "Snooker 01").active = false;
  state.inventoryItems.find((i) => i.id === "item0").stockQty = 2;
  state.combos.push({
    ...state.combos[0],
    id: "snacks",
    name: "Snack box",
    price: 300,
    fixedItems: [],
    choiceGroups: [{ id: "snack", label: "Snack", requiredQuantity: 2, optionIds: ["item1", "item2"] }]
  });
  state.combos.push({
    ...state.combos[0],
    id: "starter",
    name: "Pool hour",
    type: "game",
    stationIds: ["station1"],
    includedMinutes: 60,
    price: 280,
    fixedItems: [{ id: "food", sellableOptionId: "item1", quantity: 1 }],
    choiceGroups: [{ id: "side", label: "Choose side", requiredQuantity: 1, optionIds: ["item0", "item2"] }]
  });
}

const lines = (page) => page.locator(".pos-lines");
const row = (page, label) => lines(page).locator("p").filter({ hasText: label });
const back = (page) => button(page, "← Tables & sessions").click();
const stock = async (page, id) => (await data(page)).inventoryItems.find((i) => i.id === id).stockQty;

async function openTab(page, name, match = false) {
  await page
    .getByRole("button", { name: /New food tab/ })
    .first()
    .click();
  const form = dialog(page, "New food tab");
  await form.getByLabel("Customer Name").fill(name);
  if (match) await form.getByText(name, { exact: true }).click();
  await button(form, "Open food tab").click();
  await expect(page.locator(".pos-session-banner")).toContainText(name);
}

async function inventory(page) {
  await openTab(page, "Menu review");
  const search = page.getByLabel("Search POS menu");
  await expect(page.locator(".pos-products button").filter({ hasText: "Retired" })).toHaveCount(0);
  for (const code of ["500001", "500006"]) {
    await search.fill(code);
    await expect(page.locator(".pos-products button")).toHaveCount(1);
    await expect(item(page, "Six momos")).toBeEnabled();
  }
  await item(page, "Six momos").click();
  await button(page, "Increase Six momos").click();
  await expect(item(page, "Six momos")).toBeDisabled();
  await expect(lines(page)).toContainText("Six momos × 2");
  await button(page, "Decrease Six momos").click();
  await expect(item(page, "Six momos")).toBeEnabled();
  page.once("dialog", prompt => prompt.accept());
  await button(row(page, "Six momos"), "Decrease Six momos").click();
  await expect(row(page, "Six momos")).toHaveCount(0);
  await item(page, "Six momos").click();
  await search.fill("");
  await item(page, "Test sticks").click();
  await page.getByRole("button", { name: /Sell pack of 10/ }).click();
  await button(page, "Increase Test sticks").click();
  await item(page, "Test sticks").click();
  await page.getByRole("button", { name: /Sell single/ }).click();
  await expect(item(page, "Test sticks")).toBeDisabled();
  const tab = (await data(page)).customerTabs.find((t) => t.customerName === "Menu review");
  expect(tab.items).toHaveLength(3);
  expect(tab.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ saleVariantId: "plate", quantity: 1, stockUnitsPerSale: 6, unitPrice: 80 }),
      expect.objectContaining({ soldAsPackOf: 10, quantity: 2, unitPrice: 130 }),
      expect.objectContaining({ inventoryItemId: "pack", quantity: 1, unitPrice: 15 })
    ])
  );
  await button(page, "Close bill").click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(() => stock(page, "pack")).toBe(0);
  expect(await stock(page, "momos")).toBe(6);
  expect((await data(page)).payments.map((p) => p.amount)).toEqual([355]);
}

async function reusable(page) {
  await card(page, "Pool 03").click();
  await item(page, "Water flask").click();
  await expect(item(page, "Water flask")).toBeDisabled();
  await back(page);
  await openTab(page, "Second order");
  await expect(item(page, "Water flask")).toBeDisabled();
  await back(page);
  await card(page, "Pool 03").click();
  page.once("dialog", prompt => prompt.accept());
  await button(row(page, "Water flask"), "Decrease Water flask").click();
  await expect.poll(async () => (await sampleGame(page)).items).toHaveLength(0);
  await back(page);
  await card(page, "Second order").click();
  await item(page, "Water flask").click();
  await button(page, "Close bill").click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).payments.map((p) => p.amount)).toEqual([25]);
  expect(await stock(page, "flask")).toBe(1);
}

async function matched(page) {
  await openTab(page, "Matching guest");
  await item(page, "Fries").click();
  await back(page);
  await openTab(page, "Matching guest", true);
  await expect(lines(page)).toContainText("Fries × 1");
  await button(page, "Edit tab details").click();
  const form = dialog(page, "Edit tab details");
  await form.getByLabel("Customer Name").fill("Updated guest");
  await button(form, "Save tab details").click();
  await expect(page.locator(".pos-session-banner")).toContainText("Updated guest");
  const tabs = (await data(page)).customerTabs;
  expect(tabs).toHaveLength(2);
  expect(tabs.find((t) => t.customerName === "Updated guest").items).toHaveLength(1);
}

async function repeat(page) {
  await expect(card(page, "Snooker 01")).toHaveCount(0);
  await card(page, "Pool 02").click();
  const form = page.getByRole("dialog");
  await expect(form.getByRole("option", { name: "Snooker 01" })).toHaveCount(0);
  await form.getByRole("combobox", { name: "Combo" }).selectOption("starter");
  await form.getByRole("combobox", { name: "Choose side" }).selectOption("item0");
  await button(page, "Start Session").click();
  await expect(lines(page)).toContainText("Pool hour");
  await button(page, "Manage session").click();
  await button(form, "Repeat Combo").click();
  const current = async () => (await data(page)).sessions.find((s) => s.stationId === "station1");
  await expect.poll(async () => (await current()).comboApplications.length).toBe(2);
  const warning = page.waitForEvent("dialog");
  const repeatAgain = button(form, "Repeat Combo").click();
  const prompt = await warning;
  await prompt.dismiss();
  await repeatAgain;
  expect(prompt.message()).toMatch(/stock/i);
  await button(form, "Back to sessions").first().click();
  expect((await current()).comboApplications).toHaveLength(2);
  await expect(item(page, "Cola")).toBeDisabled();
  await item(page, "Burger & cola").click();
  await expect(button(dialog(page, "Add combo"), "Apply combo")).toBeDisabled();
  await expect(dialog(page, "Add combo")).toContainText("Insufficient stock");
}

async function foodCombos(page) {
  await card(page, "Pool 03").click();
  const original = await sampleGame(page);
  const form = dialog(page, "Add combo");
  for (const status of ["active", "paused"]) {
    if (status === "paused") await button(page, "Pause").click();
    await item(page, "Snack box").click();
    await form.getByRole("combobox", { name: "Snack 1" }).selectOption("item1");
    await expect(button(form, "Apply combo")).toBeDisabled();
    await form.getByRole("combobox", { name: "Snack 2" }).selectOption("item2");
    await button(form, "Apply combo").click();
    await expect(form).toHaveCount(0);
    expect(await sampleGame(page)).toMatchObject({
      startedAt: original.startedAt,
      pricingSnapshot: original.pricingSnapshot,
      status
    });
  }
  await expect(row(page, "Snack box")).toHaveCount(2);
  await expect(lines(page).getByRole("button", {name: /Increase|Decrease/})).toHaveCount(0);
  await button(page, "Review & issue bill →").click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(() => stock(page, "item1")).toBe(98);
  expect(await stock(page, "item2")).toBe(98);
  const issued = (await data(page)).bills.find((b) => b.status === "issued");
  expect(issued.lines.filter((l) => l.description === "Snack box").map((l) => l.total)).toEqual([300, 300]);
  expect(issued.lines.filter((l) => l.inventoryItemId).map((l) => l.total)).toEqual([0, 0, 0, 0]);
}

async function arcade(page) {
  await card(page, "Arcade").click();
  await page.getByLabel("Upfront Packs").fill("101");
  const shortage = page.waitForEvent("dialog");
  const start = button(page, "Start Session").click();
  const alert = await shortage;
  await alert.dismiss();
  await start;
  expect(alert.message()).toMatch(/not enough arcade/i);
  expect((await data(page)).sessions).toHaveLength(1);
  await page.getByLabel("Upfront Packs").fill("3");
  await button(page, "Start Session").click();
  await expect(lines(page)).toContainText("Arcade coin × 3");
  await expect(button(page, "Frames")).toHaveCount(0);
  await expect(button(page, "Pause")).toHaveCount(0);
  await button(page, "Review & issue bill →").click();
  await page.getByRole("combobox", { name: "Payment Mode" }).selectOption("upi");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).payments).toMatchObject([{ amount: 60, mode: "upi" }]);
  expect(await stock(page, "item3")).toBe(97);
}

async function carriedStock(page) {
  await card(page, "Pool 03").tap();
  await item(page, "Fries").tap();
  await button(page, "Game hop").tap();
  await button(page, "Confirm Game Hop").click();
  await page.getByLabel("Continue As").selectOption("consumables");
  await button(page, "Start Consumables Tab").click();
  await button(page, "Continue Anyway").click();
  await expect(item(page, "Fries")).toBeDisabled();
  await button(page, "Close bill").click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  expect(await stock(page, "item1")).toBe(0);
}

async function invalidLegacyStock(page) {
  await card(page, "Pool 03").click();
  await button(page, "Review & issue bill →").click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect(page.locator(".pos-checkout")).toContainText("Not enough stock for Fries");
  expect((await data(page)).bills).toHaveLength(2);
  await button(page, "Cancel").click();
  await button(row(page, "Fries"), "Decrease Fries").click();
  await button(page, "Review & issue bill →").click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => await stock(page, "item1")).toBe(0);
}

try {
  await scenario("legacy excess lines block checkout until corrected", invalidLegacyStock, "admin", 768, (state) => {
    state.inventoryItems.find((i) => i.name === "Fries").stockQty = 1;
    state.sessions[0].items = [1, 2].map((id) => ({
      id: "line-" + id,
      inventoryItemId: "item1",
      name: "Fries",
      quantity: 1,
      unitPrice: 140,
      addedAt: state.sessions[0].startedAt
    }));
  });
  await scenario("hop retains the last unit until issue", carriedStock, "admin", 768, (state) => {
    state.inventoryItems.find((i) => i.name === "Fries").stockQty = 1;
  });
  for (const [title, run] of [
    ["barcode, variant, quantity, pack and single stock settlement", inventory],
    ["reusable reservation, release and checkout", reusable],
    ["matching tab and saved customer edits", matched],
    ["disabled station, package choice, repeat and stock guards", repeat],
    ["arcade shortage, quantity, UPI and stock deduction", arcade],
    ["active and paused food choices, stock and parent pricing", foodCombos]
  ])
    await scenario(title, run, "admin", 768, seedInventory);
} finally {
  await browser.close();
}

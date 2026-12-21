import { expect } from "@playwright/test";
import { scenario, button, dialog, card, item, data, browser } from "./f17-harness.mjs";

function seed(state) {
  state.users.push({ ...state.users[0], id: "manager", name: "Local manager", username: "manager", role: "manager" });
  state.customerTabs[0].items.push({ id: "drink", inventoryItemId: "item0", name: "Cola", quantity: 1, unitPrice: 60 });
}

async function verifyOtherGame(page) {
  const before = await data(page);
  await card(page, "Pool 03").click();
  for (const name of ["Manage session", "Game hop", "Review & issue bill →", "Pause"])
    await expect(button(page, name)).toBeDisabled();
  await expect(item(page, "Fries")).toBeDisabled();
  await button(page, "Live Dashboard").click();
  const table = page.locator(".station-card").filter({ hasText: "Pool 03" });
  await expect(table).toContainText("View only");
  for (const name of ["Manage", "Consumables", "Pause", "Reject", "Close Bill"])
    await expect(button(table, name)).toBeDisabled();
  expect(await data(page)).toEqual(before);
}

async function verifyOtherTab(page) {
  const before = await data(page);
  await card(page, "Sara").tap();
  await expect(item(page, "Cola")).toBeDisabled();
  await expect(page.locator(".pos-lines button")).toHaveCount(0);
  await expect(button(page, "Close bill")).toBeDisabled();
  await button(page, "Live Dashboard").tap();
  const tab = page.locator(".station-card").filter({ hasText: "Sara" });
  for (const name of ["Manage", "Manage Items", "Reject", "Close Bill"]) await expect(button(tab, name)).toBeDisabled();
  await button(page, "Consumables Tab").tap();
  await expect(page.locator(".active-tab-banner")).toContainText("View only");
  await expect(button(page, "Proceed to Checkout")).toBeDisabled();
  await expect(page.locator(".catalog-card:enabled")).toHaveCount(0);
  await expect(page.locator(".line-items input").first()).toBeDisabled();
  await expect(button(page, "Remove")).toBeDisabled();
  await expect(button(page, "Reject Tab")).toHaveCount(0);
  expect(await data(page)).toEqual(before);
}

async function checkControls(page) {
  await button(page, "Available").tap();
  await expect(page.locator(".pos-card")).toHaveCount(3);
  await button(page, "My sessions").tap();
  await expect(page.locator(".pos-card")).toHaveCount(1);
  await button(page, "All").tap();
  await card(page, "Pool 03").tap();
  await page.getByLabel("Search POS menu").fill("fries");
  await expect(page.locator(".pos-products button")).toHaveCount(1);
  await page.getByLabel("Search POS menu").fill("");
  await button(page, "Food").tap();
  await expect(page.locator(".pos-products button")).toHaveCount(2);
  await button(page, "Frames").focus();
  await page.keyboard.press("Enter");
  const frameDialog = dialog(page, "Frame breaks");
  await page.keyboard.press("Shift+Tab");
  expect(await frameDialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Tab");
  await expect(button(frameDialog, "Close")).toBeFocused();
  await button(frameDialog, "Close").click();
  await expect(button(page, "Frames")).toBeFocused();
  for (let i = 0; i < 12; i++) await item(page, "Fries").tap();
  await expect(page.locator(".pos-lines")).toContainText("Fries × 12");
  await button(page, "Beverages").tap();
  for (let i = 0; i < 8; i++) await item(page, "Drink " + i).tap();
  expect(await page.locator(".pos-lines").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(page.locator(".pos-bill .pos-primary")).toBeInViewport({ ratio: 0.99 });
  await button(page, "Review & issue bill →").tap();
  expect((await button(page, "Issue Bill").boundingBox()).height).toBeGreaterThanOrEqual(48);
  await button(page, "Cancel").tap();
  expect((await data(page)).sessions[0].items).toHaveLength(20);
}

try {
  for (const user of ["receptionist", "manager"])
    await scenario(user + " cannot operate another game", verifyOtherGame, user, 768, seed);
  for (const user of ["admin", "manager"])
    await scenario(user + " cannot change another tab", verifyOtherTab, user, 640, seed);
  await scenario("incorrect creation record type fails closed", verifyOtherGame, "admin", 768, (state) => {
    state.auditLogs.find((log) => log.action === "session_started").entityType = "customer_tab";
  });
  await scenario("missing initiator fails closed", verifyOtherGame, "admin", 768, (state) => {
    state.auditLogs = [];
  });
  await scenario("conflicting initiators fail closed", verifyOtherGame, "admin", 768, (state) => {
    state.auditLogs.push({
      ...state.auditLogs.find((log) => log.action === "session_started"),
      id: "ambiguous",
      userId: "receptionist"
    });
  });
  await scenario(
    "manager edits own game without timing rights",
    async (page) => {
      await card(page, "Pool 02").click();
      await button(page, "Start Session").click();
      await button(page, "Manage session").click();
      await button(page, "Edit Customer Details").click();
      await expect(page.getByLabel("Session Start Time")).toHaveCount(0);
      await page.getByLabel("Customer Name").fill("Local correction");
      await button(page, "Save Session Details").click();
      await button(page, "Back to sessions").first().click();
      await expect(page.locator(".pos-session-banner")).toContainText("Local correction");
      await button(page, "Review & issue bill →").click();
      await expect(page.getByLabel("Session End Time")).toHaveCount(0);
    },
    "manager",
    768,
    seed
  );
  for (const height of process.env.F17_HEIGHT ? [Number(process.env.F17_HEIGHT)] : [640, 768])
    await scenario("filters, focus and long orders " + height, checkControls, "admin", height, state => {
      for (let i = 0; i < 8; i++) state.inventoryItems.push({...state.inventoryItems[0], id:"drink-"+i, name:"Drink "+i});
    });
} finally {
  await browser.close();
}

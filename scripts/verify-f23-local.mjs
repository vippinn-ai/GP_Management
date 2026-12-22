// Start node scripts/f17-local-review.mjs first. All data is in isolated browser storage.
import { expect } from "@playwright/test";
import { browser, button, card, data, scenario } from "./f17-harness.mjs";

const issue = page => button(page, "Issue Final Bill");
const solo = state => Object.assign(state.sessions[0], { playMode: "solo", ltpEligible: true });

async function open(page, dashboard = false) {
  if (dashboard) {
    await button(page, "Live Dashboard").click();
    await button(page.locator(".station-card").filter({ hasText: "Pool 03" }), "Close Bill").click();
  } else {
    await card(page, "Pool 03").click();
    await button(page, "Review & issue bill →").click();
  }
  await expect(page.locator("#checkout-method")).toHaveValue("");
  await page.evaluate(() => { window.print = () => { throw Error("Unexpected print"); }; });
}

async function blocked(page, id = "checkout-ltp") {
  const field = page.locator("#" + id);
  const before = await data(page);
  await expect(field).toHaveValue("");
  await expect(issue(page)).toBeDisabled();
  await button(page, "Print Customer Copy").tap();
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription("Select the LTP result before issuing the bill.");
  await expect(field).toHaveCSS("border-top-color", "rgb(171, 52, 52)");
  await expect(page.locator("#" + id + "-error")).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("LTP result required", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: /Saved bill/ })).toHaveCount(0);
  expect(await data(page)).toEqual(before);
}

try {
  for (const dashboard of [false, true]) {
    await scenario((dashboard ? "Dashboard" : "POS") + " zero subtotal prioritizes LTP", async page => {
      await open(page, dashboard);
      const before = await data(page);
      await blocked(page);
      await expect(page.locator("#checkout-method")).toHaveAttribute("aria-invalid", "true");
      await page.locator("#checkout-ltp").selectOption("lost");
      await expect(page.locator("#checkout-ltp-error")).toHaveCount(0);
      await expect(page.getByText("LTP result required")).toHaveCount(0);
      await expect(issue(page)).toBeDisabled();
      await expect(page.getByText(/No billable items/)).toBeVisible();
      expect(await data(page)).toEqual(before);
    }, "admin", 640, state => { solo(state).pricingSnapshot[0].hourlyRate = 0; });
  }

  await scenario("Pay Later without upfront collection, one bill on double tap", async page => {
    await open(page);
    await page.locator("#checkout-method").selectOption("deferred");
    await blocked(page);
    await expect(page.locator("#checkout-method")).toHaveValue("deferred");
    await expect(page.locator("#upfront-method")).toHaveCount(0);
    await page.locator("#checkout-ltp").selectOption("lost");
    await button(page, "Print Customer Copy").click();
    await button(page, "Shown on screen").click();
    await issue(page).dblclick();
    await expect.poll(async () => (await data(page)).bills.length).toBe(3);
    const state = await data(page);
    expect(state.payments).toHaveLength(0);
    expect(state.sessions[0]).toMatchObject({ status: "closed", ltpOutcome: "lost" });
  }, "admin", 640, solo);

  await scenario("current and linked results, saved win, deliberate UPI", async page => {
    await open(page, true);
    await expect(page.locator(".checkout-ltp select")).toHaveCount(2);
    await blocked(page);
    await page.locator("#checkout-method").selectOption("upi");
    await page.locator("#checkout-ltp").selectOption("lost");
    await blocked(page, "checkout-ltp-missing");
    await expect(page.locator("#checkout-method")).toHaveValue("upi");
    await expect(page.locator("#checkout-ltp")).toHaveValue("lost");
    await page.locator("#checkout-ltp-missing").selectOption("won");
    await expect(page.getByText("LTP result required")).toHaveCount(0);
    await button(page, "Print Customer Copy").click();
    await button(page, "Shown on screen").click();
    await issue(page).dblclick();
    await expect.poll(async () => (await data(page)).bills.length).toBe(3);
    const { sessions, payments } = await data(page);
    expect(payments).toHaveLength(1);
    expect(payments[0].mode).toBe("upi");
    expect(sessions.map(s => s.ltpOutcome)).toEqual(["lost", "won", "won"]);
    expect(sessions.map(s => s.ltpDiscountApplied)).toEqual([false, true, true]);
    expect(sessions.every(s => s.closedBillId === payments[0].billId)).toBe(true);
  }, "admin", 768, state => {
    const current = solo(state);
    for (const id of ["saved", "missing"]) {
      const end = Date.parse(current.startedAt) - (id === "saved" ? 3600000 : 0);
      state.sessions.push({ ...current, id, stationNameSnapshot: id, status: "closed", closeDisposition: "hopped",
        startedAt: new Date(end - 1800000).toISOString(), endedAt: new Date(end).toISOString(),
        ltpOutcome: id === "saved" ? "won" : undefined });
      state.auditLogs.push({ ...state.auditLogs.find(log => log.entityId === current.id), id: "audit-" + id, entityId: id });
    }
    current.continuedFromSessionIds = ["saved", "missing"];
  });

  await scenario("foreign linked game stays selected and read-only until explicitly removed", async page => {
    await open(page, true);
    const linked = page.getByRole("checkbox", { name: /Other cashier.*linked continuation/ });
    await expect(linked).toBeChecked();
    await expect(page.locator(".checkout-ltp select")).toHaveCount(0);
    await page.getByRole("dialog").locator("tbody tr").filter({ hasText: "Other cashier" }).locator(".discount-grid input").fill("15");
    const before = await data(page);
    await button(page, "Print Customer Copy").click();
    const warning = page.getByRole("alert").filter({ hasText: "Only the opening cashier" });
    await expect(warning).toBeFocused();
    await expect(warning).toBeInViewport();
    await expect(linked).toBeChecked();
    expect(await data(page)).toEqual(before);
    page.once("dialog", prompt => prompt.accept());
    await linked.uncheck();
    await expect(warning).toHaveCount(0);
    await page.locator("#checkout-method").selectOption("upi");
    await button(page, "Print Customer Copy").click();
    await button(page, "Shown on screen").click();
    await issue(page).click();
    await expect.poll(async () => (await data(page)).bills.length).toBe(3);
    expect((await data(page)).sessions.find(s => s.id === "foreign")).toEqual(before.sessions.find(s => s.id === "foreign"));
  }, "admin", 640, state => {
    const current = state.sessions[0];
    state.sessions.push({ ...current, id: "foreign", stationNameSnapshot: "Other cashier", status: "closed",
      closeDisposition: "hopped", ltpEligible: true, playMode: "solo", endedAt: current.startedAt,
      startedAt: new Date(Date.parse(current.startedAt) - 1800000).toISOString() });
    state.auditLogs.push({ ...state.auditLogs[0], id: "audit-foreign", entityId: "foreign", userId: "receptionist" });
    current.continuedFromSessionIds = ["foreign"];
  });

  await scenario("food tab resolves carried result without waiving food", async page => {
    await card(page, "Sara").click();
    await page.locator(".pos-products button").filter({ hasText: "Fries" }).click();
    await button(page, "Close bill").click();
    await page.locator("#checkout-method").selectOption("cash");
    const gameDiscount = page.getByRole("dialog").locator("tbody tr").filter({ hasText: "Pool 03" }).locator(".discount-grid input");
    await gameDiscount.fill("15");
    await blocked(page, "checkout-ltp-sample-game");
    const result = page.locator("#checkout-ltp-sample-game");
    await result.selectOption("won");
    await expect(gameDiscount).toHaveCount(0);
    await result.selectOption("lost");
    await expect(gameDiscount).toHaveValue("15");
    const before = await data(page);
    const promptText = page.waitForEvent("dialog").then(async prompt => {
      await prompt.dismiss();
      return prompt.message();
    });
    await button(page, "Print Customer Copy").click();
    await expect(issue(page)).toBeDisabled();
    await expect(page.getByTitle("Unpaid customer copy")).toHaveCount(0);
    expect(await promptText).toContain("Every applied line discount needs a reason");
    expect(await data(page)).toEqual(before);
    await result.selectOption("won");
    const alerts = [];
    page.on("dialog", async prompt => { alerts.push(prompt.message()); await prompt.dismiss(); });
    await button(page, "Print Customer Copy").click();
    await button(page, "Shown on screen").click();
    await issue(page).dblclick();
    await expect.poll(async () => (await data(page)).bills.length).toBe(3);
    const state = await data(page);
    expect(alerts).toEqual([]);
    expect(state.payments).toHaveLength(1);
    expect(state.payments[0]).toMatchObject({ amount: 140, mode: "cash" });
    expect(state.sessions[0]).toMatchObject({ ltpOutcome: "won", closedBillId: state.payments[0].billId });
    expect(state.inventoryItems.find(item => item.name === "Fries").stockQty).toBe(99);
  }, "admin", 640, state => {
    Object.assign(solo(state), { status: "closed", closeDisposition: "hopped", endedAt: new Date().toISOString(),
      customerName: "Sara", customerId: undefined });
    state.customerTabs[0].continuedFromSessionIds = ["sample-game"];
    state.auditLogs.find(log => log.entityId === "sample-tab").userId = "admin";
  });
} finally {
  await browser.close();
}

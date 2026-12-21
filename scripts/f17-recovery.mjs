import { expect } from "@playwright/test";
import { scenario, button, card, item, data, browser } from "./f17-harness.mjs";

async function secondTill(page) {
  const peer = await page.context().newPage();
  peer.setDefaultTimeout(5000);
  await peer.goto(page.url());
  await peer.getByLabel("Username").fill("admin");
  await peer.getByLabel("Password", { exact: true }).fill("local-pos");
  await button(peer, "Sign In").click();
  await expect(peer.locator(".pos-floor")).toBeVisible();
  return peer;
}

async function checkout(page) {
  await card(page, "Pool 03").tap();
  await button(page, "Review & issue bill →").tap();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
}

async function overlappingIssues(page) {
  const peer = await secondTill(page);
  await Promise.all([checkout(page), checkout(peer)]);
  await Promise.all([button(page, "Issue Bill").click(), button(peer, "Issue Bill").click()]);
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  await expect
    .poll(async () =>
      (await Promise.all([page, peer].map((p) => p.getByText(/Another local tab changed/).count()))).reduce(
        (a, b) => a + b
      )
    )
    .toBe(1);
  const state = await data(page);
  expect(state.payments).toHaveLength(1);
  expect(state.payments[0].billId).toBe(state.sessions[0].closedBillId);
  expect(state.bills[0].id).toBe(state.sessions[0].closedBillId);
}

async function overlappingSettlements(page) {
  const peer = await secondTill(page);
  for (const p of [page, peer]) {
    await button(p, "Bill Register").tap();
    await button(p.getByRole("row").filter({ hasText: "LOCAL-DUE-1" }), "Settle").click();
    await p.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
    await p.getByRole("button", { name: /Pay Full Amount/ }).tap();
  }
  await button(page, "Confirm Settlement").click();
  await expect.poll(async () => (await data(page)).payments.length).toBe(1);
  const first = await data(page);
  await button(peer, "Confirm Settlement").click();
  await expect(peer.getByText(/Another local tab changed/)).toHaveCount(1);
  expect(await data(peer)).toEqual(first);
}

async function lastItem(page) {
  const peer = await secondTill(page);
  for (const p of [page, peer]) await card(p, "Pool 03").tap();
  await item(page, "Fries").tap();
  await expect(item(page, "Fries")).toBeDisabled();
  const first = await data(page);
  await item(peer, "Fries").click();
  await expect(peer.getByText(/Another local tab changed/)).toHaveCount(1);
  expect(await data(peer)).toEqual(first);
  await expect(peer.locator(".pos-lines")).not.toContainText("Fries");
}

async function failedSave(page) {
  await checkout(page);
  const first = await data(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "game-parlour-management-system/v1") {
        Storage.prototype.setItem = original;
        throw new DOMException("Test storage full", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
  await button(page, "Issue Bill").click();
  await expect(page.locator(".pos-checkout")).toContainText("Local save failed");
  expect(await data(page)).toEqual(first);
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  expect((await data(page)).payments).toHaveLength(1);
}

async function receiptRecovery(page, uncertain) {
  const batches = [];
  await page.route("http://127.0.0.1:18765/**", async (route) => {
    const request = route.request();
    if (request.url().endsWith("/status"))
      return route.fulfill({ json: { ready: true, token: "local-test", printer: "Test printer" } });
    if (!request.url().endsWith("/receipts")) return route.abort();
    const { copies } = request.postDataJSON();
    batches.push(copies);
    if (batches.length === 1) {
      if (uncertain) return route.abort();
      return route.fulfill({ json: { accepted: false, acceptedCount: 1, state: "unsent" } });
    }
    return route.fulfill({ json: { accepted: true, acceptedCount: copies.length } });
  });
  await checkout(page);
  await button(page, "Issue Bill").click();
  const notice = page.getByRole("dialog", { name: /Saved bill/ });
  await expect(notice).toBeVisible();
  const { payments, bills } = await data(page);
  expect(bills).toHaveLength(3);
  expect(payments).toHaveLength(1);
  expect(batches[0].map((c) => c.copy).sort()).toEqual(["CUSTOMER", "VENUE"]);
  expect(batches[0].every((c) => c.billId === payments[0].billId)).toBe(true);
  const retry = button(notice, "Check printer and print this copy");
  if (uncertain) {
    await expect(notice).toContainText("Delivery is unconfirmed");
    await expect(retry).toHaveCount(0);
    expect(batches).toHaveLength(1);
  } else {
    await retry.click();
    await expect(notice).toHaveCount(0);
    await expect.poll(() => batches.length).toBe(2);
    expect(batches[1]).toEqual([batches[0][1]]);
  }
  expect((await data(page)).bills).toEqual(bills);
  expect((await data(page)).payments).toEqual(payments);
}

async function competeForStock(page) {
  const peer = await secondTill(page);
  await card(page, "Pool 03").tap();
  await card(peer, "Pool 03").tap();
  await Promise.all([item(page, "Fries").click(), item(peer, "Fries").click()]);
  await expect
    .poll(async () =>
      (await Promise.all([page, peer].map((p) => p.getByText(/Another local tab changed/).count()))).reduce(
        (a, b) => a + b
      )
    )
    .toBe(1);
  const state = await data(page);
  expect(state.sessions[0].items).toHaveLength(1);
  expect(state.stockMovements.filter((m) => m.itemId === "item1" && m.type === "session_reservation")).toHaveLength(1);
}

try {
  await scenario("simultaneous last-unit adds preserve one reservation", competeForStock, "admin", 768, (state) => {
    state.inventoryItems.find((i) => i.name === "Fries").stockQty = 1;
  });
  await scenario("lost printer acknowledgement prevents replay", (page) => receiptRecovery(page, true));
  await scenario("partial receipt dispatch retries only missing copy", (page) => receiptRecovery(page, false));
  await scenario("overlapping local checkouts preserve one bill and payment", overlappingIssues);
  await scenario("stale settlement preserves the first payment", overlappingSettlements);
  await scenario("stale last item cannot overwrite the reservation", lastItem, "admin", 640, (state) => {
    state.inventoryItems.find((i) => i.name === "Fries").stockQty = 1;
  });
  await scenario("storage failure keeps checkout and retry issues once", failedSave);
} finally {
  await browser.close();
}

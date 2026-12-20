// Each case runs in an isolated review context. No external endpoint or printer.
import { expect } from "@playwright/test";
import { scenario, button, item, data, browser } from "./f17-harness.mjs";

const registerRow = (page, number) => page.getByRole("row").filter({ hasText: number });
const lookup = async (page, id) => (await data(page)).bills.find((bill) => bill.id === id);
const stock = async (page) => (await data(page)).inventoryItems.find((i) => i.name === "Fries").stockQty;

async function foodOrder(page, withDues = false) {
  await page.getByRole("button", { name: /New food tab/ }).click();
  const form = page.getByRole("dialog", { name: "New food tab" });
  await form
    .locator("input")
    .first()
    .fill(withDues ? "Aman" : "Local Finance");
  if (withDues) await form.locator(".customer-suggestion").first().click();
  await button(form, "Open food tab").click();
  if (withDues) await button(page, "Continue Anyway").click();
  for (let i = 0; i < (withDues ? 5 : 1); i++) await item(page, "Fries").click();
  await button(page, "Close bill").click();
  const checkout = page.locator(".pos-checkout");
  const method = checkout.getByLabel("Payment Mode", { exact: true });
  await expect(method).toHaveValue("");
  await method.selectOption("cash");
  return checkout;
}

async function closePrinterNotice(page) {
  const notice = page.getByRole("dialog", { name: /Saved bill/ });
  await button(notice, "Close").click();
}

async function issue(page, doubleClick = false) {
  const submit = button(page, "Issue Bill");
  if (doubleClick) await submit.dblclick();
  else await submit.click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  await closePrinterNotice(page);
  return (await data(page)).bills.find((bill) => !bill.id.startsWith("prior"));
}

async function rejectInvalid(page, message) {
  const alert = page.waitForEvent("dialog");
  const action = button(page, "Issue Bill").click();
  const prompt = await alert;
  const text = prompt.message();
  await prompt.accept();
  await action;
  expect(text).toMatch(message);
  expect((await data(page)).bills).toHaveLength(2);
  expect((await data(page)).payments).toHaveLength(0);
}

async function dues(page, selected) {
  const checkout = await foodOrder(page, true);
  const panel = checkout.locator(".previous-dues-panel");
  await expect(panel).toContainText("0 of 2 selected");
  if (selected.length === 2) await button(panel, "Select all").click();
  else for (const index of selected) await panel.getByLabel(new RegExp("LOCAL-DUE-" + (index + 1))).check();
  if (selected.length) await panel.getByLabel("Previous Dues Payment").selectOption("cash");
  const due = selected.reduce((sum, index) => sum + [120, 80][index], 0);
  await expect(panel).toContainText(selected.length + " of 2 selected");
  await expect(panel).toContainText("₹" + due + ".00");
  await checkout.getByRole("combobox", { name: "Payment Mode", exact: true }).selectOption("upi");
  const bill = await issue(page, selected.length === 2);
  expect(bill).toMatchObject({ total: 700, amountPaid: 700, amountDue: 0, status: "issued" });
  const { bills, payments } = await data(page);
  expect(bills).toHaveLength(3);
  expect(payments.filter((p) => p.billId === bill.id)).toMatchObject([{ mode: "upi", amount: 700 }]);
  expect(payments.reduce((sum, p) => sum + p.amount, 0)).toBe(700 + due);
  for (const [index, amount] of [120, 80].entries()) {
    const prior = bills.find((b) => b.id === "prior" + index);
    const applied = selected.includes(index);
    expect(prior.amountDue).toBe(applied ? 0 : amount);
    expect(prior.amountPaid).toBe(applied ? amount : 0);
    expect(payments.filter((p) => p.billId === prior.id)).toMatchObject(
      applied ? [{ amount, relatedCheckoutBillId: bill.id }] : []
    );
  }
  expect(await stock(page)).toBe(95);
  await page.reload();
  await expect.poll(async () => (await data(page)).payments).toEqual(payments);
}

async function discounts(page, round) {
  const checkout = await foodOrder(page);
  const line = checkout.locator("tr").filter({ hasText: "Fries" });
  await line.locator(".discount-grid input").fill("10");
  await rejectInvalid(page, /line discount needs a reason/);
  await line.getByPlaceholder("required if used").fill("Sample line");
  const section = checkout.locator("fieldset").filter({ hasText: "Discount Value" }).first();
  await section.getByLabel(/Discount Value/).fill("5");
  await rejectInvalid(page, /section discount/);
  await section.getByLabel(/Discount Reason/).fill("Sample section");
  const value = checkout.getByLabel("Bill Discount Value");
  await value.fill("4.75");
  await rejectInvalid(page, /Bill discount reason/);
  await checkout.getByLabel("Bill Discount Reason").fill("Sample whole bill");
  await checkout.getByLabel("Round off final bill").setChecked(round);
  await checkout.getByText("Preview customer copy", { exact: true }).click();
  await expect(checkout.frameLocator("iframe").locator("body")).toContainText("Fries");
  const bill = await issue(page);
  expect(bill).toMatchObject({
    subtotal: 140,
    total: round ? 120 : 120.25,
    roundOffEnabled: round,
    roundOffAmount: round ? -0.25 : 0
  });
  expect(bill.sectionPricing).toMatchObject({
    version: 2,
    taxMode: "off",
    sections: [{ label: "Food", taxRate: 0, taxAmount: 0, lineDiscount: 10, sectionDiscount: 5, wholeBillShare: 4.75 }]
  });
  await button(page, "Bill Register").click();
  await expect(page.frameLocator(".bill-register-preview-scroll iframe").locator("body")).toContainText("Fries");
  expect((await data(page)).bills).toHaveLength(3);
}

async function deferred(page) {
  const checkout = await foodOrder(page);
  await checkout.getByRole("combobox", { name: "Payment Mode", exact: true }).selectOption("split");
  await checkout.getByLabel("Cash Amount").fill("150");
  await button(page, "Issue Bill").click();
  await expect(checkout.getByRole("alert").first()).toContainText(/split|amounts|match|positive/i);
  await checkout.getByRole("combobox", { name: "Payment Mode", exact: true }).selectOption("deferred");
  const bill = await issue(page);
  expect(bill).toMatchObject({ status: "pending", amountPaid: 0, amountDue: 140 });
  expect((await data(page)).payments).toHaveLength(0);
  await button(page, "Bill Register").click();
  const row = registerRow(page, bill.billNumber);
  await button(row, "Settle").click();
  const modal = page.getByRole("dialog");
  const confirm = button(modal, "Confirm Settlement");
  await confirm.click();
  await expect(modal.getByRole("alert")).toContainText("Choose a payment method");
  await modal.getByLabel("Payment Mode").selectOption("cash");
  await modal.getByLabel("Cash Amount").fill("141");
  await confirm.click();
  await expect(modal.getByRole("alert")).toContainText(/exceeds/);
  await modal.getByLabel("Cash Amount").fill("40");
  await confirm.click();
  await expect.poll(() => lookup(page, bill.id)).toMatchObject({ status: "pending", amountPaid: 40, amountDue: 100 });
  await button(row, "Settle").click();
  await modal.getByLabel("Payment Mode").selectOption("upi");
  await modal.getByRole("button", { name: /Pay Full Amount/ }).click();
  await confirm.click();
  await expect.poll(() => lookup(page, bill.id)).toMatchObject({ status: "issued", amountPaid: 140, amountDue: 0 });
  expect((await data(page)).payments.map((p) => [p.billId, p.mode, p.amount]).sort()).toEqual([
    [bill.id, "cash", 40],
    [bill.id, "upi", 100]
  ]);
  expect((await data(page)).bills).toHaveLength(3);
}

async function group(page) {
  await button(page, "Bill Register").click();
  await page.getByRole("button", { name: /Receivables/ }).click();
  const row = registerRow(page, "Aman");
  await button(row, "View").click();
  await page.getByLabel("Select all pending bills").check();
  await button(row, "Settle").click();
  const modal = page.getByRole("dialog");
  await modal.getByLabel("Payment Mode").selectOption("split");
  await modal.getByLabel("Cash Amount").fill("60");
  await modal.getByLabel("UPI Amount").fill("140");
  await button(modal, "Confirm Settlement").click();
  await expect.poll(async () => (await data(page)).bills.map((b) => b.amountDue)).toEqual([0, 0]);
  const { payments } = await data(page);
  expect(new Set(payments.map((p) => p.settlementGroupId)).size).toBe(1);
  for (const [mode, amount] of [
    ["upi", 140],
    ["cash", 60]
  ]) {
    expect(payments.filter((p) => p.mode === mode).reduce((sum, p) => sum + p.amount, 0)).toBe(amount);
  }
}

async function adjust(page, action) {
  await foodOrder(page);
  const bill = await issue(page);
  await button(page, "Bill Register").click();
  expect(await stock(page)).toBe(99);
  await button(registerRow(page, bill.billNumber), action === "replace" ? "Replace" : "Void").click();
  const modal = page.getByRole("dialog");
  if (action === "replace") {
    await modal.getByLabel("Payment Mode").selectOption("cash");
    await modal.getByLabel("Replacement Reason").fill("Local price correction");
    await modal.getByLabel("Bill Discount Value").fill("10");
    await modal.getByLabel("Bill Discount Reason").fill("Reprice");
    await button(modal, "Issue Replacement Bill").click();
    await expect.poll(() => lookup(page, bill.id)).toMatchObject({ status: "replaced" });
    const replacement = await lookup(page, (await lookup(page, bill.id)).replacedByBillId);
    expect(replacement).toMatchObject({ total: 130, replacementOfBillId: bill.id, status: "issued" });
    expect(await stock(page)).toBe(99);
    return;
  }
  await modal.getByLabel("Void or refund action").selectOption(action);
  const submit = button(modal, action === "void" ? "Confirm Void" : "Confirm Refund");
  await expect(submit).toBeDisabled();
  await modal.getByLabel("Reason").fill("Local reversal");
  await submit.click();
  await expect
    .poll(() => lookup(page, bill.id))
    .toMatchObject({ status: action === "void" ? "voided" : "refunded", voidReason: "Local reversal" });
  expect(await stock(page)).toBe(100);
}

async function writeOff(page) {
  await button(page, "Bill Register").click();
  await button(registerRow(page, "LOCAL-DUE-1"), "Write Off").click();
  const modal = page.getByRole("dialog");
  await expect(button(modal, "Write Off")).toBeDisabled();
  await modal.getByLabel("Reason").fill("Local write off");
  await button(modal, "Write Off").click();
  await expect.poll(() => lookup(page, "prior0")).toMatchObject({ status: "voided", voidReason: "Local write off" });
  expect(await lookup(page, "prior1")).toMatchObject({ status: "pending", amountDue: 80 });
  expect((await data(page)).payments).toHaveLength(0);
}

async function groupWriteOff(page) {
  await button(page, "Bill Register").click();
  await page.getByRole("button", { name: /Receivables/ }).click();
  const row = registerRow(page, "Aman");
  await button(row, "View").click();
  await page.getByLabel("Select all pending bills").check();
  await button(row, "Write Off").click();
  const modal = page.getByRole("dialog");
  const submit = button(modal, "Write Off Selected");
  await expect(modal).toContainText("₹200.00");
  await expect(submit).toBeDisabled();
  await modal.getByLabel("Reason").fill("Local group write off");
  await submit.click();
  await expect.poll(async () => (await data(page)).bills.map((b) => b.status)).toEqual(["voided", "voided"]);
  const state = await data(page);
  expect(state.payments).toHaveLength(0);
  expect(state.bills.every((b) => b.voidReason === "Local group write off" && b.voidedByUserId === "admin")).toBe(true);
  expect(state.auditLogs.filter((log) => log.action === "bill_voided_bad_debt")).toHaveLength(2);
}

async function taxReceipts(page) {
  await button(page, "Taxation").click();
  await expect(page.getByText("Tax collection is off. All sales use 0%.")).toBeVisible();
  const food = page
    .locator(".tax-category-list .section-block")
    .filter({ has: page.getByText("Food", { exact: true }) });
  for (const [index, name] of ["SGST", "CGST"].entries()) {
    await button(food, "Add component").click();
    await food.getByLabel("Component name").nth(index).fill(name);
    await food.getByLabel("Draft percentage").nth(index).fill("2.5");
  }
  await food.getByText("Preview draft tax on ₹100").click();
  for (const name of ["SGST", "CGST"]) {
    const row = food.getByRole("row").filter({ hasText: name });
    await expect(row.getByRole("cell")).toHaveText([name, "2.5%", "2.50"]);
  }
  await page.getByLabel("Tax category for Fries").selectOption("food");
  await button(page, "Save tax settings").click();
  await expect(page.getByText("Tax settings saved.")).toBeVisible();
  await button(page, "POS").click();
  const checkout = await foodOrder(page);
  await checkout.getByText("Preview customer copy", { exact: true }).click();
  const draft = checkout.frameLocator("iframe");
  await expect(draft.locator("article")).toHaveCount(1);
  await expect(draft.locator(".receipt-tax tbody td")).toHaveText(["SGST", "--", "--", "CGST", "--", "--"]);
  const bill = await issue(page);
  expect(bill).toMatchObject({
    total: 140,
    amountPaid: 140,
    sectionPricing: {
      catalogRevision: 1,
      taxLayout: "components",
      taxMode: "off",
      sections: [{ section: "food", taxRate: 0, taxAmount: 0 }]
    }
  });
  await button(page, "Taxation").click();
  await expect(page.getByText("Draft rate 5%")).toBeVisible();
  await page.getByLabel("Tax category for Fries").selectOption("other");
  await button(page, "Save tax settings").click();
  await expect(page.getByText("Tax settings saved.")).toBeVisible();
  await button(page, "Bill Register").click();
  const receipt = page.frameLocator(".bill-register-preview-scroll iframe");
  for (const copy of ["CUSTOMER", "VENUE"]) {
    const sheet = receipt.locator('article[data-copy="' + copy + '"]');
    await expect(sheet).toContainText(bill.billNumber);
    await expect(sheet.locator(".receipt-section h2")).toHaveText("Food");
    await expect(sheet.locator(".receipt-tax tbody td")).toHaveText(["SGST", "--", "--", "CGST", "--", "--"]);
  }
  expect(await lookup(page, bill.id)).toEqual(bill);
}

try {
  await scenario("Grouped write off and audit", groupWriteOff);
  await scenario("Saved draft GST rates leave checkout tax off and both copies frozen", taxReceipts);
  for (const selected of [[0, 1], [], [0], [1]])
    await scenario("₹700 with prior selection " + JSON.stringify(selected), (page) => dues(page, selected));
  await scenario("Prior split tender and overpayment guard", async (page) => {
    const checkout = await foodOrder(page, true);
    const panel = checkout.locator(".previous-dues-panel");
    await panel.getByLabel(/LOCAL-DUE-1/).check();
    await panel.getByLabel("Previous Dues Payment").selectOption("split");
    await panel.getByLabel("Amount to Collect").fill("150");
    await panel.getByLabel("Cash Amount").fill("120");
    await panel.getByLabel("UPI Amount").fill("30");
    await button(page, "Issue Bill").click();
    await expect(panel.getByRole("alert")).toContainText(/exceeds selected amount due/);
    await panel.getByLabel("Amount to Collect").fill("50");
    await panel.getByLabel("Cash Amount").fill("20");
    const bill = await issue(page);
    expect(bill).toMatchObject({ total: 700, amountPaid: 700, amountDue: 0 });
    expect(await lookup(page, "prior0")).toMatchObject({ status: "pending", amountPaid: 50, amountDue: 70 });
    expect(await lookup(page, "prior1")).toMatchObject({ status: "pending", amountPaid: 0, amountDue: 80 });
    const related = (await data(page)).payments.filter((p) => p.relatedCheckoutBillId === bill.id);
    expect(related.map((p) => [p.mode, p.amount]).sort()).toEqual([
      ["cash", 20],
      ["upi", 30]
    ]);
  });
  await scenario(
    "Cashier may settle but cannot adjust bills",
    async (page) => {
      await foodOrder(page);
      const bill = await issue(page);
      await button(page, "Bill Register").click();
      await expect(registerRow(page, bill.billNumber)).toHaveCount(1);
      await expect(button(registerRow(page, "LOCAL-DUE-1"), "Settle")).toBeEnabled();
      await expect(
        page.getByRole("button", { name: /Void|Replace|Write Off/ }).filter({ hasNotText: "Voided" })
      ).toHaveCount(0);
    },
    "receptionist"
  );
  for (const round of [true, false])
    await scenario("Discounts, receipt and rounding " + round, (page) => discounts(page, round));
  await scenario("Deferred with no upfront, partial then complete", deferred);
  await scenario("Grouped split settlement", group);
  for (const action of ["replace", "void", "refund"]) await scenario(action, (page) => adjust(page, action));
  await scenario("Write off one unpaid bill", writeOff);
  await scenario(
    "Zero subtotal blocks issue",
    async (page) => {
      const checkout = await foodOrder(page);
      await expect(button(checkout, "Issue Bill")).toBeDisabled();
      expect((await data(page)).bills).toHaveLength(2);
    },
    "admin",
    768,
    (state) => {
      state.inventoryItems.find((i) => i.name === "Fries").price = 0;
    }
  );
} finally {
  await browser.close();
}

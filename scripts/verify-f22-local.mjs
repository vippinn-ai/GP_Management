// Start scripts/f17-local-review.mjs first. Isolated, loopback-only fixtures.
import { expect } from "@playwright/test";
import { browser, button, card, data, scenario } from "./f17-harness.mjs";

async function safeExit(page) {
  await card(page, "Pool 03").tap();
  await expect(button(page, "Close bill")).toHaveCount(0);
  const checkout = button(page.locator(".pos-bill"), "Review & issue bill →");
  await expect(checkout).toBeEnabled();
  const opener = button(page, "Manage session");
  const manage = page.locator(".pos-manage");
  const header = button(manage.locator(".modal-header"), "Back to sessions");
  const footer = button(manage.locator(".pos-dialog-actions"), "Back to sessions");
  const before = await data(page);
  await page.evaluate(() => { window.print = () => { throw Error("Unexpected print"); }; });
  for (const exit of [footer, header]) {
    await opener.click();
    await expect(button(manage, "Back to sessions")).toHaveCount(2);
    await expect(manage.getByRole("button", { name: /close bill|checkout|issue bill/i })).toHaveCount(0);
    await button(manage, "Edit customer & timing").click();
    const name = manage.getByLabel("Customer Name");
    await expect(name).not.toHaveValue("Unsaved edit");
    await name.fill("Unsaved edit");
    await expect(exit).toBeInViewport();
    await exit.tap();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(checkout).toBeEnabled();
    expect(await data(page)).toEqual(before);
  }
  for (const [key, exit] of [["Tab", header], ["Shift+Tab", footer]]) {
    await opener.press("Enter");
    await expect(manage).toBeFocused();
    await page.keyboard.press(key);
    await expect(exit).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(opener).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await data(page)).toEqual(before);
  }
  await checkout.tap();
  await expect(page.locator(".pos-checkout")).toBeVisible();
  await expect(page.locator("#checkout-method")).toHaveValue("");
}

try {
  for (const height of [640, 768]) {
    await scenario("safe Manage exits and summary checkout at " + height, safeExit, "admin", height);
  }
  await scenario("Dashboard Manage retains checkout", async page => {
    await button(page, "Live Dashboard").click();
    await button(page.locator(".station-card").filter({ hasText: "Pool 03" }), "Manage").click();
    await button(page.getByRole("dialog"), "Proceed to Checkout").click();
    await expect(button(page, "Issue Final Bill")).toBeVisible();
  });
} finally {
  await browser.close();
}

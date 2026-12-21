import { expect } from "@playwright/test";
import { scenario, button, dialog, card, item, data, sampleGame, browser } from "./f17-harness.mjs";

async function verifyOrderControls(page) {
  const controls = ["Frames", "Pause", "Game hop", "Review & issue bill →", "Manage session", "Reject session"];
  for (const name of controls) {
    const action = button(page, name);
    await expect(action).toBeEnabled();
    await expect(action).toBeInViewport({ ratio: 0.99 });
    expect((await action.boundingBox()).height, name).toBeGreaterThanOrEqual(44);
  }
  await expect(page.locator(".pos-bill .pos-primary")).toBeInViewport({ ratio: 0.99 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
}

async function frameAndCheckout(page) {
  await card(page, "Pool 03").tap();
  await verifyOrderControls(page);
  await button(page, "Frames").click();
  const frames = dialog(page, "Frame breaks");
  const editor = dialog(page, "Frame break");
  await frames.getByLabel("Two or more players are playing").check();
  await button(frames, "Frame break").click();
  await button(editor, "Keep pending").click();
  for (const action of ["Resume", "Game hop", "Review & issue bill →", "Reject session"]) {
    await button(frames, "Close").click();
    await button(page, action).click();
    await expect(button(frames, "Finish pending frame")).toBeVisible();
    await expect(button(frames, "Discard frame break")).toBeEnabled();
  }
  page.once("dialog", (prompt) => prompt.accept());
  await button(frames, "Discard frame break").click();
  await expect(button(frames, "Finish pending frame")).toHaveCount(0);
  await expect.poll(async () => (await data(page)).sessionPauseLogs).toEqual([]);
  await frames.getByLabel("Two or more players are playing").check();
  await button(frames, "Frame break").click();
  await editor.getByLabel("Losing player").fill("Nia");
  await editor.getByLabel("Frame duration").fill("18");
  await button(editor, "Save frame").click();
  await button(frames, "Edit frame").click();
  await editor.getByLabel("Frame duration").fill("16");
  await button(editor, "Save frame").click();
  await expect(frames).toContainText("16 min");
  await button(frames, "Close").click();
  await button(page, "Resume").click();
  await expect(button(page, "Pause")).toBeEnabled();
  await expect
    .poll(async () => (await sampleGame(page)).frameState.frames)
    .toMatchObject([{ loser: "Nia", durationMinutes: 16 }]);
  await item(page, "Cola").click();
  await expect(page.locator(".pos-lines")).toContainText("Cola × 1");
  await button(page, "Game hop").click();
  await expect(page.getByRole("dialog")).toContainText("LOCAL-DUE-1");
  await button(page.getByRole("dialog"), "Cancel").click();
  await button(page, "Manage session").click();
  await expect(page.getByRole("heading", { name: "Frames", exact: true })).toBeVisible();
  await button(page.getByRole("dialog"), "Back to sessions").first().click();
  await page.getByRole("button", { name: "Review & issue bill" }).click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  const { bills, payments } = await data(page);
  const closed = await sampleGame(page);
  const issued = bills.find((b) => b.id === closed.closedBillId);
  expect(issued.amountDue).toBe(0);
  expect(issued.amountPaid).toBe(issued.total);
  expect(payments.filter((p) => p.billId === issued.id).map((p) => p.amount)).toEqual([issued.total]);
  expect(bills.filter((b) => b.status === "pending")).toHaveLength(2);
}

async function hop(page) {
  await card(page, "Pool 03").click();
  await verifyOrderControls(page);
  await button(page, "Game hop").click();
  const modes = page.getByRole("group", { name: "Session checkout" });
  await button(modes, "Close bill").click();
  await expect(button(page, "Issue Bill")).toBeEnabled();
  await button(modes, "Game hop").click();
  await button(page, "Confirm Game Hop").click();
  await page.getByRole("combobox", { name: "Station" }).selectOption({ label: "Pool 02" });
  await button(page, "Start Session").click();
  await button(page, "Continue Anyway").click();
  await expect(page.locator(".pos-lines")).toContainText("Pool 03");
  const { sessions, bills } = await data(page);
  expect(bills).toHaveLength(2);
  expect(sessions.find((s) => s.stationNameSnapshot === "Pool 02")).toMatchObject({
    continuedFromSessionIds: ["sample-game"],
    customerName: "Aman",
    status: "active"
  });
  await page.getByRole("button", { name: "Review & issue bill" }).click();
  await expect(page.getByRole("dialog")).toContainText("linked continuation");
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page.locator(".previous-dues-panel"), "Select all").click();
  await page.getByLabel("Previous Dues Payment").selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.filter((b) => b.amountDue > 0)).toHaveLength(0);
  expect((await data(page)).bills).toHaveLength(3);
}

async function startAndReject(page) {
  await card(page, "Pool 02").click();
  await page.getByRole("dialog").getByLabel("Customer Name").fill("Local walk-in");
  await button(page, "Start Session").click();
  await button(page, "Pause").click();
  await button(page, "Resume").click();
  await button(page, "Manage session").click();
  page.once("dialog", (prompt) => prompt.accept("Accidental start"));
  await button(page.getByRole("dialog"), "Reject Session").click();
  await expect(card(page, "Pool 02")).toContainText("Available");
  const { sessions, bills } = await data(page);
  expect(sessions.find((s) => s.stationNameSnapshot === "Pool 02")).toMatchObject({
    status: "closed",
    closeDisposition: "rejected",
    closeReason: "Accidental start"
  });
  expect(bills).toHaveLength(2);
}

async function food(page) {
  await page.getByRole("button", { name: "New food tab" }).first().click();
  const form = dialog(page, "New food tab");
  await form.locator("input").first().fill("Local food guest");
  await button(form, "Open food tab").click();
  await item(page, "Fries").click();
  await button(page, "Increase Fries").click();
  await expect(page.locator(".pos-lines")).toContainText("Fries × 2");
  await button(page, "Edit tab details").click();
  await button(dialog(page, "Edit tab details"), "Close").click();
  await button(page, "Combos").click();
  await item(page, "Burger & cola").tap();
  await button(page, "Apply combo").click();
  await expect(page.locator(".pos-lines")).toContainText("Burger & cola");
  page.once("dialog", (prompt) => prompt.accept("Mistaken tab"));
  await button(page, "Reject tab").click();
  await card(page, "Sara").click();
  await expect(item(page, "Fries")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Review & issue bill" })).toBeDisabled();
  const { customerTabs, bills } = await data(page);
  expect(customerTabs.find((t) => t.customerName === "Local food guest")).toMatchObject({
    closeDisposition: "rejected"
  });
  expect(bills).toHaveLength(2);
}

try {
  await scenario("discard, save, correct, resume and pay excluding dues", frameAndCheckout, "admin", 640);
  await scenario("hop, continue and collect previous dues", hop);
  await scenario("start, pause, resume and reject", startAndReject);
  await scenario("food, combo, reject and view other cashier's tab", food);
  await scenario("arcade start and UPI issue", async (page) => {
    await card(page, "Arcade").click();
    await page.getByLabel("Upfront Packs").fill("3");
    await button(page, "Start Session").click();
    await expect(page.locator(".pos-lines")).toContainText("Arcade coin × 3");
    await expect(button(page, "Frames")).toHaveCount(0);
    await expect(button(page, "Pause")).toHaveCount(0);
    await button(page, "Review & issue bill →").click();
    await page.getByRole("combobox", { name: "Payment Mode" }).selectOption("upi");
    await button(page, "Issue Bill").click();
    await expect.poll(async () => (await data(page)).payments).toMatchObject([{ amount: 60, mode: "upi" }]);
  });
  await scenario("hop to food tab", async (page) => {
    await card(page, "Pool 03").click();
    await button(page, "Game hop").click();
    await button(page, "Confirm Game Hop").click();
    await page.getByRole("combobox", { name: "Continue As" }).selectOption("consumables");
    await button(page, "Start Consumables Tab").click();
    await button(page, "Continue Anyway").click();
    await expect(page.locator(".pos-lines")).toContainText("Pool 03");
    await item(page, "Fries").click();
    await expect(page.locator(".pos-lines")).toContainText("Fries × 1");
    expect((await data(page)).bills).toHaveLength(2);
  });
  await scenario(
    "admin timing and saved frame removal",
    async (page) => {
      await card(page, "Pool 03").tap();
      await button(page, "Manage session").tap();
      const manage = page.locator(".pos-manage");
      await button(manage, "Edit customer & timing").tap();
      const start = manage.getByLabel("Session Start Time");
      await expect(start).toBeInViewport();
      const timestamp = new Date(await start.inputValue());
      timestamp.setMinutes(timestamp.getMinutes() - 5);
      const localTime = new Date(timestamp.getTime() - timestamp.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      await start.fill(localTime);
      await button(manage, "Save Session Details").click();
      await expect.poll(async () => Date.parse((await sampleGame(page)).startedAt)).toBe(timestamp.getTime());
      await button(manage, "Back to sessions").first().tap();
      await button(page, "Frames").tap();
      const frames = dialog(page, "Frame breaks");
      await frames.getByLabel("Two or more players are playing").check();
      await button(frames, "Frame break").tap();
      const editor = dialog(page, "Frame break");
      await editor.getByLabel("Losing player").fill("Local player");
      await button(editor, "Save frame").tap();
      page.once("dialog", (d) => d.accept());
      await button(frames, "Remove frame").tap();
      await expect(button(frames, "Remove frame")).toHaveCount(0);
      expect((await sampleGame(page)).frameState.frames).toMatchObject([{ removed: true }]);
    },
    "admin",
    640
  );
  await scenario("solo win waives play and carries food", async (page) => {
    await card(page, "Pool 02").tap();
    await page.getByLabel("Customer Name").fill("Solo guest");
    await page.getByRole("combobox", { name: "Play Mode" }).selectOption("solo");
    await button(page, "Start Session").tap();
    await item(page, "Fries").tap();
    await button(page, "Game hop").tap();
    await page.getByRole("combobox", { name: "LTP Result" }).selectOption("won");
    await expect(page.locator(".pos-checkout")).toContainText("Current station estimate · ₹140.00");
    await button(page, "Save Result & Hop").tap();
    await expect(page.getByRole("dialog")).toContainText("Carried estimate · ₹140.00");
    await page.getByRole("combobox", { name: "Continue As" }).selectOption("consumables");
    await button(page, "Start Consumables Tab").tap();
    await expect(page.locator(".pos-lines")).toContainText("Game charge waived");
    await expect(page.locator(".pos-bill h3").last()).toContainText("₹140.00");
  });
  await scenario("previous dues detour and cashier switch", async (page) => {
    await page.getByRole("button", { name: /New food tab/ }).tap();
    const form = dialog(page, "New food tab");
    await form.locator("input").first().fill("Aman");
    await form.locator(".customer-suggestion").first().click();
    await button(form, "Open food tab").click();
    await button(page, "View Bills").click();
    await button(page, "POS").click();
    await expect(form).toHaveCount(0);
    await page.locator(".sidebar-user-card").focus();
    await button(page, "Log Out").click();
    await expect(page.getByLabel("Username")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await page.getByLabel("Username").fill("receptionist");
    await page.getByLabel("Password", { exact: true }).fill("local-pos");
    await button(page, "Sign In").click();
    await page.getByRole("button", { name: /New food tab/ }).tap();
    await expect(form.locator("input").first()).toHaveValue("");
  });
  for (const mode of ["split", "deferred"]) {
    await scenario(
      "food tab " + mode,
      async (page) => {
        await card(page, "Sara").tap();
        await item(page, "Fries").tap();
        await button(page, "Close bill").tap();
        await expect(button(page.getByRole("dialog"), "Game hop")).toHaveCount(0);
        await page.getByRole("combobox", { name: "Payment Mode", exact: true }).selectOption(mode);
        await page
          .getByLabel(mode === "split" ? "Cash Amount" : "Collect Upfront (optional)", { exact: true })
          .fill("40");
        if (mode === "deferred") await page.getByLabel("Upfront Mode").selectOption("cash");
        await button(page, "Issue Bill").tap();
        await expect.poll(async () => (await data(page)).bills.length).toBe(3);
        const { bills, payments } = await data(page);
        const issued = bills.find((b) => b.customerName === "Sara");
        expect(issued.amountDue).toBe(mode === "split" ? 0 : 100);
        expect(
          payments
            .filter((p) => p.billId === issued.id)
            .map((p) => p.amount)
            .sort((a, b) => a - b)
        ).toEqual(mode === "split" ? [40, 100] : [40]);
      },
      "receptionist"
    );
  }
  await scenario("shared dashboard and POS session", async (page) => {
    await card(page, "Pool 03").tap();
    await item(page, "Fries").tap();
    await button(page, "Pause").tap();
    await button(page, "Live Dashboard").tap();
    const table = page.locator(".station-card").filter({ hasText: "Pool 03" });
    await expect(table).toContainText("Paused");
    await button(table, "Resume").click();
    await button(page, "POS").tap();
    if (await page.locator(".pos-floor").count()) await card(page, "Pool 03").tap();
    await expect(button(page, "Pause")).toBeEnabled();
    await expect(page.locator(".pos-lines")).toContainText("Fries × 1");
    await button(page, "Manage session").tap();
    const manage = page.locator(".pos-manage");
    await expect(manage).toContainText("Pause History");
    await button(manage, "Game hop").tap();
    await expect(button(page.locator(".pos-checkout-mode"), "Close bill")).toBeEnabled();
    await button(page.locator(".pos-checkout"), "Cancel").tap();
    expect((await data(page)).bills).toHaveLength(2);
  });
  await scenario("register settlement", async (page) => {
    await button(page, "Bill Register").click();
    const row = page.getByRole("row").filter({ hasText: "LOCAL-DUE-1" });
    await button(row, "Settle").click();
    await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
    await page.getByRole("button", { name: /Pay Full Amount/ }).click();
    await button(page, "Confirm Settlement").click();
    await expect.poll(async () => (await data(page)).bills.find((b) => b.id === "prior0").amountDue).toBe(0);
    expect((await data(page)).bills.find((b) => b.id === "prior1").amountDue).toBe(80);
  });
  await scenario(
    "cashier edits own tab",
    async (page) => {
      await card(page, "Sara").click();
      await item(page, "Fries").click();
      await expect(page.locator(".pos-lines")).toContainText("Fries × 1");
    },
    "receptionist"
  );
} finally {
  await browser.close();
}

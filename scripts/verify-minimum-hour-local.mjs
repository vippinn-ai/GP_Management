// Run from the project root with node scripts/verify-minimum-hour-local.mjs. Chrome, loopback only.
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { fixture } from "./f17-fixture.mjs";

fixture.bills.forEach((bill, i) => (bill.billNumber = "BILL-20261201-" + (i + 1)));
fixture.auditLogs.find((log) => log.entityId === "sample-tab").userId = "admin";
const origin = "http://127.0.0.1:5288";
const key = "game-parlour-management-system/v1";
const server = await createServer({
  envDir: false,
  cacheDir: "node_modules/.vite-minimum-hour",
  define: { "import.meta.env.VITE_SUPABASE_URL": "undefined", "import.meta.env.VITE_SUPABASE_ANON_KEY": "undefined" },
  server: { host: "127.0.0.1", port: 5288, strictPort: true, hmr: false }
});
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const dialog = (page) => page.getByRole("dialog");
const method = (page) => dialog(page).getByRole("combobox", { name: /^Payment Mode/ });
const issue = (page) => button(dialog(page), "Issue Final Bill");
const state = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
const card = (page, name) => page.locator(".pos-card").filter({ hasText: name });
const errors = [];
let browser;

async function scenario(name, test) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async (prompt) => {
    if (prompt.message().startsWith("Check the printer and queue first.")) return prompt.accept();
    errors.push(prompt.message());
    await prompt.dismiss();
  });
  await page.addInitScript(
    ({ key, fixture }) => {
      if (window !== window.top) return;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(fixture));
      window.print = () => {
        throw Error("Unexpected print");
      };
    },
    { key, fixture }
  );
  try {
    await page.goto(origin);
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password", { exact: true }).fill("local-pos");
    await button(page, "Sign In").click();
    await expect(page.locator(".pos-floor")).toBeVisible();
    await test(page);
    expect(errors).toEqual([]);
    console.log("Passed", name);
  } catch (error) {
    console.error(name, errors, await dialog(page).allInnerTexts());
    throw error;
  } finally {
    await context.close();
  }
}
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const [index, rate] of [
    [1, 300],
    [2, 600]
  ]) {
    const name = fixture.stations[index].name;
    Object.assign(fixture.pricingRules[index], { hourlyRate: rate, endMinute: 0 });
    await scenario(name + " minimum to paid bill", async (page) => {
      await card(page, name).click();
      await expect(dialog(page)).toContainText("One-hour minimum");
      await dialog(page).getByLabel("Customer Name").fill("Local walk-in");
      await button(page, "Start Session").click();
      await button(page, "Pause").click();
      await button(page, "Resume").click();
      await expect(page.getByText(/60 billed min/).first()).toBeVisible();
      await page
        .locator(".pos-products button")
        .filter({ has: page.getByText("Cola", { exact: true }) })
        .first()
        .click();
      await button(page, "Review & issue bill →").click();
      await button(page, "Print Customer Copy").click();
      const copy = page.frameLocator('iframe[title="Unpaid customer copy"]').locator("body");
      await expect(copy).toContainText(String(rate));
      await button(page, "Shown on screen").click();
      await method(page).selectOption("cash");
      await issue(page).click();
      await expect
        .poll(
          async () =>
            (await state(page)).bills.find((b) => b.lines.some((l) => l.description.startsWith(name + " session")))
              ?.total
        )
        .toBe(rate + 60);
      await button(dialog(page), "Close").click();
      await button(page, "Analytics").click();
      await expect(page.getByRole("heading", { name: "Operational Reports" })).toBeVisible();
      await button(page, "Log Out").click();
      await expect(page.getByLabel("Username")).toBeVisible();
    });
  }
  async function startGame(page, solo) {
    await card(page, "Snooker 01").click();
    await dialog(page).getByLabel("Customer Name").fill("Local hopper");
    await dialog(page)
      .getByLabel("Play Mode")
      .selectOption(solo ? "solo" : "group");
    await button(page, "Start Session").click();
    await expect(page.locator(".pos-session-banner")).toContainText("Snooker 01");
  }
  async function pay(page, total, outcome) {
    await button(page, "Review & issue bill →").click();
    if (outcome) {
      await expect(issue(page)).toBeDisabled();
      await page.locator("#checkout-ltp").selectOption(outcome);
    }
    await button(page, "Print Customer Copy").click();
    await button(page, "Shown on screen").click();
    await method(page).selectOption("cash");
    await issue(page).click();
    await expect
      .poll(
        async () =>
          (await state(page)).bills.find((b) => b.lines.some((l) => l.description.startsWith("Snooker 01 session")))
            ?.total
      )
      .toBe(total);
  }
  await scenario("solo LTP win waives the full minimum", async (page) => {
    await startGame(page, true);
    await pay(page, 0, "won");
    expect((await state(page)).sessions.find((s) => s.customerName === "Local hopper").ltpDiscountApplied).toBe(true);
  });
  await scenario("pause across the first hour and resume to 75 minutes", async (page) => {
    await startGame(page, false);
    const start = Date.parse((await state(page)).sessions.find((s) => s.customerName === "Local hopper").startedAt);
    await page.clock.setFixedTime(new Date(start + 30 * 60000));
    await button(page, "Pause").click();
    await page.clock.setFixedTime(new Date(start + 65 * 60000));
    await button(page, "Resume").click();
    await page.clock.setFixedTime(new Date(start + 110 * 60000));
    await pay(page, 750);
  });
  for (const outcome of ["won", "lost", "group"]) {
    await scenario("Game Hop " + outcome, async (page) => {
      const solo = outcome !== "group";
      await startGame(page, solo);
      if (solo) {
        await button(page, "Live Dashboard").click();
        await button(page.locator(".station-card").filter({ hasText: "Snooker 01" }), "Close Bill").click();
        await page.getByLabel(/Game hop - close station/).check();
        await expect(page.getByLabel("Session Start Time")).toHaveAttribute("readonly", "");
        await expect(page.getByLabel("Payment Mode")).toHaveCount(0);
        await page.locator("#checkout-ltp").selectOption(outcome);
        await button(page, "Save Result & Hop").click();
      } else {
        await button(page, "Game hop").click();
        await button(page, "Confirm Game Hop").click();
      }
      const next = page.getByRole("dialog", { name: "Continue Customer" });
      await expect(next).toContainText("Carried estimate · ₹" + (outcome === "won" ? "0.00" : "600.00"));
      await next.getByRole("combobox", { name: "Station" }).selectOption({ label: "Pool 02" });
      await button(next, "Start Session").click();
      await expect
        .poll(
          async () =>
            (await state(page)).sessions.find((s) => s.stationNameSnapshot === "Pool 02")?.continuedFromSessionIds
              ?.length
        )
        .toBe(1);
      if (solo) {
        await button(page, "POS").click();
        await card(page, "Pool 02").click();
      }
      await pay(page, outcome === "won" ? 300 : 900);
      const saved = await state(page);
      const linked = saved.sessions.filter((s) => s.customerName === "Local hopper");
      expect(linked).toHaveLength(2);
      expect(linked[0].closedBillId).toBeTruthy();
      expect(linked[1].closedBillId).toBe(linked[0].closedBillId);
    });
  }
  await scenario("two frames and one minimum", async (page) => {
    await startGame(page, false);
    const start = Date.parse((await state(page)).sessions.find((s) => s.customerName === "Local hopper").startedAt);
    await button(page, "Frames").click();
    for (const minutes of [10, 20]) {
      await page.clock.setFixedTime(new Date(start + minutes * 60000));
      await page.getByLabel("Two or more players are playing").check();
      await button(page, "Frame break").click();
      await page.getByLabel("Losing player").fill("Player B");
      await button(page, "Save frame").click();
      await expect(button(page, "Resume Game")).toBeVisible();
      if (minutes === 10) await button(page, "Resume Game").click();
    }
    await button(dialog(page), "Close").click();
    await pay(page, 600);
    const game = (await state(page)).sessions.find((s) => s.customerName === "Local hopper");
    expect(game.frameState.frames.map((f) => f.amount)).toEqual([100, 100]);
  });
} finally {
  await browser?.close();
  await server.close();
}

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
} finally {
  await browser?.close();
  await server.close();
}

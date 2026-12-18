// Start scripts/f17-local-review.mjs first. Each scenario uses a fresh local fixture.
import { chromium, expect } from "@playwright/test";

const origin = "http://127.0.0.1:4717";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const dialog = (page, name) => page.getByRole("dialog", { name, exact: true });
const card = (page, name) => page.locator(".pos-card").filter({ hasText: name });
const item = (page, name) =>
  page.locator(".pos-products button").filter({ has: page.getByText(name, { exact: true }) });
const data = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("game-parlour-management-system/v1")));
const sampleGame = async (page) => (await data(page)).sessions.find((s) => s.id === "sample-game");

async function scenario(title, run, user = "admin", height = 768, seed) {
  if (process.env.F17_HEIGHT) {
    height = Number(process.env.F17_HEIGHT);
    if (![640, 768].includes(height)) throw new Error("F17_HEIGHT must be 640 or 768");
  }
  const context = await browser.newContext({ viewport: { width: 1366, height }, hasTouch: true });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(origin + "/review");
    await expect(page.getByLabel("Username")).toBeVisible();
    expect((await data(page))?.businessProfile?.name).toBe("BreakPerfect local review");
    if (seed) {
      const state = await data(page);
      await seed(state);
      await page.evaluate(
        (value) => localStorage.setItem("game-parlour-management-system/v1", JSON.stringify(value)),
        state
      );
      await page.reload();
    }
    await page.getByLabel("Username").fill(user);
    await page.getByLabel("Password", { exact: true }).fill("local-pos");
    await button(page, "Sign In").click();
    await expect(page.locator(".pos-floor")).toBeVisible();
    await run(page);
    expect(errors).toEqual([]);
    console.log("Passed", title);
  } catch (error) {
    console.error(title, errors, await page.locator("body").innerText());
    throw error;
  } finally {
    await context.close();
  }
}

export { scenario, button, dialog, card, item, data, sampleGame, browser };

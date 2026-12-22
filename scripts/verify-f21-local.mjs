// Run from the project root with node scripts/verify-f21-local.mjs. Chrome, loopback only.
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { fixture } from "./f17-fixture.mjs";

fixture.bills.forEach((bill, i) => (bill.billNumber = "BILL-20261201-" + (i + 1)));
fixture.auditLogs.find((log) => log.entityId === "sample-tab").userId = "admin";
const origin = "http://127.0.0.1:5291";
const key = "game-parlour-management-system/v1";
const server = await createServer({
  envDir: false,
  cacheDir: "node_modules/.vite-f21",
  define: { "import.meta.env.VITE_SUPABASE_URL": "undefined", "import.meta.env.VITE_SUPABASE_ANON_KEY": "undefined" },
  server: { host: "127.0.0.1", port: 5291, strictPort: true, hmr: false }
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
import { journal, dispatcher, renderWith } from "./gpos80/receipt-helper.mjs";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
const folder = (await mkdtemp(os.tmpdir() + "/f21-")) + "/";
console.log(folder);
Object.assign(fixture.sessions[0], { playMode: "solo", ltpEligible: true });
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome", headless: true });

  await scenario("second tab changes quantity after confirmation", async (page) => {
    await card(page, "Sara").click();
    await page.locator(".pos-products button").filter({ hasText: "Fries" }).click();
    await button(page, "Close bill").click();
    await button(page, "Print Customer Copy").click();
    await button(page, "Shown on screen").click();
    await method(page).selectOption("cash");
    const other = await page.context().newPage();
    await other.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    await other.goto(origin);
    await other.getByLabel("Username").or(other.locator(".pos-floor")).first().waitFor();
    if (await other.getByLabel("Username").isVisible()) {
      await other.getByLabel("Username").fill("admin");
      await other.getByLabel("Password", { exact: true }).fill("local-pos");
      await button(other, "Sign In").click();
    }
    await card(other, "Sara").click();
    await button(other, "Increase Fries").click();
    await expect
      .poll(async () => (await state(page)).customerTabs[0].items.reduce((q, item) => q + item.quantity, 0))
      .toBe(2);
    const changed = await state(page);
    await issue(page).click();
    await expect(page.getByText(/Another local tab changed/).first()).toBeVisible();
    expect(await state(page)).toEqual(changed);
    expect(changed.payments).toHaveLength(0);
    await other.close();
  });
  await scenario("late printer discovery after cancellation", async (page) => {
    await card(page, "Sara").click();
    await page.locator(".pos-products button").filter({ hasText: "Fries" }).click();
    await button(page, "Close bill").click();
    const before = await state(page);
    let dispatches = 0;
    let unblock;
    const held = new Promise((resolve) => {
      unblock = resolve;
    });
    await page.route("http://127.0.0.1:18765/**", async (route) => {
      if (route.request().url().endsWith("/receipts")) dispatches++;
      await held;
      await route.fulfill({ json: { ready: true, printer: "test", token: "test" } });
    });
    const probe = page.waitForRequest("http://127.0.0.1:18765/status");
    await button(page, "Print Customer Copy").click();
    await probe;
    await button(dialog(page), "Cancel").click();
    const response = page.waitForResponse("http://127.0.0.1:18765/status");
    unblock();
    await response;
    await button(page, "Close bill").click();
    await expect(issue(page)).toBeDisabled();
    await expect(page.locator("iframe")).toHaveCount(0);
    expect(await state(page)).toEqual(before);
    expect(dispatches).toBe(0);
  });
  for (const name of [
    "dashfood",
    "food",
    "game",
    "dashboard",
    "credit",
    "failure",
    "offline",
    "partial",
    "split",
    "retry",
    "outOfPaper",
    "oldHelper"
  ])
    await scenario(name, async (page) => {
      const game = ["game", "dashboard"].includes(name),
        jobs = [];
      const submit = dispatcher({
        db: journal(":memory:"),
        ready: async () => true,
        render: renderWith(browser),
        spool: async (packet) => expect(packet.length).toBeGreaterThan(0)
      });
      await page.route("http://127.0.0.1:18765/**", async (r) => {
        if (r.request().url().endsWith("/status"))
          return r.fulfill({ json: { ready: name !== "offline", printer: "fake", token: "fake" } });
        let copies = r.request().postDataJSON().copies;
        if (name === "food" || name === "game") await submit(origin, copies);
        jobs.push(copies.map((c) => [c.billNumber, c.copy]));
        if (name === "oldHelper" && copies[0].billNumber.startsWith("CHECK-"))
          return r.fulfill({ status: 422, json: { accepted: false, state: "unsent", acceptedCount: 0 } });
        return name === "failure" ? r.abort() : r.fulfill({ json: { accepted: true, acceptedCount: copies.length } });
      });
      async function snap(step) {
        const s = await state(page),
          o = (game ? s.sessions : s.customerTabs)[0];
        console.log(
          name,
          step,
          JSON.stringify({
            status: o?.status,
            qty: o?.items.map((i) => i.quantity),
            stock: s.inventoryItems[1].stockQty,
            moves: s.stockMovements?.map((m) => [m.type, m.quantity]),
            bills: s.bills.map((b) => [b.billNumber, b.total, b.amountDue]),
            payments: s.payments.map((p) => [p.mode, p.amount]),
            jobs
          })
        );
      }
      await card(page, game ? "Pool 03" : "Sara").click();
      const product = page.locator(".pos-products button").filter({ hasText: "Fries" });
      await product.click();
      await button(page, "Increase Fries").click();
      for (let i of [2, 1]) {
        if (i === 1) await button(page, "Decrease Fries").click();
        if (name.startsWith("dash") && i === 1) {
          await button(page, "Live Dashboard").click();
          await button(
            page.locator(".station-card").filter({ hasText: game ? "Pool 03" : "Sara" }),
            "Close Bill"
          ).click();
        } else await button(page, game ? "Review & issue bill →" : "Close bill").click();
        await expect(method(page)).toHaveValue("");
        const before = await state(page);
        await expect(issue(page)).toBeDisabled();
        const print = button(page, "Print Customer Copy");
        if (game) {
          await print.click();
          await expect(page.locator("#checkout-ltp")).toBeFocused();
          await expect(page.locator("iframe")).toHaveCount(0);
          await dialog(page)
            .getByLabel(/LTP Result/)
            .selectOption("lost");
          await button(page.locator(".previous-dues-panel"), "Select all").click();
        }
        await print.click();
        const frame = page.frameLocator('iframe[title="Unpaid customer copy"]').locator("body");
        await expect(frame).toContainText("Fries");
        await expect(frame).toContainText("UNPAID - CUSTOMER CHECK");
        await expect(frame).toContainText("AMOUNT PAYABLE");
        if (game) {
          await expect(frame).toContainText("BILL-20261201-1");
          await expect(frame).toContainText("BILL-20261201-2");
        }
        await expect(issue(page)).toBeDisabled();
        const screen = button(page, "Shown on screen");
        const paper = button(page, "Paper copy received");
        if (name === "failure") await expect(page.getByText(/Print unconfirmed/)).toBeVisible();
        if (name === "offline") await expect(page.getByText(/Printer offline/)).toBeVisible();
        if (name === "oldHelper") await expect(page.getByText(/Customer copy not printed/)).toBeVisible();
        if (name === "outOfPaper") await expect(page.getByText(/out of paper/)).toBeVisible();
        const payable = frame.locator(".receipt-total").last();
        const total = frame.locator(".receipt-total").first();
        const current = Number((await total.innerText()).split("Rs ")[1].replaceAll(",", ""));
        expect(await payable.innerText()).toContain((current + (game ? 200 : 0)).toFixed(2));
        await (["failure", "offline", "oldHelper", "outOfPaper"].includes(name) ? screen : paper).click();
        await expect(issue(page)).toBeEnabled();
        if (game && i === 2) {
          const result = page.locator("#checkout-ltp");
          await result.selectOption("won");
          await expect(issue(page)).toBeDisabled();
          await result.selectOption("lost");
          await expect(issue(page)).toBeDisabled();
          await print.click();
          await paper.click();
          const previous = page.locator("#previous-method");
          await previous.selectOption("upi");
          await expect(issue(page)).toBeEnabled();
          await page.locator("#previous-method-upi").fill("50");
          await expect(issue(page)).toBeDisabled();
          await print.click();
          await expect(payable).toContainText((current + 50).toFixed(2));
          await paper.click();
        }
        if (name === "retry") {
          await button(page, "Reprint Customer Copy").click();
          await expect(issue(page)).toBeDisabled();
          await paper.click();
        }
        console.log(name, i, (await frame.innerText()).replaceAll("\n", " "));
        await page.screenshot({ path: folder + name + i + ".png" });
        expect(await state(page)).toEqual(before);
        await snap(i);
        if (i === 2) await button(dialog(page), "Cancel").click();
      }
      await issue(page).click();
      await expect(method(page)).toBeFocused();
      await method(page).selectOption(
        ["credit", "partial"].includes(name) ? "deferred" : name === "split" ? "split" : "cash"
      );
      if (name === "partial") {
        await page.locator("#upfront-amount").fill("40");
        await page.locator("#upfront-method").selectOption("upi");
      }
      if (name === "split") {
        await page.locator("#split-cash").fill("40");
        await page.locator("#split-upi").fill("100");
      }
      if (game) await page.locator(".previous-dues-panel").getByRole("combobox").selectOption("upi");
      await expect(issue(page)).toBeEnabled();
      await issue(page).dblclick();
      await expect.poll(async () => (await state(page)).bills.length).toBe(3);
      const final = await state(page);
      expect(final.auditLogs.find((log) => log.action === "bill_issued").message).toContain("CHECK-");
      expect(final.inventoryItems[1].stockQty).toBe(99);
      expect(final.bills[0].amountDue).toBe(name === "credit" ? 140 : name === "partial" ? 100 : 0);
      expect(final.payments.length).toBe(game ? 3 : name === "credit" ? 0 : name === "split" ? 2 : 1);
      expect((game ? final.sessions : final.customerTabs)[0].status).toBe("closed");
      if (!["offline", "credit", "partial"].includes(name))
        await expect.poll(() => jobs.flat().filter(([id]) => id === final.bills[0].billNumber).length).toBe(1);
      expect(
        jobs
          .flat()
          .filter(([id]) => id === final.bills[0].billNumber)
          .map((j) => j[1])
      ).toEqual(["offline", "credit", "partial"].includes(name) ? [] : ["VENUE"]);
      if (name === "failure") await expect(page.getByText(/Delivery is unconfirmed/)).toBeVisible();
      await snap("issued");
      expect(final.auditLogs.find((log) => log.action === "bill_issued").customerCheck.id).toMatch(/^CHECK-/);
      if (name === "food") {
        await button(page, "Bill Register").click();
        await button(page, "Reprint venue copy").click();
        await expect.poll(() => jobs.at(-1)[0][0]).toContain("-REPRINT-");
        expect(await state(page)).toEqual(final);
      }
      if (game) expect(jobs.at(-1).map((job) => job[1])).toEqual(["VENUE", "VENUE", "VENUE"]);
      if (name === "offline") expect(jobs).toHaveLength(0);
      console.log(await dialog(page).allInnerTexts());
      await page.screenshot({ path: folder + name + "-issued.png" });
    });
} finally {
  await browser?.close();
  await server.close();
}

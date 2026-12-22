// Staging only. Each phase runs once per fresh fixture, with independent Chrome contexts.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { env, url, login } from "./f131-actors.mjs";
import { STAGING_APP_URL, assertStagingBaseUrl } from "./playwright-staging-env.mjs";
assertStagingBaseUrl(env.E2E_BASE_URL);
const [run, phase] = process.argv.slice(3);
assert.match(run, /^F21[0-9]{8}$/);
const org = "org-primary",
  station = "8 Ball Pool",
  guest = "QA " + run,
  food = guest + " Food";
const mag = "Maggie";
const magId = "inventory-795722c4-7f53-4ff4-a486-5315d535863a";
const { client } = await login("B");
const rows = async (table, fields, key, value) => {
  const { data, error } = await client.from(table).select(fields).eq("organization_id", org).eq(key, value);
  if (error) throw Error(table + " " + error.code);
  return data;
};
const sources = async () => [
  ...(await rows("sessions", "id,status", "customer_name", guest)),
  ...(await rows("customer_tabs", "id,status", "customer_name", food))
];
const allowed = new Set((await sources()).map((x) => x.id));
const browser = await chromium.launch({ channel: "chrome" });
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const card = (p, name) => p.locator(".pos-card").filter({ hasText: name });
const lines = (p) => p.locator(".pos-lines");
const log = (...msg) => console.log(new Date().toISOString().slice(11, 23), ...msg);
const menu = (p, name) => p.locator(".pos-products button").filter({ has: p.getByText(name, { exact: true }) });
const sync = async (p) =>
  await expect
    .poll(
      () =>
        p.evaluate(
          () => JSON.parse(localStorage.getItem("game-parlour-management-system/pending-operations/v1") || "[]").length
        ),
      { timeout: 25000 }
    )
    .toBe(0);
const scope = new Map();
let barrier,
  commands = [],
  jobs = [],
  lost = false,
  blockLookup = true,
  lookups = 0;
const stock = async () => Number((await rows("inventory_items", "stock_qty", "id", magId))[0].stock_qty);
const baseline = await stock();
log("baseline", baseline, await sources());
const modes = new Map();
const checkout = "commit_checkout_bill_v2";
async function till(label, role = "B") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "allow" });
  scope.set(page, label);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => log(label, "page error", e.name, e.message.slice(0, 180), e.stack?.slice(0, 250)));
  page.on("dialog", async (d) => {
    log(label, d.type(), d.message().slice(0, 75));
    await d.accept();
  });
  await page.route("**/*", async (r) => {
    const req = r.request(),
      u = new URL(req.url());
    if (u.origin === new URL(STAGING_APP_URL).origin && req.method() === "GET") return r.continue();
    if (u.origin === "http://127.0.0.1:18765") {
      const mode = modes.get(page) || "offline";
      if (u.pathname === "/status")
        return r.fulfill({ json: { ready: mode !== "offline", printer: "Simulated", token: "mock" } });
      if (u.pathname !== "/receipts") return r.abort();
      const copies = req.postDataJSON().copies;
      for (const c of copies) {
        assert.ok(c.html.includes(guest));
        jobs.push({ label, id: c.billNumber, copy: c.copy, mode });
        log("simulated", jobs.at(-1));
      }
      if (mode === "uncertain") return r.abort();
      if (mode === "empty")
        return r.fulfill({ status: 503, json: { accepted: false, state: "unavailable", acceptedCount: 0 } });
      return r.fulfill({ json: { accepted: true, acceptedCount: copies.length } });
    }
    if (u.origin !== url) return r.abort();
    if (lost && req.method() === "POST" && u.pathname.endsWith("/get_financial_mutation_result")) {
      lookups++;
      log("recovery lookup", lookups, blockLookup ? "offline" : "online");
      if (blockLookup) return r.abort();
    }
    if (
      ["GET", "HEAD", "OPTIONS"].includes(req.method()) ||
      ["/auth/v1/token", "/functions/v1/resolve-login-email"].includes(u.pathname) ||
      /^\/rest\/v1\/rpc\/(get_|read_|current_user_)/.test(u.pathname)
    )
      return r.continue();
    const fn = u.pathname.split("/").pop(),
      cmd = req.postDataJSON()?.payload,
      body = cmd?.payload;
    const id = cmd?.entity_id;
    const create =
      (fn === "start_session" &&
        body?.session?.customerName === guest &&
        body.session.stationId === "station-pool-8") ||
      (fn === "open_customer_tab" && body?.tab?.customerName === food);
    if (create && phase === "create" && id) allowed.add(id);
    const item = [
      "add_session_item",
      "remove_session_item",
      "add_customer_tab_item",
      "remove_customer_tab_item",
      "update_customer_tab_item_quantity"
    ].includes(fn);
    if (fn === "commit_checkout_bill_v2") {
      const sources = [...body.source_session_ids, ...body.source_customer_tab_ids];
      if (
        !["race", "lost", "close"].includes(phase) ||
        sources.length !== 1 ||
        sources[0] !== id ||
        body.bill_updates.length !== 1 ||
        body.settlement_expectations.length ||
        body.primary_bill.customerName !== (body.mode === "session" ? guest : food) ||
        body.stock_movements.some((m) => m.itemId !== magId)
      )
        return r.abort();
    }
    if (
      (create && phase !== "create") ||
      (item && !["items", "stale"].includes(phase)) ||
      cmd?.organization_id !== org ||
      role !== "B" ||
      !allowed.has(id) ||
      !(create || item || fn === "commit_checkout_bill_v2")
    ) {
      log(label, "blocked", fn, cmd?.entity_type);
      return r.abort();
    }
    const entry = { label, fn, id, op: cmd.mutation_id };
    commands.push(entry);
    log(label, fn, id, entry.op);
    if (fn === checkout) {
      const audit = body.audit_logs.find((x) => x.action === "bill_issued");
      assert.ok(audit.customerCheck.id.startsWith("CHECK-"));
      log("check evidence", audit.customerCheck);
      if (barrier) await barrier();
      if (phase === "lost") {
        assert.equal(lost, false);
        lost = true;
        const result = await r.fetch({ maxRetries: 0, maxRedirects: 0 });
        log("lost checkout response", result.status());
        assert.ok(result.ok());
        return r.abort("failed");
      }
    }
    return r.continue();
  });
  page.on("response", async (res) => {
    if (res.url().includes("/rpc/") && res.status() >= 400)
      log(
        label,
        res.url().split("/").pop(),
        res.status(),
        (await res.json().catch(() => ({})))?.message?.slice(0, 120)
      );
  });
  await sign(page, role);
  return page;
}
async function sign(p, role = "B") {
  await p.goto(STAGING_APP_URL);
  assert.ok(await p.locator('script[src*="/assets/index-S_CKcH8S.js"]').count());
  await p.getByLabel("Username").or(btn(p, "POS")).first().waitFor();
  if (await p.getByLabel("Username").isVisible()) {
    await p.getByLabel("Username").fill(env["E2E_USER_" + role]);
    await p.getByLabel("Password", { exact: true }).fill(env["E2E_PASSWORD_" + role]);
    await btn(p, "Sign In").click();
  }
  await btn(p, "POS").click({ timeout: 45000 });
  await p.locator(".pos-floor").waitFor({ timeout: 45000 });
  log(scope.get(p), "signed in");
}
async function select(p, game) {
  await card(p, game ? station : food).click();
  await expect(p.locator(".pos-session-banner")).toContainText(game ? guest : food, { timeout: 15000 });
}
async function check(p, name, q) {
  const row = lines(p).locator("p").filter({ hasText: name });
  await expect(row).toHaveCount(q ? 1 : 0, { timeout: 18000 });
  if (q) await expect(row).toContainText(name + " × " + q, { timeout: 18000 });
  await sync(p);
  log(scope.get(p), name, q);
}
async function step(p, name, action, q) {
  if (action === "menu") {
    await p.getByLabel("Search POS menu").fill(name);
    await menu(p, name).click();
  } else await btn(p, action + " " + name).click();
  await check(p, name, q);
}
try {
  const a = await till("A");
  if (phase === "create") {
    assert.equal(allowed.size, 0);
    assert.ok(baseline >= 4);
    assert.equal(
      (await rows("sessions", "id,status", "station_id", "station-pool-8")).filter((x) =>
        ["active", "paused"].includes(x.status)
      ).length,
      0
    );
    await expect(card(a, station)).toContainText("Start game");
    await card(a, station).click();
    const form = a.getByRole("dialog");
    await form.getByLabel("Customer Name", { exact: true }).fill(guest);
    await btn(form, "Start Session").click();
    await expect(a.locator(".pos-session-banner")).toContainText(guest, { timeout: 20000 });
    await sync(a);
    await btn(a, "← Tables & sessions").click();
    await a
      .getByRole("button", { name: /New food tab/ })
      .first()
      .click();
    await form.getByLabel("Customer Name").fill(food);
    await btn(form, "Open food tab").click();
    await expect(a.locator(".pos-session-banner")).toContainText(food, { timeout: 20000 });
    await sync(a);
    log("sources", await sources());
  } else await runChecks(a);
  log("PASS", phase);
} catch (e) {
  log(
    "FAIL",
    e.message.split("\n").slice(0, 6).join(" ").slice(0, 360),
    e.stack
      ?.split("\n")
      .filter((x) => x.includes("verify-f21"))
      .slice(0, 3)
  );
  for (const [p, label] of scope)
    log(
      label,
      await p
        .locator("[role=alert],.modal-header,.sync-status")
        .allTextContents()
        .catch(() => [])
    );
  process.exitCode = 1;
} finally {
  await browser.close();
}

async function runChecks(a) {
  const [game, tab] = await sources();
  assert.equal(allowed.size, 2);
  const units = async (g) =>
    (
      await rows(
        g ? "session_items" : "customer_tab_items",
        "inventory_item_id,quantity",
        g ? "session_id" : "customer_tab_id",
        g ? game.id : tab.id
      )
    )
      .filter((l) => l.inventory_item_id === magId)
      .reduce((n, l) => n + Number(l.quantity), 0);
  const bills = async (g) =>
    rows("bills", "id,bill_number,status,total,amount_due,amount_paid,payment_mode", "customer_name", g ? guest : food);
  if (phase === "items") {
    assert.deepEqual(await Promise.all([units(true), units(false)]), [0, 0]);
    await select(a, true);
    await step(a, mag, "menu", 1);
    await btn(a, "← Tables & sessions").click();
    await select(a, false);
    await step(a, mag, "menu", 1);
    assert.deepEqual(await Promise.all([units(true), units(false)]), [1, 1]);
    assert.equal(await stock(), baseline);
    return;
  }
  const issue = (p) => btn(p, "Issue Final Bill");
  const print = (p) => btn(p, "Print Customer Copy");
  const payment = (p) => p.locator("#checkout-method");
  async function open(p, g, dashboard = false) {
    if (dashboard) {
      await btn(p, "Live Dashboard").click();
      await btn(p.locator(".station-card").filter({ hasText: g ? guest : food }), "Close Bill").click();
    } else {
      await select(p, g);
      await btn(p, g ? "Review & issue bill →" : "Close bill").click();
    }
    await expect(issue(p)).toBeDisabled();
    await expect(payment(p)).toHaveValue("");
    const ltp = p.locator("#checkout-ltp");
    if (await ltp.count()) {
      await print(p).click();
      await expect(ltp).toBeFocused();
      await ltp.selectOption("lost");
      log("LTP required before print");
    }
  }
  async function review(p, mode, again = false) {
    modes.set(p, mode);
    await (again ? btn(p, "Reprint Customer Copy") : print(p)).click();
    const frame = p.frameLocator('iframe[title="Unpaid customer copy"]').locator("body");
    await expect(frame).toContainText("UNPAID - CUSTOMER CHECK");
    await expect(frame).toContainText(guest);
    await expect(frame).toContainText(mag);
    await expect(frame).toContainText("AMOUNT PAYABLE");
    await expect(issue(p)).toBeDisabled();
    if (mode === "uncertain") await expect(p.getByText(/Print unconfirmed/)).toBeVisible();
    if (["empty", "offline"].includes(mode)) await expect(p.getByText(/Printer offline or unavailable/)).toBeVisible();
    if (mode === "ready") await expect(p.getByText(/Sent to printer/)).toBeVisible();
    await btn(p, mode === "ready" ? "Paper copy received" : "Shown on screen").click();
    await expect(issue(p)).toBeEnabled();
    log("review", scope.get(p), mode, (await frame.innerText()).split("AMOUNT PAYABLE").pop().slice(0, 14));
  }
  if (phase === "stale") {
    assert.equal(await units(false), 1);
    const b = await till("B");
    await open(a, false);
    await review(a, "offline");
    await review(a, "uncertain", true);
    await review(a, "ready", true);
    await select(b, false);
    await step(b, mag, "Increase", 2);
    await expect(issue(a)).toBeDisabled({ timeout: 25000 });
    await expect(a.getByTitle("Unpaid customer copy")).toHaveCount(0);
    await review(a, "empty");
    await review(a, "ready", true);
    assert.equal(commands.filter((x) => x.fn === checkout).length, 0);
    assert.equal(await stock(), baseline);
    assert.equal((await bills(false)).length, 0);
    assert.equal(await units(false), 2);
    return;
  }
  async function reconcile(g, q) {
    const list = await bills(g);
    assert.equal(list.length, 1);
    const bill = list[0];
    log("canonical", bill);
    const payments = await rows("payments", "amount,mode", "bill_id", bill.id);
    const moves = await rows("stock_movements", "quantity,type,item_id", "related_bill_id", bill.id);
    const audit = (await rows("audit_logs", "raw_data,action", "entity_id", bill.id)).filter(
      (x) => x.action === "bill_issued"
    );
    const check = audit[0]?.raw_data?.customerCheck;
    log("postflight", payments, moves, check);
    assert.equal(bill.status, "issued");
    assert.equal(Number(bill.amount_due), 0);
    assert.equal(payments.length, bill.payment_mode === "split" ? 2 : 1);
    if (payments.length === 2) assert.deepEqual(payments.map((p) => p.mode).sort(), ["cash", "upi"]);
    assert.equal(
      payments.reduce((n, p) => n + Number(p.amount), 0),
      Number(bill.total)
    );
    assert.equal(
      moves.filter((m) => m.type === "sale" && m.item_id === magId).reduce((n, m) => n + Number(m.quantity), 0),
      -q
    );
    assert.equal(audit.length, 1);
    assert.match(check.id, /^CHECK-[A-F0-9]{16}$/);
    assert.ok(["screen", "paper"].includes(check.confirmedVia));
    assert.equal((await sources())[g ? 0 : 1].status, "closed");
    return bill;
  }
  const commits = (p) =>
    p.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/" + checkout), { timeout: 35000 });
  if (phase === "race") {
    assert.equal(await units(false), 2);
    assert.equal(tab.status, "open");
    assert.equal((await bills(false)).length, 0);
    const b = await till("B");
    await Promise.all([open(a, false), open(b, false, true)]);
    await Promise.all([review(a, "ready"), review(b, "offline")]);
    await Promise.all([payment(a).selectOption("cash"), payment(b).selectOption("cash")]);
    modes.set(a, "empty");
    modes.set(b, "empty");
    let release,
      count = 0;
    const gate = new Promise((r) => (release = r));
    barrier = async () => {
      if (++count === 2) release();
      await gate;
    };
    const results = await Promise.all([commits(a), commits(b), issue(a).click(), issue(b).click()]);
    const responses = results.slice(0, 2);
    log(
      "same order race",
      responses.map((r) => r.status())
    );
    assert.equal(responses.filter((r) => r.ok()).length, 1);
    const winner = responses[0].ok() ? a : b;
    const notice = winner.getByRole("dialog", { name: /Saved bill/ });
    await notice.waitFor();
    const bill = await reconcile(false, 2);
    assert.equal(await stock(), baseline - 2);
    modes.set(winner, "ready");
    await btn(notice, "Check printer and print this copy").click();
    await expect(notice).toHaveCount(0);
    await expect
      .poll(() => jobs.filter((j) => j.copy === "VENUE").map((j) => j.id))
      .toEqual([bill.bill_number, bill.bill_number]);
    assert.deepEqual(
      jobs.filter((j) => j.copy === "VENUE").map((j) => j.mode),
      ["empty", "ready"]
    );
    assert.equal(commands.filter((c) => c.fn === checkout).length, 2);
    assert.deepEqual(await reconcile(false, 2), bill);
    return;
  }
  if (phase === "close") {
    assert.equal(game.status, "active");
    assert.equal(await units(true), 1);
    assert.equal((await bills(true)).length, 0);
    await open(a, true);
    await review(a, "ready");
    await payment(a).selectOption("split");
    await a.locator("#split-cash").fill("50");
    const upi = Number(await a.locator("#split-upi").inputValue());
    assert.ok(upi > 0);
    modes.set(a, "uncertain");
    const result = commits(a);
    await issue(a).dblclick();
    assert.ok((await result).ok());
    const notice = a.getByRole("dialog", { name: /Saved bill/ });
    await expect(notice).toContainText("Delivery is unconfirmed");
    await expect(btn(notice, "Check printer and print this copy")).toHaveCount(0);
    await btn(notice, "Clear this print notice").click();
    const bill = await reconcile(true, 1);
    assert.equal(upi + 50, Number(bill.total));
    assert.equal(await stock(), baseline - 1);
    assert.equal(jobs.filter((j) => j.copy === "VENUE").length, 1);
    assert.equal(commands.filter((c) => c.fn === checkout).length, 1);
    return;
  }
  if (phase === "lost") {
    assert.equal(game.status, "active");
    assert.equal(await units(true), 1);
    assert.equal((await bills(true)).length, 0);
    await open(a, true, true);
    await review(a, "uncertain");
    await payment(a).selectOption("upi");
    await issue(a).click();
    await expect.poll(() => lookups, { timeout: 35000 }).toBeGreaterThan(0);
    const pending = () =>
      a.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("gp/financial-recovery/v1/")).length);
    assert.equal(await pending(), 1);
    const bill = await reconcile(true, 1);
    assert.equal(await stock(), baseline - 1);
    blockLookup = false;
    await sign(a);
    await expect.poll(pending, { timeout: 25000 }).toBe(0);
    assert.equal(commands.filter((c) => c.fn === checkout).length, 1);
    assert.equal(jobs.filter((j) => j.copy === "VENUE").length, 0);
    await reprint(a, bill);
    assert.deepEqual(await reconcile(true, 1), bill);
    return;
  }
  async function reprint(p, bill) {
    await btn(p, "Bill Register").click();
    await p.getByPlaceholder("Search bill #, customer name or phone...").fill(bill.bill_number);
    await expect(p.locator(".bill-register-preview-header")).toContainText(bill.bill_number);
    modes.set(p, "ready");
    await btn(p, "Reprint venue copy").click();
    await expect.poll(() => jobs.filter((j) => j.id.startsWith(bill.bill_number + "-REPRINT-")).length).toBe(1);
  }
  if (phase === "post") {
    if (tab.status === "closed") await reconcile(false, 2);
    if (game.status === "closed") await reconcile(true, 1);
    log("stock", await stock());
    return;
  }
  throw Error("Unknown phase");
}

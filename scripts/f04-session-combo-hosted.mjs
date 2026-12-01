// Node 22.18+; run with --preflight for read-only admission. Requires existing staging QA env files.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { chromium, expect } from "@playwright/test";
import {
  assertLiveCredentials,
  assertStagingBaseUrl,
  assertStagingSupabaseEnvironment,
  parseEnvFile,
  STAGING_APP_URL,
  STAGING_PROJECT_REF
} from "./playwright-staging-env.mjs";
import {
  assertAuthoritativeOrganizationIdentity,
  startSession,
  captureAuthenticatedRestRequests,
  openManagedSession,
  readRestRows,
  rejectSessionIfOpen,
  stationCard,
  waitForSynced
} from "../tests/e2e/staging/support/app.ts";
const run = process.env.F04_RUN_ID;
assert.match(run || "", /^f04-[a-z0-9-]{6,50}$/);
const preflight = process.argv[2] === "--preflight";
const cleanup = process.argv[2] === "--close-unbilled";
assert(preflight || cleanup || process.argv[2] === "--execute");
const envRoot = process.env.F04_STAGING_ENV_DIR || ".";
const qa = parseEnvFile(path.join(envRoot, ".env.e2e.local"));
assertLiveCredentials(qa);
assertStagingBaseUrl(qa.E2E_BASE_URL);
assertStagingSupabaseEnvironment(parseEnvFile(path.join(envRoot, ".env.staging")), true);
const web = new URL(STAGING_APP_URL).origin,
  db = "https://" + STAGING_PROJECT_REF + ".supabase.co";
const station = "8 Ball Pool",
  guest = "QA " + (cleanup ? process.env.F04_FIXTURE_RUN : run),
  org = "org-primary";
const dir = path.join("test-artifacts", run);
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, preflight ? "preflight.jsonl" : "hosted.jsonl");
const fd = fs.openSync(file, "wx");
const evidence = (step, detail = {}) =>
  fs.writeSync(fd, JSON.stringify({ at: new Date().toISOString(), step, ...detail }) + "\n");
function button(region, name) {
  return region.getByRole("button", { name, exact: true });
}
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({
    baseURL: STAGING_APP_URL,
    serviceWorkers: "block",
    timezoneId: "Asia/Calcutta",
    locale: "en-IN"
  });
  await context.route("**/*", (r) =>
    [web, db].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort()
  );
  if (preflight)
    await context.route("**/*", (route) => {
      const req = route.request(),
        url = new URL(req.url());
      const read =
        ["GET", "HEAD", "OPTIONS"].includes(req.method()) ||
        (url.origin === db &&
          req.method() === "POST" &&
          (["/auth/v1/token", "/functions/v1/resolve-login-email"].includes(url.pathname) ||
            /^\/rest\/v1\/rpc\/(get_|read_|current_user_)/.test(url.pathname)));
      return read ? route.fallback() : route.abort();
    });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const requests = [];
  captureAuthenticatedRestRequests(page, requests);
  page.on("response", (resp) => {
    const u = new URL(resp.url());
    if (u.origin === db && (u.pathname.includes("resolve-login-email") || u.pathname.startsWith("/auth/")))
      evidence("auth-status", { path: u.pathname, status: resp.status() });
  });
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill(qa.E2E_USER_A);
  await page.getByLabel("Password", { exact: true }).fill(qa.E2E_PASSWORD_A);
  await button(page, "Sign In").click();
  await expect(page.getByRole("heading", { name: "Live Dashboard", exact: true })).toBeVisible({ timeout: 45000 });
  await waitForSynced(page);
  const identity = await assertAuthoritativeOrganizationIdentity(page, requests, "admin", org);
  assert.equal(identity.restBase, db + "/rest/v1");
  const rows = (table, query) =>
    readRestRows(page, identity.restBase, identity.headers, table, { organization_id: "eq." + org, ...query });
  const owned = (table, select) => rows(table, { customer_name: "eq." + guest, select });
  const bills = () => owned("bills", "id,bill_number,status,total,amount_due,amount_paid");
  const sessions = () => owned("sessions", "id,status,close_disposition,closed_bill_id");
  assert.deepEqual(await bills(), []);
  if (cleanup) {
    const id = process.env.F04_UNBILLED_SESSION;
    assert.match(process.env.F04_FIXTURE_RUN || "", /^f04-[a-z0-9-]{6,50}$/);
    assert.match(id || "", /^session-[0-9a-f-]+$/);
    const ownedSessions = await sessions();
    assert.equal(ownedSessions.length, 1);
    assert.deepEqual(ownedSessions[0], { id, status: "active", close_disposition: null, closed_bill_id: null });
    await verifyBuild(page);
    assert(
      await rejectSessionIfOpen(
        page,
        station,
        guest,
        "F04 staging QA cleanup: fixture closed before financial submission"
      )
    );
    const closed = await sessions();
    assert.deepEqual(closed, [{ id, status: "closed", close_disposition: "rejected", closed_bill_id: null }]);
    assert.deepEqual(await bills(), []);
    evidence("unbilled owned session closed", { closed });
  } else assert.deepEqual(await sessions(), []);
  await expect(stationCard(page, station)).toContainText("Available");
  evidence("authenticated admission", {
    stagingProject: STAGING_PROJECT_REF,
    station,
    guest,
    role: identity.role,
    preflight
  });
  const combos = await rows("combos", {
    select: "id,name,price,definition_revision",
    active: "eq.true",
    type: "eq.consumables",
    order: "id.asc"
  });
  assert(combos.length > 0);
  evidence("active consumables catalog", { combos });
  if (!preflight && !cleanup) await execute({ page, rows, bills, sessions, combos });
  console.log("PASS", preflight ? "read-only preflight" : "hosted acceptance", file);
} catch (error) {
  evidence("stopped", { error: String(error.message).slice(0, 1200) });
  throw error;
} finally {
  fs.closeSync(fd);
  await browser.close();
}

async function verifyBuild(page) {
  const directory = process.env.F04_DIST;
  assert(directory, "Supply the exact staging-configured candidate distribution in F04_DIST");
  const index = fs.readFileSync(path.join(directory, "index.html"));
  const entry = await page.locator('script[type="module"]').getAttribute("src");
  assert(index.toString().includes('src="' + entry + '"'));
  const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
  // Match HTML plus every public file (including lazy JS, styles and icons).
  const files = [
    "index.html",
    "favicon.png",
    ...fs.readdirSync(path.join(directory, "assets")).map((f) => "assets/" + f)
  ].sort();
  const digests = {};
  for (const file of files) {
    const expected = fs.readFileSync(path.join(directory, file));
    const hosted = await page.request.get(web + "/" + (file === "index.html" ? "" : file), { maxRedirects: 0 });
    assert.equal(hosted.status(), 200, file);
    digests[file] = hash(expected);
    assert.equal(hash(await hosted.body()), digests[file], file);
  }
  assert(
    files
      .filter((f) => f.endsWith(".js"))
      .some((f) => fs.readFileSync(path.join(directory, f), "utf8").includes("apply_session_consumables_combo"))
  );
  evidence("verified exact F04 candidate", { entry, digests });
}

async function execute({ page, rows, bills, sessions, combos }) {
  await verifyBuild(page);
  const chosen = combos.find((c) => c.id === process.env.F04_COMBO_ID);
  assert(chosen, "Select the intended active staging recipe using F04_COMBO_ID");
  let sessionId,
    armed,
    checkoutAttempted = false;
  const seen = new Set();
  const wireName = (r) => new URL(r.url()).pathname.split("/").pop();
  await page.route("**/rest/v1/rpc/**", async (route) => {
    const r = route.request(),
      name = wireName(r);
    if (r.method() !== "POST" || /^(get_|read_|current_user_)/.test(name)) return route.fallback();
    const p = r.postDataJSON().payload;
    const expected = armed;
    armed = null;
    try {
      assert.equal(name, expected);
      assert.equal(p.organization_id, org);
      assert(p.mutation_id && !seen.has(p.mutation_id));
      seen.add(p.mutation_id);
      if (name === "start_session") {
        assert.equal(p.payload.session.customerName, guest);
      } else if (name === "apply_session_consumables_combo") {
        assert.equal(p.payload.sessionId, sessionId);
        assert.equal(p.payload.comboApplication.comboId, chosen.id);
      } else if (name === "commit_checkout_bill_v2") {
        assert.deepEqual(p.payload.source_session_ids, [sessionId]);
        assert.deepEqual(p.payload.source_customer_tab_ids, []);
        assert.equal(p.payload.primary_bill.customerName, guest);
        assert.deepEqual(p.payload.settlement_expectations, []);
        assert.equal(p.payload.primary_bill.paymentMode, "cash");
        assert.equal(p.payload.mode, "session");
        assert.deepEqual(
          p.payload.bill_updates.filter((b) => b.id !== p.payload.primary_bill.id),
          []
        );
        assert.equal(p.payload.payments.length, 1);
        assert.equal(p.payload.payments[0].billId, p.payload.primary_bill.id);
        assert.equal(p.payload.payments[0].amount, p.payload.primary_bill.total);
        assert(p.payload.primary_bill.total >= Number(chosen.price));
        checkoutAttempted = true;
      } else assert.fail("Unexpected operation");
      evidence("admitted one command", { name, id: p.mutation_id });
    } catch {
      evidence("blocked unexpected command", { name });
      return route.abort();
    }
    return route.continue();
  });
  // Unknown table writes are never part of this RPC-only test.
  await page.route("**/rest/v1/*", (r) =>
    ["GET", "HEAD", "OPTIONS"].includes(r.request().method()) ? r.fallback() : r.abort()
  );
  try {
    armed = "start_session";
    await startSession(page, station, guest);
    const own = await sessions();
    assert.equal(own.length, 1);
    assert.equal(own[0].status, "active");
    sessionId = own[0].id;
    evidence("owned session", { sessionId });
    const manage = await openManagedSession(page, station);
    await button(manage, "Add food/drink combo").click();
    const selector = manage.getByRole("combobox", { name: "Food/drink combo", exact: true });
    await expect(selector.locator("option")).not.toHaveCount(1);
    const encoded = await selector
      .locator("option")
      .evaluateAll((opts, id) => opts.map((o) => o.value).find((v) => v && JSON.parse(v)[0] === id), chosen.id);
    assert(encoded);
    await selector.selectOption(encoded);
    const choices = manage
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Apply combo", exact: true }) })
      .locator("select")
      .all();
    for (const slot of (await choices).slice(1)) await slot.selectOption({ index: 1 });
    const stock = () => rows("inventory_items", { select: "id,stock_qty,is_reusable", order: "id.asc" });
    const before = await stock();
    armed = "apply_session_consumables_combo";
    const [application] = await Promise.all([
      page.waitForResponse((r) => wireName(r) === "apply_session_consumables_combo" && r.request().method() === "POST"),
      button(manage, "Apply combo").click()
    ]);
    assert.equal(application.status(), 200);
    await waitForSynced(page);
    const persisted = await rows("session_combo_applications", {
      session_id: "eq." + sessionId,
      select: "id,combo_id,price,included_minutes"
    });
    assert.equal(persisted.length, 1);
    const [app] = persisted;
    assert.equal(app.combo_id, chosen.id);
    assert.equal(Number(app.included_minutes), 0);
    assert.equal(Number(app.price), Number(chosen.price));
    const items = await rows("session_items", {
      session_id: "eq." + sessionId,
      select: "inventory_item_id,quantity,stock_units_per_sale,unit_price,combo_application_id"
    });
    assert(items.length);
    const needed = new Map();
    for (const item of items) {
      assert.equal(item.combo_application_id, app.id);
      assert.equal(Number(item.unit_price), 0);
      needed.set(
        item.inventory_item_id,
        (needed.get(item.inventory_item_id) || 0) + Number(item.quantity) * Number(item.stock_units_per_sale ?? 1)
      );
    }
    const initial = new Map(before.map((i) => [i.id, i]));
    for (const item of await stock())
      if (needed.has(item.id)) assert.equal(item.stock_qty, initial.get(item.id).stock_qty);
    await page.reload();
    await waitForSynced(page);
    const reopened = await openManagedSession(page, station);
    await button(reopened, "Proceed to Checkout").click();
    const checkout = page.getByRole("dialog", { name: "Close Session Bill", exact: true });
    armed = "commit_checkout_bill_v2";
    const [issued] = await Promise.all([
      page.waitForResponse((r) => wireName(r) === "commit_checkout_bill_v2" && r.request().method() === "POST"),
      button(checkout, "Issue Bill").click()
    ]);
    assert.equal(issued.status(), 200);
    const ack = await issued.json();
    assert(ack.event_id && ack.bill_id);
    await expect(checkout).toBeHidden({ timeout: 45000 });
    await page.waitForFunction(id => Object.keys(localStorage)
      .filter(key => key.startsWith("bp-receipt-outbox-v1:"))
      .map(key => JSON.parse(localStorage.getItem(key)).document)
      .filter(copy => copy.billId === id).length === 2, ack.bill_id, { timeout: 45000 });
    await page.reload();
    await waitForSynced(page);
    const ownedBills = await bills();
    assert.equal(ownedBills.length, 1);
    const [bill] = ownedBills;
    assert.equal(bill.id, ack.bill_id);
    assert.equal(bill.status, "issued");
    assert.equal(Number(bill.amount_due), 0);
    const billRows = (table, select) => rows(table, { bill_id: "eq." + bill.id, select });
    const payments = await billRows("payments", "id,amount");
    assert.equal(payments.length, 1);
    assert.equal(Number(payments[0].amount), Number(bill.total));
    const lines = await billRows("bill_lines", "type,combo_application_id,quantity,total,unit_price,linked_session_id");
    const packages = lines.filter((l) => l.type === "combo_package");
    assert.equal(packages.length, 1);
    assert.equal(packages[0].combo_application_id, app.id);
    assert.equal(Number(packages[0].total), Number(chosen.price));
    assert.equal(lines.filter((l) => l.type === "combo_detail").length, 0);
    assert.equal(lines.filter((l) => l.type === "session_charge" && l.linked_session_id === sessionId).length, 1);
    assert(
      lines
        .filter((l) => l.type === "inventory_item")
        .every((l) => l.combo_application_id === app.id && Number(l.total) === 0)
    );
    assert.equal(lines.filter((l) => l.type === "inventory_item").length, items.length);
    const receipts = await page.evaluate(
      (id) =>
        Object.keys(localStorage)
          .filter((k) => k.startsWith("bp-receipt-outbox-v1:"))
          .map((k) => JSON.parse(localStorage.getItem(k)).document)
          .filter((d) => d.billId === id),
      bill.id
    );
    assert.deepEqual(receipts.map((d) => d.copy).sort(), ["CUSTOMER", "VENUE"]);
    assert(receipts.every((d) => d.html.includes(chosen.name)));
    const sales = await rows("stock_movements", { related_bill_id: "eq." + bill.id, select: "item_id,type,quantity" });
    assert(sales.every((s) => s.type === "sale" && needed.has(s.item_id)));
    const final = new Map((await stock()).map((i) => [i.id, i]));
    for (const [id, qty] of needed)
      assert.equal(
        Number(final.get(id).stock_qty),
        Number(initial.get(id).stock_qty) - (initial.get(id).is_reusable ? 0 : qty)
      );
    for (const [id, qty] of needed)
      assert.equal(
        sales.filter((s) => s.item_id === id).reduce((sum, s) => sum + Number(s.quantity), 0),
        initial.get(id).is_reusable ? 0 : -qty
      );
    assert.deepEqual(await sessions(), [
      { id: sessionId, status: "closed", close_disposition: "billed", closed_bill_id: bill.id }
    ]);
    evidence("postflight passed", {
      sessionId,
      bill: bill.id,
      app: app.id,
      lines,
      stockCounts: [...needed],
      payments: payments.length
    });
  } finally {
    const finalSessions = await sessions(),
      finalBills = await bills();
    evidence("final canonical fixture state", { finalSessions, finalBills, checkoutAttempted });
    if (finalSessions.some((s) => s.status !== "closed"))
      console.error("Fixture remains open. Review journal and reconcile the original command before exact-id cleanup.");
  }
}

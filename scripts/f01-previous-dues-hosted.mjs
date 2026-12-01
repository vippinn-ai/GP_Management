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
  browserDateTimeLocal,
  captureAuthenticatedRestRequests,
  openManagedSession,
  readRestRows,
  rejectSessionIfOpen,
  stationCard,
  waitForSynced
} from "../tests/e2e/staging/support/app.ts";
const run = process.env.F01_RUN_ID;
assert.match(run || "", /^f01-[a-z0-9-]{6,50}$/);
const preflight = process.argv[2] === "--preflight";
const cleanup = process.argv[2] === "--close-unbilled";
assert(preflight || cleanup || process.argv[2] === "--execute");
const envRoot = process.env.F01_STAGING_ENV_DIR || ".";
const qa = parseEnvFile(path.join(envRoot, ".env.e2e.local"));
assertLiveCredentials(qa);
assertStagingBaseUrl(qa.E2E_BASE_URL);
assertStagingSupabaseEnvironment(parseEnvFile(path.join(envRoot, ".env.staging")), true);
const web = new URL(STAGING_APP_URL).origin,
  db = "https://" + STAGING_PROJECT_REF + ".supabase.co";
const station = "8 Ball Pool",
  guest = "QA " + (cleanup ? process.env.F01_FIXTURE_RUN : run),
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
const expectedEntryHash = process.env.F01_EXPECT_ENTRY_SHA256;
if (expectedEntryHash) assert.match(expectedEntryHash, /^[a-f0-9]{64}$/);
let admitOneOperational = null;
let actorId;
let unexpectedWrites = 0;
const operationalIds = new Set();
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({
    baseURL: STAGING_APP_URL,
    timezoneId: "Asia/Calcutta",
    locale: "en-IN",
    serviceWorkers: "block"
  });
  await context.route("**/*", (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (![web, db].includes(url.origin)) return route.abort();
    if (["GET", "HEAD", "OPTIONS"].includes(req.method())) return route.continue();
    if (url.origin === db && req.method() === "POST") {
      if (
        ["/auth/v1/token", "/functions/v1/resolve-login-email"].includes(url.pathname) ||
        [
          "/rest/v1/rpc/read_tax_catalog",
          "/rest/v1/rpc/read_peer_view",
          "/rest/v1/rpc/read_combo_availability_recipes",
          "/rest/v1/rpc/load_analytics_summary",
          "/rest/v1/rpc/current_user_org_role",
          "/rest/v1/rpc/get_financial_mutation_result"
        ].includes(url.pathname)
      )
        return route.continue();
      const lease = admitOneOperational;
      if (!preflight && lease && url.pathname === "/rest/v1/rpc/" + lease.name) {
        admitOneOperational = null;
        try {
          const command = req.postDataJSON().payload;
          assert.equal(command.organization_id, org);
          assert.equal(command.entity_type, "session");
          assert(command.mutation_id && !operationalIds.has(command.mutation_id));
          if (lease.name === "start_session") {
            assert.equal(command.user_id, actorId);
            assert.equal(command.mutation_kind, "startSession");
            assert.equal(command.entity_id, command.payload.session.id);
            assert.equal(command.payload.session.stationId, "station-pool-8");
            assert.equal(command.payload.session.customerName, guest);
            assert.equal(command.payload.customer.name, guest);
            assert.deepEqual(command.payload.stockMovements ?? [], []);
            assert.deepEqual(command.payload.session.continuedFromSessionIds ?? [], []);
          } else if (lease.name === "save_live_session_details") {
            assert.equal(command.user_id, actorId);
            assert.equal(command.entity_id, lease.id);
            assert.equal(command.payload.sessionId, lease.id);
            assert.equal(command.payload.customerName, guest);
          } else {
            assert.equal(lease.name, "commit_session_rejection");
            assert.equal(command.entity_id, lease.id);
            assert.equal(command.payload.reason, "F01 staging QA cleanup: fixture closed before financial submission");
          }
          operationalIds.add(command.mutation_id);
          evidence("admitted owned operational command", {
            name: lease.name,
            mutation: command.mutation_id,
            session: command.entity_id
          });
          return route.continue();
        } catch {
          /* Block and retain evidence below. */
        }
      }
    }
    unexpectedWrites++;
    evidence("unexpected write blocked", { method: req.method(), path: url.pathname });
    return route.abort();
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
  actorId = identity.actorId;
  assert.equal(identity.restBase, db + "/rest/v1");
  const rows = (table, query) =>
    readRestRows(page, identity.restBase, identity.headers, table, { organization_id: "eq." + org, ...query });
  const owned = (table, select) => rows(table, { customer_name: "eq." + guest, select });
  assert.deepEqual(await rows("stations", { id: "eq.station-pool-8", select: "id,name,active" }), [
    { id: "station-pool-8", name: station, active: true }
  ]);
  const bills = () => owned("bills", "id,bill_number,status,total,amount_due,amount_paid");
  const sessions = () => owned("sessions", "id,status,close_disposition,closed_bill_id");
  assert.deepEqual(await bills(), []);
  if (cleanup) {
    const id = process.env.F01_UNBILLED_SESSION;
    assert.match(process.env.F01_FIXTURE_RUN || "", /^f01-[a-z0-9-]{6,50}$/);
    assert.match(id || "", /^session-[0-9a-f-]+$/);
    assert.deepEqual(await sessions(), [{ id, status: "active", close_disposition: null, closed_bill_id: null }]);
    await verifyBuild(page);
    admitOneOperational = { name: "commit_session_rejection", id };
    assert(
      await rejectSessionIfOpen(
        page,
        station,
        guest,
        "F01 staging QA cleanup: fixture closed before financial submission"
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
  if (preflight) await verifyBuild(page);
  if (!preflight && !cleanup) await execute({ page, rows, bills, sessions });
  assert.equal(unexpectedWrites, 0);
  console.log("PASS", preflight ? "read-only preflight" : "hosted acceptance", file);
} catch (error) {
  evidence("stopped", { error: String(error.message).slice(0, 1200) });
  throw error;
} finally {
  fs.closeSync(fd);
  await browser.close();
}

async function verifyBuild(page) {
  const directory = process.env.F01_DIST || "dist";
  const entry = await page.locator('script[type="module"]').getAttribute("src");
  assert.equal(new URL(entry, web).origin, web);
  assert(fs.readFileSync(path.join(directory, "index.html"), "utf8").includes('src="' + entry + '"'));
  const files = fs.readdirSync(path.join(directory, "assets")).filter((name) => name.endsWith(".js"));
  assert(files.length > 0);
  const hashes = {};
  const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(directory, "assets", file));
    const response = await page.request.get(web + "/assets/" + file, { maxRedirects: 0 });
    assert.equal(response.status(), 200);
    assert.equal(hash(await response.body()), hash(bytes));
    hashes[file] = hash(bytes);
  }
  if (expectedEntryHash) assert.equal(hashes[path.basename(entry)], expectedEntryHash);
  evidence("verified hosted JavaScript", { entry, hashes });
}

async function execute({ page, rows, bills, sessions }) {
  await verifyBuild(page);
  const card = stationCard(page, station),
    src = () => page.getByRole("dialog", { name: "Start New Session", exact: true });
  const rpc = (name) => db + "/rest/v1/rpc/" + name;
  let armed = null;
  let blockedCount = 0;
  const seen = new Set();
  // Default-deny any unexpected checkout or financial adjustment throughout selection and issuance.
  await page.route("**/rest/v1/rpc/commit_*", async (route) => {
    const req = route.request(),
      name = new URL(req.url()).pathname.split("/").pop();
    if (
      ![
        "commit_checkout_bill_v2",
        "commit_checkout_bill",
        "commit_financial_adjustment",
        "commit_financial_adjustment_v2"
      ].includes(name)
    )
      return route.fallback();
    if (req.method() === "OPTIONS") return route.fallback();
    const current = armed;
    armed = null;
    try {
      assert(current);
      assert.equal(req.url(), rpc("commit_checkout_bill_v2"));
      const outer = req.postDataJSON().payload,
        p = outer.payload;
      assert.equal(outer.organization_id, org);
      assert.equal(outer.entity_id, current.id);
      assert.equal(outer.entity_type, "session");
      assert.equal(outer.mutation_kind, "commitCheckoutBill");
      assert.deepEqual(p.inventory_updates, []);
      assert.deepEqual(p.inventory_expectations, []);
      assert.deepEqual(p.customer_tab_updates, []);
      assert.deepEqual(
        p.session_updates.map((row) => row.id),
        [current.id]
      );
      assert.equal(p.primary_bill.customerName, guest);
      assert.equal(p.mode, "session");
      assert.equal(p.primary_bill.paymentMode, current.defer ? "deferred" : "cash");
      assert.deepEqual(p.source_session_ids, [current.id]);
      assert.deepEqual(p.source_customer_tab_ids, []);
      assert(p.primary_bill.total > 0);
      assert.equal(p.stock_movements.length, 0);
      assert.deepEqual(p.settlement_expectations.map((row) => row.billId).sort(), current.selectedIds);
      assert.deepEqual(
        p.payments
          .filter((row) => row.billId !== p.primary_bill.id)
          .map((row) => row.billId)
          .sort(),
        current.selectedIds
      );
      assert.deepEqual(
        p.bill_updates
          .filter((row) => row.id !== p.primary_bill.id)
          .map((row) => row.id)
          .sort(),
        current.selectedIds
      );
      assert(!seen.has(outer.mutation_id));
      seen.add(outer.mutation_id);
      evidence("submitting owned checkout once", {
        mutation: outer.mutation_id,
        bill: p.primary_bill.id,
        selected: current.selectedIds,
        session: current.id
      });
    } catch {
      blockedCount++;
      evidence("unexpected financial command blocked", { name });
      return route.abort();
    }
    return route.continue();
  });
  const paidIds = [],
    source = [],
    commits = [];
  const payments = async (ids) =>
    ids.length
      ? rows("payments", {
          bill_id: "in.(" + ids.join(",") + ")",
          select: "id,bill_id,related_checkout_bill_id,amount,mode",
          order: "id.asc"
        })
      : [];
  const snapshot = async () => {
    const b = (await bills()).sort((a, b) => a.id.localeCompare(b.id));
    return { bills: b, payments: await payments(b.map((x) => x.id)), sessions: await sessions() };
  };
  try {
    for (let i = 0; i < 5; i++) {
      await page.reload();
      await expect(card).toContainText("Available", { timeout: 30000 });
      await waitForSynced(page);
      const before = await bills(),
        pending = before.filter((b) => b.status === "pending");
      assert.equal(pending.length, [0, 1, 2, 3, 1][i]);
      if (i > 0) {
        const printNotice = page.getByRole("dialog", { name: /^Saved bill / });
        if (await printNotice.isVisible()) await button(printNotice, "Close").click();
      }
      await button(card, "Start").click();
      await src().getByLabel("Customer Name", { exact: true }).fill(guest);
      const mode = src().getByLabel("Play Mode", { exact: true });
      if (await mode.count()) await mode.selectOption("group");
      admitOneOperational = { name: "start_session" };
      await button(src(), "Start Session").click();
      if (pending.length) {
        const warning = page.getByRole("dialog", { name: "Outstanding Pending Bills", exact: true });
        await expect(warning).toContainText(guest);
        await button(warning, "Continue Anyway").click();
      }
      await expect(card).toContainText(guest, { timeout: 30000 });
      await waitForSynced(page);
      const own = await sessions(),
        active = own.filter((s) => s.status === "active");
      assert.equal(active.length, 1);
      evidence("owned session", { i, session: active[0].id });
      const manage = await openManagedSession(page, station);
      await button(manage, "Edit Customer Details").click();
      await expect(manage.getByLabel("Customer Name", { exact: true })).toHaveValue(guest);
      const start = await browserDateTimeLocal(page, -10);
      await manage.getByLabel("Session Start Time", { exact: true }).fill(start);
      admitOneOperational = { name: "save_live_session_details", id: active[0].id };
      const [save] = await Promise.all([
        page.waitForResponse((r) => r.url() === rpc("save_live_session_details") && r.request().method() === "POST"),
        button(manage, "Save Session Details").click()
      ]);
      assert.equal(save.status(), 200);
      await waitForSynced(page);
      await button(manage, "Proceed to Checkout").click();
      const dialog = page.getByRole("dialog", { name: "Close Session Bill", exact: true });
      await expect(dialog.getByLabel("Session Start Time", { exact: true })).toHaveValue(start);
      await dialog.getByLabel("Session End Time", { exact: true }).fill(await browserDateTimeLocal(page, -1));
      const defer = i < 3,
        chosen = i === 3 ? [source[0], source[2]] : i === 4 ? [source[1]] : [];
      const selectedIds = chosen.map((b) => b.id).sort();
      const list = dialog.locator(".previous-dues-panel"),
        boxes = list.getByRole("checkbox");
      const unchanged = await snapshot();
      await expect(boxes).toHaveCount(pending.length);
      if (pending.length) {
        await expect(list.locator("input:checked")).toHaveCount(pending.length);
        for (const b of pending)
          await expect(list.getByRole("checkbox", { name: new RegExp(b.bill_number) })).toBeChecked();
        await button(list, "Deselect all").click();
        if (i === 4) await button(list, "Select all").click();
        else for (const b of chosen) await list.getByRole("checkbox", { name: new RegExp(b.bill_number) }).check();
        await expect(list.locator("input:checked")).toHaveCount(chosen.length);
        assert.deepEqual(await snapshot(), unchanged);
      }
      if (defer)
        await dialog
          .getByText("Payment Mode", { exact: true })
          .locator("xpath=ancestor::label")
          .locator("select")
          .selectOption("deferred");
      armed = { id: active[0].id, defer, selectedIds };
      const readCopies = () =>
        page.evaluate(() =>
          Object.keys(localStorage)
            .filter((key) => key.startsWith("bp-receipt-outbox-v1:"))
            .map((key) => JSON.parse(localStorage.getItem(key)).document)
            .map(({ billId, billNumber, copy, html }) => ({ billId, billNumber, copy, html }))
        );
      const copiesBefore = new Set((await readCopies()).map((d) => d.billId + "/" + d.copy));
      const began = performance.now();
      const [issued] = await Promise.all([
        page.waitForResponse((r) => r.url() === rpc("commit_checkout_bill_v2") && r.request().method() === "POST"),
        button(dialog, "Issue Bill").click()
      ]);
      assert.equal(issued.status(), 200);
      const acknowledged = performance.now();
      const ack = await issued.json();
      assert(ack.bill_id && ack.event_id);
      commits.push(ack.bill_id);
      await expect(dialog).toHaveCount(0, { timeout: 25000 });
      const releasedAt = performance.now();
      const expectedCopies = [
        ack.bill_id + "/CUSTOMER",
        ...(defer ? [] : [ack.bill_id + "/VENUE"]),
        ...selectedIds.map((id) => id + "/VENUE")
      ].sort();
      await expect
        .poll(
          async () =>
            (await readCopies())
              .map((d) => d.billId + "/" + d.copy)
              .filter((k) => !copiesBefore.has(k))
              .sort(),
          { timeout: 25000, message: "Confirmed checkout must queue exactly its eligible receipt copies" }
        )
        .toEqual(expectedCopies);
      const newBillVenue = (await readCopies()).find((d) => d.billId === ack.bill_id && d.copy === "VENUE");
      for (const older of chosen) assert(newBillVenue?.html.includes(older.bill_number));
      evidence("validated linked receipt outbox", {
        i,
        copies: expectedCopies,
        actorAckMs: Math.round(acknowledged - began),
        dismissAfterAckMs: Math.round(releasedAt - acknowledged),
        copiesReadyAfterAckMs: Math.round(performance.now() - acknowledged),
        selectedIds,
        serverMs: ack.server_duration_ms
      });
      await page.reload();
      await expect(card).toContainText("Available", { timeout: 30000 });
      await waitForSynced(page);
      const result = await snapshot();
      evidence("postcommit canonical rows", { i, ...result });
      const fresh = result.bills.find((b) => b.id === ack.bill_id);
      assert(fresh);
      assert.equal(result.bills.length, before.length + 1);
      assert.equal(fresh.status, defer ? "pending" : "issued");
      assert.equal(Number(fresh.amount_paid), defer ? 0 : Number(fresh.total));
      if (defer) source.push(fresh);
      const currentPay = result.payments.filter((p) => p.bill_id === fresh.id);
      assert.equal(currentPay.length, defer ? 0 : 1);
      if (!defer) assert.equal(Number(currentPay[0].amount), Number(fresh.total));
      const linked = result.payments.filter((p) => p.related_checkout_bill_id === fresh.id);
      assert.deepEqual(linked.map((p) => p.bill_id).sort(), selectedIds);
      for (const old of before) {
        const row = result.bills.find((b) => b.id === old.id);
        assert(row);
        if (selectedIds.includes(old.id)) {
          assert.equal(row.status, "issued");
          assert.equal(Number(row.amount_due), 0);
          assert.equal(Number(linked.find((p) => p.bill_id === old.id).amount), Number(old.amount_due));
        } else assert.deepEqual(row, old);
      }
      paidIds.push(...selectedIds);
    }
    const final = await snapshot();
    assert.equal(final.sessions.length, 5);
    assert(final.sessions.every((s) => s.close_disposition === "billed" && commits.includes(s.closed_bill_id)));
    assert.equal(new Set(commits).size, 5);
    assert.equal(paidIds.length, 3);
    assert(final.bills.every((b) => Number(b.amount_due) === 0));
    assert.equal(seen.size, 5);
    assert.equal(blockedCount, 0);
    evidence("postflight passed", { issued: commits, oldBillsPaid: paidIds, sessionsClosed: 5, outstanding: 0 });
  } finally {
    armed = null;
    evidence("final fixture inventory", await snapshot());
  }
}

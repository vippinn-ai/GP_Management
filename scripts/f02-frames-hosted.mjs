// Hosted F02 acceptance. Every write is admitted once and scoped to a unique synthetic fixture.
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
  stationCard,
  waitForSynced
} from "../tests/e2e/staging/support/app.ts";
const run = process.env.F02_RUN_ID;
assert.match(run || "", /^f02-[a-z0-9-]{6,50}$/);
const preflight = process.argv[2] === "--preflight";
assert(preflight || process.argv[2] === "--execute");
const envRoot = process.env.F02_STAGING_ENV_DIR || "../../..";
const qa = parseEnvFile(path.join(envRoot, ".env.e2e.local"));
assertLiveCredentials(qa);
assertStagingBaseUrl(qa.E2E_BASE_URL);
assertStagingSupabaseEnvironment(parseEnvFile(path.join(envRoot, ".env.staging")), true);
const web = new URL(STAGING_APP_URL).origin,
  db = "https://" + STAGING_PROJECT_REF + ".supabase.co",
  org = "org-primary",
  station = "8 Ball Pool",
  guest = "QA " + run;
const dir = path.join("test-artifacts", run);
fs.mkdirSync(dir, { recursive: true });
const fd = fs.openSync(path.join(dir, preflight ? "preflight.jsonl" : "hosted.jsonl"), "wx");
const evidence = (step, detail = {}) =>
  fs.writeSync(fd, JSON.stringify({ at: new Date().toISOString(), step, ...detail }) + "\n");
const button = (region, name) => region.getByRole("button", { name, exact: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({
    baseURL: STAGING_APP_URL,
    serviceWorkers: "block",
    timezoneId: "Asia/Calcutta",
    locale: "en-IN",
    viewport: { width: 1280, height: 1000 }
  });
  // No printer is connected: exercise actual unavailable fallback, never dispatch physical paper.
  await context.route("**/*", (r) =>
    [web, db].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort()
  );
  if (preflight)
    await context.route("**/*", (r) => {
      const q = r.request(),
        u = new URL(q.url());
      const read =
        ["GET", "HEAD", "OPTIONS"].includes(q.method()) ||
        (u.origin === db &&
          q.method() === "POST" &&
          (["/auth/v1/token", "/functions/v1/resolve-login-email"].includes(u.pathname) ||
            /^\/rest\/v1\/rpc\/(get_|read_|current_user_)/.test(u.pathname)));
      return read ? r.fallback() : r.abort();
    });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const requests = [];
  captureAuthenticatedRestRequests(page, requests);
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
  const sessions = () =>
    owned(
      "sessions",
      preflight
        ? "id,status,started_at,closed_bill_id,updated_at"
        : "id,status,started_at,frame_state,closed_bill_id,updated_at"
    );
  const bills = () => owned("bills", "id,bill_number,status,total,amount_paid,amount_due");
  assert.deepEqual(await sessions(), []);
  assert.deepEqual(await bills(), []);
  const stations = await rows("stations", {
    name: "eq." + station,
    select: "id,name,mode,active,ltp_enabled,raw_data"
  });
  assert.equal(stations.length, 1);
  const initialStation = stations[0];
  assert.equal(initialStation.mode, "timed");
  assert.equal(initialStation.active, true);
  await expect(stationCard(page, station)).toContainText("Available");
  evidence("authenticated staging admission", {
    guest,
    stationId: initialStation.id,
    station,
    frameEnabled: initialStation.raw_data?.frameBreakEnabled === true
  });
  if (preflight) {
    console.log("PASS F02 read-only preflight", dir);
  } else {
    const dist = process.env.F02_DIST;
    assert(dist, "Exact F02 staging distribution required");
    const files = [
      "index.html",
      "favicon.png",
      ...fs.readdirSync(path.join(dist, "assets")).map((f) => "assets/" + f)
    ].sort();
    const digests = {};
    for (const f of files) {
      const expected = fs.readFileSync(path.join(dist, f));
      const served = await page.request.get(web + "/" + (f === "index.html" ? "" : f), { maxRedirects: 0 });
      assert.equal(served.status(), 200);
      const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
      assert.equal(sha(await served.body()), sha(expected), f);
      digests[f] = sha(expected);
    }
    assert(
      files
        .filter((f) => f.endsWith(".js"))
        .some((f) => fs.readFileSync(path.join(dist, f), "utf8").includes("Player settlement slip"))
    );
    evidence("exact candidate bytes verified", { digests });
    let armed = null,
      sessionId,
      stationChanged = false,
      checkoutAttempted = false;
    const seen = new Set();
    const wire = (r) => new URL(r.url()).pathname.split("/").pop();
    await page.route("**/rest/v1/*", (r) =>
      ["GET", "HEAD", "OPTIONS"].includes(r.request().method()) ? r.fallback() : r.abort()
    );
    await page.route("**/rest/v1/rpc/**", async (route) => {
      const r = route.request(),
        name = wire(r);
      if (r.method() !== "POST" || /^(get_|read_|current_user_)/.test(name)) return route.fallback();
      const p = r.postDataJSON().payload,
        expected = armed;
      armed = null;
      try {
        assert(expected);
        assert.equal(name, expected.name);
        assert.equal(p.organization_id, org);
        assert(p.mutation_id && !seen.has(p.mutation_id));
        seen.add(p.mutation_id);
        if (name === "commit_admin_data_change") {
          assert.equal(p.payload.stations.length, 1);
          const s = p.payload.stations[0];
          assert.equal(s.id, initialStation.id);
          assert.equal(s.name, initialStation.name);
          assert.equal(s.mode, initialStation.mode);
          assert.equal(s.active, initialStation.active);
          assert.equal(s.ltpEnabled, initialStation.ltp_enabled);
          assert.equal(s.frameBreakEnabled, expected.enabled);
          for (const [key, value] of Object.entries(p.payload))
            if (key !== "stations" && Array.isArray(value)) assert.equal(value.length, 0, key);
          assert(!p.payload.businessProfile);
        } else if (name === "start_session") {
          assert.equal(p.payload.session.customerName, guest);
          assert.equal(p.payload.session.stationId, initialStation.id);
          assert.equal(p.payload.session.playMode, "group");
        } else if (name === "commit_session_frame") {
          assert.equal(p.payload.sessionId, sessionId);
          assert.equal(p.payload.action, expected.action);
          if (expected.action === "save") {
            assert.equal(p.payload.loser, expected.loser);
            assert.equal(p.payload.durationMinutes, expected.minutes);
          }
        } else if (name === "resume_session") assert.equal(p.payload.sessionId, sessionId);
        else if (name === "commit_checkout_bill_v2") {
          assert.deepEqual(p.payload.source_session_ids, [sessionId]);
          assert.deepEqual(p.payload.source_customer_tab_ids, []);
          assert.equal(p.payload.primary_bill.customerName, guest);
          assert.equal(p.payload.primary_bill.paymentMode, "cash");
          assert.deepEqual(p.payload.settlement_expectations, []);
          assert.equal(p.payload.payments.length, 1);
          assert.equal(p.payload.payments[0].billId, p.payload.primary_bill.id);
          assert.equal(p.payload.payments[0].amount, p.payload.primary_bill.total);
          assert(p.payload.primary_bill.total > 0);
          checkoutAttempted = true;
        } else assert.fail("Unexpected command");
        evidence("admitted one command", { name, id: p.mutation_id, action: expected.action });
      } catch (error) {
        evidence("blocked command", { name, error: error.message });
        return route.abort();
      }
      return route.continue();
    });
    async function action(expected, perform) {
      armed = expected;
      const [response] = await Promise.all([
        page.waitForResponse((r) => wire(r) === expected.name && r.request().method() === "POST", { timeout: 45000 }),
        perform()
      ]);
      assert.equal(response.status(), 200, expected.name + " " + (await response.text()));
      await waitForSynced(page);
      return response.json();
    }
    async function stationSetting(enabled) {
      await button(page, "Settings").click();
      const row = page.getByRole("row").filter({ has: page.getByRole("cell", { name: station, exact: true }) });
      await button(row, "Edit").click();
      const dialog = page.getByRole("dialog", { name: "Edit Station - " + station, exact: true });
      await dialog.getByLabel("Snooker/pool frame breaks", { exact: true }).setChecked(enabled);
      await action({ name: "commit_admin_data_change", enabled }, () => button(dialog, "Update Station").click());
      await expect(dialog).toBeHidden();
      await button(page, "Live Dashboard").click();
      const [persisted] = await rows("stations", { id: "eq." + initialStation.id, select: "raw_data" });
      assert.equal(persisted.raw_data.frameBreakEnabled, enabled);
    }
    try {
      if (initialStation.raw_data?.frameBreakEnabled !== true) {
        await stationSetting(true);
        stationChanged = true;
        evidence("station capability enabled", { stationId: initialStation.id });
      }
      armed = { name: "start_session" };
      await startSession(page, station, guest);
      const [s] = await sessions();
      assert(s);
      sessionId = s.id;
      assert.equal(s.status, "active");
      evidence("owned session", { sessionId });
      let manage = await openManagedSession(page, station);
      await manage.getByLabel("Two or more players are playing").check();
      await action({ name: "commit_session_frame", action: "begin" }, () => button(manage, "Frame break").click());
      let editor = page.getByRole("dialog", { name: "Frame break", exact: true });
      await expect(editor.getByLabel("Frame duration (minutes)")).toBeVisible();
      await button(editor, "Cancel").click();
      const [pending] = await sessions();
      assert.equal(pending.status, "paused");
      assert(pending.frame_state.pending);
      assert.deepEqual(await bills(), []);
      evidence("cancel remains pending and paused", {
        sessionId,
        measuredMinutes: pending.frame_state.pending.measuredMinutes
      });
      await page.reload();
      await waitForSynced(page);
      manage = await openManagedSession(page, station);
      await button(manage, "Finish pending frame").click();
      editor = page.getByRole("dialog", { name: "Frame break", exact: true });
      await editor.getByLabel("Losing player").fill("Player B");
      await editor.getByLabel("Frame duration (minutes)").fill("10.25");
      await action({ name: "commit_session_frame", action: "save", loser: "Player B", minutes: 10.25 }, () =>
        button(editor, "Save frame").click()
      );
      await expect(editor).toBeHidden();
      await action({ name: "resume_session" }, () => manage.getByRole("button", { name: /> Resume Session/ }).click());
      // Real elapsed time, no clock manipulation. Ensure the ordinary venue charge is nonzero.
      await page.waitForTimeout(45000);
      await manage.getByLabel("Two or more players are playing").check();
      await action({ name: "commit_session_frame", action: "begin" }, () => button(manage, "Frame break").click());
      await editor.getByLabel("Losing player").fill("Player C");
      await editor.getByLabel("Frame duration (minutes)").fill("7.5");
      await action({ name: "commit_session_frame", action: "save", loser: "Player C", minutes: 7.5 }, () =>
        button(editor, "Save frame").click()
      );
      await expect(editor).toBeHidden();
      const [paused] = await sessions();
      assert.equal(paused.status, "paused");
      assert.equal(paused.frame_state.frames.length, 2);
      assert(!paused.frame_state.pending);
      assert.deepEqual(await bills(), []);
      const frames = paused.frame_state.frames;
      for (const f of frames)
        assert.equal(f.amount, Math.round(((f.durationMinutes * f.hourlyRate) / 60 + Number.EPSILON) * 100) / 100);
      const pauseRows = await rows("session_pause_logs", {
        session_id: "eq." + sessionId,
        select: "paused_at,resumed_at"
      });
      const actualMinutes =
        (Date.parse(frames[1].endedAt) -
          Date.parse(paused.started_at) -
          pauseRows.reduce((n, p) => n + (p.resumed_at ? Date.parse(p.resumed_at) - Date.parse(p.paused_at) : 0), 0)) /
        60000;
      const expectedGame = (actualMinutes * frames[0].hourlyRate) / 60;
      await button(manage, "Print frames").click();
      const popup = page.getByRole("dialog", { name: "Frame slip", exact: true });
      await expect(popup).toBeVisible({ timeout: 30000 });
      const article = popup.getByRole("article", { name: "Player settlement slip" });
      await expect(
        page.getByText("Printer unavailable or slip not sent. You may try again.", { exact: true })
      ).toBeVisible();
      const cells = await article
        .locator("tbody tr")
        .evaluateAll((rows) => rows.map((r) => Array.from(r.children, (c) => c.textContent)));
      assert.deepEqual(
        cells,
        frames.map((f, index) => {
          // Independent integer-paise oracle; do not use the UI's allocation helper.
          const before = frames.slice(0,index).reduce((n,entry)=>n+Math.round(entry.amount*100),0);
          const after = before + Math.round(f.amount*100);
          const settle = Math.floor((after+50)/100)-Math.floor((before+50)/100);
          return [f.loser, Number(f.durationMinutes.toFixed(6)) + " min", "₹" + f.amount.toFixed(2), "₹"+settle];
        })
      );
      const calculatedPaise=frames.reduce((n,f)=>n+Math.round(f.amount*100),0);
      await expect(article.locator("tfoot").locator("th,td")).toHaveText(["Combined",Number(frames.reduce((n,f)=>n+f.durationMinutes,0).toFixed(6))+" min","₹"+(calculatedPaise/100).toFixed(2),"₹"+Math.floor((calculatedPaise+50)/100)]);
      assert.equal(await article.locator("header,footer,img,svg").count(), 0);
      await article.screenshot({ path: path.join(dir, "player-slip.png") });
      await popup.screenshot({ path: path.join(dir, "frame-slip-popup.png") });
      evidence("plain no-printer popup verified", { cells, actualMinutes, expectedGame });
      await popup.getByRole("button", { name: "Close", exact: true }).click();
      await button(manage, "Proceed to Checkout").click();
      const checkout = page.getByRole("dialog", { name: "Close Session Bill", exact: true });
      const issued = await action({ name: "commit_checkout_bill_v2" }, () => button(checkout, "Issue Bill").click());
      assert(issued.bill_id);
      await expect(checkout).toBeHidden({ timeout: 45000 });
      await page.reload();
      await waitForSynced(page);
      const [bill] = await bills();
      assert.equal(bill.id, issued.bill_id);
      assert.equal(bill.status, "issued");
      assert.equal(Number(bill.amount_due), 0);
      const lines = await rows("bill_lines", {
        bill_id: "eq." + bill.id,
        select: "type,quantity,unit_price,total,linked_session_id"
      });
      assert.equal(lines.length, 1);
      assert.equal(lines[0].type, "session_charge");
      assert.equal(lines[0].linked_session_id, sessionId);
      assert(Math.abs(Number(lines[0].total) - expectedGame) < 0.02);
      assert(Math.abs(Number(lines[0].total) - frames.reduce((n, f) => n + f.amount, 0)) > 1);
      const payments = await rows("payments", { bill_id: "eq." + bill.id, select: "id,amount" });
      assert.equal(payments.length, 1);
      assert.equal(Number(payments[0].amount), Number(bill.total));
      const [closed] = await sessions();
      assert.equal(closed.status, "closed");
      assert.equal(closed.closed_bill_id, bill.id);
      assert.deepEqual(closed.frame_state.frames, frames);
      evidence("postflight passed", {
        sessionId,
        bill,
        lines,
        payments: payments.length,
        frames: frames.map((f) => ({ loser: f.loser, minutes: f.durationMinutes, amount: f.amount })),
        actualMinutes,
        expectedGame
      });
      if (stationChanged) {
        await stationSetting(false);
        stationChanged = false;
        evidence("station capability restored", { stationId: initialStation.id });
      }
      console.log("PASS F02 hosted acceptance", dir);
    } finally {
      evidence("final fixture state", {
        sessions: await sessions(),
        bills: await bills(),
        stationChanged,
        checkoutAttempted
      });
      if (stationChanged) console.error("Station capability restoration remains required after reconciliation.");
    }
  }
} catch (error) {
  evidence("stopped", { error: String(error.message).slice(0, 1200) });
  throw error;
} finally {
  fs.closeSync(fd);
  await browser.close();
}

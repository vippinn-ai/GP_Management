// Run from the candidate root. All backend traffic terminates at Playwright fixtures.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, firefox, webkit, expect } from "@playwright/test";
import { createServer } from "vite";

const backend = "http://127.0.0.1:19713";
const actor = "65f023fc-04ee-4227-bffe-9ff57448cfeb";
const profile = { id: actor, name: "QA Cashier", username: "qa", role: "admin", active: true };
const org = "org-primary";
const billNumber = "F13-QUIET-FINAL";
const flags = [
  "NORMALIZED_BOOTSTRAP",
  "NORMALIZED_CUSTOMER_SEARCH_READS",
  "NORMALIZED_LIVE_READS",
  "NORMALIZED_REPORT_READS",
  "INVENTORY_REPORT_READS",
  "NORMALIZED_BILL_HISTORY_READS",
  "NORMALIZED_REALTIME",
  "RPC_OPERATIONAL_WRITES",
  "RPC_FINANCIAL_WRITES",
  "FINANCIAL_RPC_V2",
  "ANALYTICS_SUMMARY_READS",
  "NORMALIZED_PEER_RECOVERY"
];
const configuration = Object.fromEntries(flags.map((flag) => ["VITE_BACKEND_" + flag, "true"]));
Object.assign(process.env, configuration, { VITE_SUPABASE_URL: backend, VITE_SUPABASE_ANON_KEY: "fixture-only" });
const server = await createServer({
  envDir: false,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0, hmr: false }
});
const now = new Date().toISOString();
const started = new Date(Date.now() - 12 * 60_000).toISOString();
const writerCase = process.env.F13_TEST_WRITER === "yes";
let committedResult,
  commandCount = 0,
  hydrationFaults = 0;
const rows = {
  organizations: [{ id: org, name: "F13 QA", business_profile: {} }],
  profiles: [profile],
  app_state: [{ id: "primary", version: 1, updated_at: now }],
  pricing_rules: [
    {
      id: "quiet-rate",
      station_id: "quiet-station",
      label: "All day",
      start_minute: 0,
      end_minute: 1440,
      hourly_rate: 120,
      raw_data: {}
    }
  ],
  stations: [{ id: "quiet-station", name: "Quiet station", active: true, mode: "timed", raw_data: {} }],
  sessions: [
    {
      id: "quiet-session",
      station_id: "quiet-station",
      station_name_snapshot: "Quiet station",
      mode: "timed",
      status: "active",
      started_at: started,
      created_at: started,
      updated_at: started,
      pricing_snapshot: [
        {
          id: "quiet-rate",
          stationId: "quiet-station",
          label: "All day",
          startMinute: 0,
          endMinute: 1440,
          hourlyRate: 120
        }
      ],
      customer_name: "Final guest",
      raw_data: {}
    }
  ],
  bills: []
};
const bill = {
  id: "bill-final",
  organization_id: org,
  customer_name: "Quiet final guest",
  bill_number: billNumber,
  status: "issued",
  created_at_source: now,
  issued_at: now,
  issued_by_user_id: actor,
  amount_paid: 10,
  amount_due: 0,
  total: 10,
  subtotal: 10,
  payment_mode: "cash",
  raw_data: {}
};
const token =
  [
    { alg: "HS256", typ: "JWT" },
    { sub: actor, exp: Math.floor(Date.now() / 1000) + 3600, role: "authenticated" }
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".") + ".fixture";
const session = {
  access_token: token,
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  refresh_token: "fixture-refresh",
  user: { id: actor, aud: "authenticated", role: "authenticated", email: "qa@example.test" }
};
const count = Number(process.env.F13_TEST_SCREENS || 2);
assert.ok([2, 5, 6].includes(count));
const browsers = [];
let releaseDetail;
const detailGate = new Promise((resolve) => { releaseDetail = resolve; });
let detailDescription = "Fixture receipt line from the detail RPC";
let detailDigest = "e".repeat(64);
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const engine = process.env.F13_TEST_ENGINE || "chromium";
  const engines = engine === "mixed" ? ["chromium", "firefox", "webkit"] : [engine];
  for (const name of engines) {
    assert.ok(["chromium", "firefox", "webkit"].includes(name));
    browsers.push(await { chromium, firefox, webkit }[name].launch({
      executablePath: name === "chromium" && existsSync(chrome) ? chrome : undefined
    }));
  }
  const observers = await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const context = await browsers[index % browsers.length].newContext();
      await context.addInitScript(
        ({ session }) => {
          if (window.top === window) localStorage.setItem("sb-127-auth-token", JSON.stringify(session));
        },
        { session }
      );
      const page = await context.newPage();
      const state = {
        errors: [],
        joins: 0,
        billReads: 0,
        detailReads: 0,
        floorReads: 0,
        register: writerCase ? index % 2 === 1 : index % 2 === 0,
        writer: writerCase && index === 0,
        page
      };
      page.on("pageerror", (e) => state.errors.push(e.message));
      await page.routeWebSocket(/\/realtime\/v1\/websocket/, (socket) => {
        socket.onMessage((raw) => {
          const [join, ref, topic, event, payload] = JSON.parse(String(raw));
          if (event === "phx_join") state.joins++;
          socket.send(
            JSON.stringify([
              join,
              ref,
              topic,
              "phx_reply",
              {
                status: "ok",
                response: {
                  postgres_changes: (payload?.config?.postgres_changes || []).map((row, i) => ({ ...row, id: i + 1 }))
                }
              }
            ])
          );
        });
      });
      await context.route("**/*", async (route) => {
        const request = route.request(),
          url = new URL(request.url());
        if (url.origin === origin) return route.continue();
        if (url.origin !== backend) return route.abort();
        const table = url.pathname.split("/").pop();
        if (table === "read_peer_register_list")
          state.billReads++;
        let result = rows[table] || [];
        if (url.pathname.includes("/rpc/")) {
          if (writerCase && state.writer && table === "commit_checkout_bill_v2") {
            const command = request.postDataJSON().payload,
              payload = command.payload;
            assert.equal(++commandCount, 1);
            assert.equal(command.organization_id, org);
            assert.deepEqual(payload.source_session_ids, ["quiet-session"]);
            const canonical = { ...payload.primary_bill, billNumber, issuedByUserId: actor };
            assert.ok(canonical.total > 0 && payload.payments.length === 1);
            const payments = payload.payments.map((p) => ({ ...p, receivedByUserId: actor }));
            committedResult = {
              canonical_bill: canonical,
              canonical_payments: payments,
              mutation_id: command.mutation_id,
              organization_id: org,
              entity_type: command.entity_type,
              entity_id: command.entity_id,
              changed_rows: {
                bills: [canonical.id],
                payments: payments.map((p) => p.id),
                sessions: payload.source_session_ids
              },
              bill_id: canonical.id,
              bill_number: billNumber,
              event_id: "quiet-event"
            };
            rows.bills.push({
              ...bill,
              id: canonical.id,
              total: canonical.total,
              amount_paid: canonical.total,
              raw_data: canonical
            });
            Object.assign(rows.sessions[0], {
              status: "closed",
              closed_bill_id: canonical.id,
              close_disposition: "billed",
              ended_at: now
            });
            return route.fulfill({ json: committedResult });
          }
          assert.match(table, /^(read_|get_|current_user_)/);
          if (table === "get_financial_mutation_result") return route.fulfill({ json: committedResult });
          if (table === "read_peer_register_list") {
            const { p_org, p_digest } = request.postDataJSON();
            assert.equal(p_org, org);
            const digest = (rows.bills.length ? "b" : "a").repeat(64);
            // List rows deliberately have no receipt lines or payment records.
            const billRows = rows.bills.map(({ id, bill_number, status, issued_at, created_at_source, customer_name, total, amount_due, amount_paid, payment_mode }) =>
              ({ id, bill_number, status, issued_at, created_at_source, customer_name, total, amount_due, amount_paid, payment_mode, raw_data: {} }));
            result = { digest, projection: p_digest === digest ? null : { billRows, paymentRows: [], hasMore: false } };
          } else if (table === "read_peer_bill_detail") {
            const { p_org, p_bill_id, p_digest } = request.postDataJSON();
            assert.equal(p_org, org);
            const full = rows.bills.find((record) => record.id === p_bill_id);
            assert.ok(full);
            state.detailReads++;
            await detailGate;
            const digest = detailDigest;
            result = { digest, projection: p_digest === digest ? null : {
              billRows: [full], relatedBillRows: [], billDiscountRows: [], lineDiscountRows: [], paymentRows: [],
              lineRows: [{ id: "fixture-detail-line", bill_id: full.id, type: "inventory_item", description: detailDescription,
                quantity: 1, unit_price: full.total, subtotal: full.total, discount_amount: 0, total: full.total, raw_data: {} }]
            } };
          } else if (table === "read_peer_view") {
            const q = request.postDataJSON(),
              register = q.p_view === "register";
            const digest = (
              register ? (rows.bills.length ? "b" : "a") : rows.sessions[0].status === "active" ? "c" : "d"
            ).repeat(64);
            if (!register) state.floorReads++;
            const projection = register
              ? {
                  billRows: rows.bills,
                  relatedBillRows: [],
                  lineRows: [],
                  billDiscountRows: [],
                  lineDiscountRows: [],
                  paymentRows: []
                }
              : {
                  sessions: rows.sessions,
                  customerTabs: [],
                  sessionItems: [],
                  sessionPauseLogs: [],
                  sessionComboApplications: [],
                  customerTabItems: [],
                  customerTabComboApplications: []
                };
            result = { digest, projection: q.p_digest === digest ? null : projection };
          } else result = table === "read_tax_catalog" ? { revision: 0, categories: [], assignments: {} } : [];
        } else {
          assert.equal(request.method(), "GET");
          if (
            state.writer &&
            table === "bills" &&
            committedResult &&
            url.searchParams.get("id")?.includes(committedResult.bill_id)
          ) {
            hydrationFaults++;
            return route.fulfill({ status: 503, json: { message: "Postcommit hydration unavailable" } });
          }
          for (const [key, v] of url.searchParams)
            if (v.startsWith("eq.") && key !== "active")
              result = result.filter((row) => !(key in row) || String(row[key]) === v.slice(3));
          if (request.headers().accept?.includes("vnd.pgrst.object")) result = result[0] ?? null;
        }
        return route.fulfill({
          json: result,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-expose-headers": "content-range",
            "content-range": Array.isArray(result) ? "*/" + result.length : "0-0/1"
          }
        });
      });
      await page.goto(origin);
      if (process.env.F13_TEST_DEBUG) {
        await page.waitForTimeout(2000);
        console.log(await page.locator("body").innerText(), state.errors, state.billReads);
      }
      await expect(page.getByRole("heading", { name: "Live Dashboard", exact: true })).toBeVisible({ timeout: 15000 });
      if (state.register) {
        await page.getByRole("button", { name: "Bill Register", exact: true }).click();
        await expect(page.getByText("Normalized history active", { exact: true })).toBeVisible();
        await expect.poll(() => state.joins).toBeGreaterThan(0);
        await expect(page.getByText(billNumber, { exact: true })).toHaveCount(0);
      } else {
        await expect(page.locator("article.station-card").first()).toContainText("Final guest");
        await expect.poll(() => state.floorReads).toBeGreaterThan(0);
      }
      return state;
    })
  );
  // Authoritative fixture commit. The final event is intentionally suppressed on a healthy channel.
  const previous = observers.map((o) => (o.register ? o.billReads : o.floorReads));
  if (writerCase) {
    const page = observers[0].page;
    await page.locator("article.station-card").first().getByRole("button", { name: "Manage", exact: true }).click();
    await page.getByRole("button", { name: "Proceed to Checkout", exact: true }).click();
    const checkout = page.getByRole("dialog", { name: "Close Session Bill", exact: true });
    await checkout.getByRole("button", { name: "Issue Bill", exact: true }).click();
    await expect(checkout)
      .toBeHidden()
      .catch(async (e) => {
        console.log("Writer outcome", commandCount, hydrationFaults, await checkout.innerText());
        throw e;
      });
    await expect.poll(() => hydrationFaults).toBeGreaterThan(0);
    assert.equal(commandCount, 1);
  } else {
    rows.bills.push(bill);
    Object.assign(rows.sessions[0], {
      status: "closed",
      closed_bill_id: bill.id,
      close_disposition: "billed",
      ended_at: now
    });
  }
  const start = performance.now();
  await Promise.all(
    observers.map(async (o, i) => {
      if (o.register)
        await expect(o.page.locator(".bill-register-list-scroll tbody tr").filter({ hasText: billNumber })).toBeVisible({ timeout: 10_000 });
      else await expect(o.page.locator("article.station-card").first()).toContainText("Available", { timeout: 10_000 });
      if (!o.writer) assert.ok((o.register ? o.billReads : o.floorReads) > previous[i], "a peer missing the final event must reread authoritative rows");
      assert.deepEqual(o.errors, []);
    })
  );
  const maxVisibleMs = Math.round(performance.now() - start);
  releaseDetail();
  for (const observer of observers.filter((o) => o.register)) {
    const preview = observer.page.locator(`iframe[title="Receipt preview for ${billNumber}"]`);
    await expect(preview).toHaveAttribute("srcdoc", new RegExp(detailDescription), { timeout: 10000 });
    assert.ok(observer.detailReads > 0);
  }
  // Change only a receipt child without changing the list digest or sending a notification.
  detailDescription = "Corrected fixture receipt line";
  detailDigest = "f".repeat(64);
  await Promise.all(observers.filter(o => o.register).map(async o => {
    await expect(o.page.locator(`iframe[title="Receipt preview for ${billNumber}"]`))
      .toHaveAttribute("srcdoc", new RegExp(detailDescription), { timeout: 10000 });
    assert.deepEqual(o.errors, []);
  }));
  console.log(
    JSON.stringify({
      screens: count,
      engines,
      missedFinalBill: true,
      writerCase,
      commandCount,
      hydrationFaults,
      maxVisibleMs,
      listVisibleWithDetailHeld: true,
      childOnlyRepair: true,
      reads: observers.map((o, i) => (o.register ? o.billReads : o.floorReads) - previous[i])
    })
  );
} finally {
  releaseDetail();
  await Promise.all(browsers.map(browser => browser.close()));
  await server.close();
}

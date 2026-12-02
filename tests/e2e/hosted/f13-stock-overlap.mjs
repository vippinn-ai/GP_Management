// Run from the F13 worktree. --prepare creates an exclusive evidence directory,
// proves the release and both roles, checks unused identities, and writes three
// run-scoped SQL files. Apply seed.sql only on the verified staging project,
// then run --execute once. Inspect postflight.sql before and after retire.sql.
// Every financial action is gated to one expected fixture request.
import fs from "node:fs";
import moduleSerializer from "../../../node_modules/@supabase/realtime-js/dist/main/lib/serializer.js";
const Serializer = moduleSerializer.default;
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, expect } from "@playwright/test";
import {
  assertLiveCredentials,
  assertStagingBaseUrl,
  assertStagingSupabaseEnvironment,
  parseEnvFile,
  STAGING_APP_URL,
  STAGING_PROJECT_REF
} from "../../../scripts/playwright-staging-env.mjs";
import {
  assertAuthoritativeOrganizationIdentity,
  captureAuthenticatedRestRequests,
  waitForSynced,
  readRestRows
} from "../staging/support/app.ts";
// Browser and assertion errors may contain request headers or a compared payload.
// Keep only recognized operation/category information from the first line.
function safeError(error) {
  const first = String(error?.message ?? "")
    .split(/[\r\n]/, 1)[0]
    .slice(0, 240);
  const operation = first.match(/^(page|locator|browserType|browserContext|apiRequestContext)\.([A-Za-z]+):/)?.[0];
  const timeout = first.match(/\bTimeout (\d{1,8})ms exceeded/i)?.[1];
  const category = timeout
    ? "timeout " + timeout + "ms"
    : error?.code === "ERR_ASSERTION"
      ? "assertion failed"
      : error?.code === "EEXIST"
        ? "evidence already exists"
        : error?.code === "ENOENT"
          ? "required file missing"
          : "operation failed";
  return [operation, category].filter(Boolean).join(" ").slice(0, 100);
}
process.umask(0o077);
process.on("uncaughtException", (error) => {
  console.error("Stock qualification stopped:", safeError(error));
  process.exit(1);
});
const org = "org-primary",
  run = process.env.F13_STOCK_RUN_ID,
  dir = "test-artifacts/" + run,
  mode = process.argv[2];
assert.match(run ?? "", /^f13-stock-diag-[a-z0-9][a-z0-9-]{6,50}$/);
assert(["--prepare", "--execute"].includes(mode));
const arm = process.env.F13_STOCK_REGISTER_STATE;
assert(["cold", "warm"].includes(arm));
if (mode === "--prepare") fs.mkdirSync(dir, { mode: 0o700 });
else {
  const prior = fs
    .readFileSync(dir + "/prepare-role.jsonl", "utf8")
    .trim()
    .split("\n");
  assert.equal(JSON.parse(prior.at(-1)).step, "complete");
  assert(!fs.existsSync(dir + "/execute-role.jsonl"), "Execution receipt already exists; reconcile this run");
}
const qa = parseEnvFile(process.env.F13_STOCK_QA_ENV ?? "../../../.env.e2e.local"),
  stage = parseEnvFile(process.env.F13_STOCK_STAGING_ENV ?? "../../../.env.staging");
const role = parseEnvFile(process.env.F13_STOCK_ROLE_ENV ?? "../lifecycle-v2-role-harness/.env.e2e.roles.local");
assert.equal(role.E2E_ROLE_ACCOUNT_STATE, "active");
qa.E2E_USER_B = role.E2E_RECEPTIONIST_USER;
qa.E2E_PASSWORD_B = role.E2E_RECEPTIONIST_PASSWORD;
assert.notEqual(qa.E2E_USER_B, qa.E2E_USER_A);
assertLiveCredentials(qa);
assertStagingBaseUrl(qa.E2E_BASE_URL);
assertStagingSupabaseEnvironment(stage, true);
const web = new URL(STAGING_APP_URL).origin,
  db = "https://" + STAGING_PROJECT_REF + ".supabase.co";
const release = process.env.F13_STOCK_RELEASE;
assert.match(release ?? "", /^f13-stage-[a-z0-9-]+$/);
const commit = process.env.F13_STOCK_COMMIT,
  sha = process.env.F13_STOCK_ENTRY_SHA;
assert.match(commit ?? "", /^[0-9a-f]{40}$/);
assert.match(sha ?? "", /^[0-9a-f]{64}$/);
const root = "test-artifacts/f13-release/" + release;
const receipt = JSON.parse(fs.readFileSync(root + "/candidate.json"));
const served = JSON.parse(fs.readFileSync(root + "/served.json"));
assert.equal(served.entry, receipt.entry);
assert.equal(served.sha, sha);
assert.equal(receipt.commit, commit);
assert.equal(receipt.sha, sha);
const manifest = JSON.parse(fs.readFileSync(root + "/curl-served-assets.json"));
assert.equal(manifest.length, 13);
assert.equal(new Set(manifest.map((r) => r.file)).size, manifest.length);
assert.equal(manifest.find((r) => "/" + r.file === receipt.entry)?.sha256, sha);
for (const asset of manifest) {
  assert.match(asset.file, /^(index[.]html|favicon[.]png|assets\/[A-Za-z0-9_.-]+)$/);
  const url = new URL(asset.file === "index.html" ? "/" : "/" + asset.file, web);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(45000) });
  assert.equal(response.status, 200);
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(body.length, asset.bytes);
  assert.equal(createHash("sha256").update(body).digest("hex"), asset.sha256);
}
const marker = { release, commit, sha, arm, run, org, project: STAGING_PROJECT_REF };
if (mode === "--prepare")
  fs.writeFileSync(dir + "/release.json", JSON.stringify(marker) + "\n", { flag: "wx", mode: 0o600 });
else assert.deepEqual(JSON.parse(fs.readFileSync(dir + "/release.json")), marker);
const fd = fs.openSync(dir + "/" + mode.slice(2) + "-role.jsonl", "wx", 0o600);
const note = (step, detail = {}) =>
  fs.writeSync(fd, JSON.stringify({ at: new Date().toISOString(), step, ...detail }) + "\n");
const click = (area, name) => area.getByRole("button", { name, exact: true }).click();
const owners = ["a", "b"].map((s) => ({
  guest: "QA " + run + " " + s,
  sku: run + "-sku-" + s,
  itemName: "QA " + run + " SKU " + s,
  slot: s.toUpperCase()
}));
const readRPC = new Set([
  "read_tax_catalog",
  "read_peer_view",
  "read_peer_register_list",
  "read_peer_bill_detail",
  "read_combo_availability_recipes",
  "load_analytics_summary",
  "current_user_org_role",
  "get_financial_mutation_result"
]);
const browser = await chromium.launch({ channel: "chrome" });

let blocked = 0;
let throttled = false;
async function profile(index) {
  const owner = owners[index],
    slot = index % 2 ? "B" : "A";
  const ctx = await browser.newContext({ baseURL: web, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const requests = [];
  captureAuthenticatedRestRequests(page, requests);
  const profile = { index, page, notificationAt: [], reads: [] };
  const privateTopic = "realtime:f13-register:" + org;
  profile.hints = new Map();
  profile.durableIds = new Map();
  const parseFrame = (raw) => {
    if (Buffer.isBuffer(raw)) {
      let decoded;
      const bytes = Uint8Array.from(raw).buffer;
      new Serializer().decode(bytes, (msg) => {
        decoded = msg;
      });
      return decoded;
    }
    const msg = JSON.parse(raw);
    if (!Array.isArray(msg)) return msg;
    return { ref: msg[1], topic: msg[2], event: msg[3], payload: msg[4] };
  };
  page.on("websocket", (socket) => {
    const requests = new Set();
    socket.on("framesent", (frame) => {
      try {
        const msg = parseFrame(frame.payload);
        if (msg?.topic === privateTopic && msg.event === "phx_leave") {
          profile.joinedAt = undefined;
          requests.clear();
        }
        if (msg?.topic === privateTopic && msg.event === "phx_join" && msg.payload.config?.private === true)
          requests.add(msg.ref);
      } catch {}
    });
    socket.on("close", () => {
      if (requests.size) profile.joinedAt = undefined;
    });
    socket.on("framereceived", (frame) => {
      const now = performance.now();
      const raw = frame.payload.toString();
      for (const [i, o] of owners.entries()) {
        if (o.mutation && raw.includes("financial_checkout_committed_v2") && raw.includes(o.mutation))
          profile.notificationAt[i] ??= now;
      }
      try {
        const msg = parseFrame(frame.payload);
        const record = msg?.payload?.data?.record;
        if (record?.event_type === "financial_checkout_committed_v2") {
          const owner = owners.find((o) => o.mutation && o.mutation === record.metadata?.mutation_id);
          if (owner && record.id) profile.durableIds.set(owner.mutation, String(record.id));
        }
        if (msg?.topic !== privateTopic) return;
        if (msg.event === "phx_reply" && requests.has(msg.ref) && msg.payload?.status === "ok") profile.joinedAt = now;
        if (msg.event === "broadcast" && msg.payload?.event === "register_dirty") {
          const eventId = msg.payload.payload?.event_id;
          if (eventId !== undefined && eventId !== null && !profile.hints.has(String(eventId)))
            profile.hints.set(String(eventId), now);
        }
      } catch {}
    });
  });
  const traceByRequest = new WeakMap();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      index < 2 ||
      url.origin !== db ||
      !url.pathname.startsWith("/rest/v1/") ||
      !["GET", "POST", "HEAD"].includes(request.method())
    )
      return;
    const name = url.pathname.split("/").pop();
    const isPeerProjection = ["read_peer_register_list", "read_peer_bill_detail"].includes(name);
    const params = isPeerProjection ? request.postDataJSON() : null;
    const trace = {
      name,
      isPeerProjection,
      start: performance.now(),
      conditional: isPeerProjection ? Boolean(params?.p_digest) : undefined
    };
    if (name === "read_peer_register_list") profile.firstListAt ??= trace.start;
    if (name === "inventory_items") {
      const id = url.searchParams.get("id");
      trace.inventoryScope = !id
        ? "no-id-filter"
        : owners.some((owner) => id.includes(owner.sku))
          ? "includes-fixture-id"
          : "other-id-filter";
    }
    profile.reads.push(trace);
    traceByRequest.set(request, trace);
  });
  page.on("response", (response) => {
    if (response.status() === 429 && new URL(response.url()).origin === db) {
      throttled = true;
      note("staging throttled", { index });
    }
    const observed = performance.now();
    if (
      owner?.mutation &&
      response.url() === db + "/rest/v1/rpc/commit_checkout_bill_v2" &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.payload?.mutation_id === owner.mutation
    )
      owner.headers = observed;
    const trace = traceByRequest.get(response.request());
    if (trace) Object.assign(trace, { headers: performance.now(), status: response.status() });
  });
  page.on("requestfinished", async (request) => {
    const trace = traceByRequest.get(request);
    if (!trace) return;
    trace.finished = performance.now();
    try {
      const response = await request.response();
      trace.serverTiming = response.headers()["server-timing"] ?? null;
      if (!trace.isPeerProjection) {
        trace.bytes = (await request.sizes()).responseBodySize;
        return;
      }
      const bytes = await response.body();
      const { projection } = JSON.parse(bytes);
      trace.bytes = bytes.length;
      trace.changed = projection !== null;
      trace.fixtureRows = owners.flatMap((owner, i) =>
        owner.bill && projection?.billRows?.some((b) => b.id === owner.bill) ? [i] : []
      );
    } catch {
      trace.captureFailed = true;
    }
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (![web, db].includes(u.origin)) return route.abort();
    if (["GET", "HEAD", "OPTIONS"].includes(req.method())) return route.continue();
    if (u.origin === db && req.method() === "POST") {
      if (["/auth/v1/token", "/functions/v1/resolve-login-email"].includes(u.pathname)) return route.continue();
      const name = u.pathname.split("/").pop();
      if (u.pathname === "/rest/v1/rpc/" + name) {
        if (readRPC.has(name)) return route.continue();
        const lease = profile.lease;
        profile.lease = null;
        try {
          assert.equal(mode, "--execute");
          assert(!throttled, "Staging rate limit observed; reconcile admitted commands");
          assert(owner);
          assert.equal(name, lease);
          const c = req.postDataJSON().payload,
            p = c.payload;
          assert.equal(c.organization_id, org);
          assert(c.mutation_id);
          if (name === "open_customer_tab") {
            assert.equal(c.user_id, profile.actor);
            assert.equal(c.entity_id, p.tab.id);
            assert.equal(p.tab.customerName, owner.guest);
            assert.equal(p.customer.name, owner.guest);
            assert.deepEqual(p.tab.continuedFromSessionIds ?? [], []);
            assert.deepEqual(p.tab.items, []);
            owner.tab = c.entity_id;
          } else if (name === "add_customer_tab_item") {
            assert.equal(c.user_id, profile.actor);
            assert.equal(c.entity_id, owner.tab);
            assert.equal(p.customerTabId, owner.tab);
            assert.equal(p.line.inventoryItemId, owner.sku);
            assert.equal(p.line.quantity, 1);
            assert.equal(p.line.unitPrice, 7);
          } else {
            assert.equal(name, "commit_checkout_bill_v2");
            assert.equal(c.entity_type, "customer_tab");
            assert.equal(c.entity_id, owner.tab);
            assert.deepEqual(p.source_customer_tab_ids, [owner.tab]);
            assert.deepEqual(p.source_session_ids, []);
            assert.equal(p.mode, "customer_tab");
            assert.equal(p.primary_bill.customerName, owner.guest);
            assert.equal(p.primary_bill.total, 7);
            assert.equal(p.primary_bill.paymentMode, "cash");
            assert.deepEqual(
              p.bill_updates.map((x) => x.id),
              [p.primary_bill.id]
            );
            assert.deepEqual(
              p.customer_tab_updates.map((x) => x.id),
              [owner.tab]
            );
            assert.deepEqual(p.session_updates, []);
            assert.deepEqual(p.settlement_expectations, []);
            assert.equal(p.payments.length, 1);
            assert.equal(p.payments[0].billId, p.primary_bill.id);
            assert.equal(p.payments[0].amount, 7);
            assert.deepEqual(p.inventory_expectations, [
              { itemId: owner.sku, expectedStockQty: 1, intendedStockQty: 0, delta: -1 }
            ]);
            assert.deepEqual(
              p.inventory_updates.map((x) => [x.id, x.stockQty]),
              [[owner.sku, 0]]
            );
            assert.deepEqual(
              p.stock_movements.map((x) => [x.itemId, x.relatedBillId, x.type, x.quantity]),
              [[owner.sku, p.primary_bill.id, "sale", -1]]
            );
            owner.mutation = c.mutation_id;
            owner.bill = p.primary_bill.id;
            owner.send = performance.now();
          }
          note("admitted", { index, name, id: c.mutation_id, entity: c.entity_id });
          return route.continue();
        } catch (e) {
          note("guard blocked", { index, name, error: safeError(e) });
        }
      }
    }
    blocked++;
    return route.abort();
  });
  await page.goto("/");
  const entry = await page.locator("script[type=module]").getAttribute("src");
  assert.equal(entry, receipt.entry);
  const res = await page.request.get(web + entry, { maxRedirects: 0 });
  assert.equal(res.status(), 200);
  assert.equal(
    createHash("sha256")
      .update(await res.body())
      .digest("hex"),
    receipt.sha
  );
  await page.getByLabel("Username", { exact: true }).fill(qa["E2E_USER_" + slot]);
  await page.getByLabel("Password", { exact: true }).fill(qa["E2E_PASSWORD_" + slot]);
  await click(page, "Sign In");
  await expect(page.getByRole("heading", { name: "Live Dashboard", exact: true })).toBeVisible({ timeout: 45000 });
  await waitForSynced(page);
  const auth = await assertAuthoritativeOrganizationIdentity(
    page,
    requests,
    slot === "A" ? "admin" : "receptionist",
    org
  );
  profile.actor = auth.actorId;
  assert.equal(auth.restBase, db + "/rest/v1");
  profile.rows = (table, query) =>
    readRestRows(page, auth.restBase, auth.headers, table, { organization_id: "eq." + org, ...query });
  note("verified profile", { index, role: auth.role });
  return profile;
}
try {
  const profiles = await Promise.all(Array.from({ length: mode === "--execute" ? 6 : 2 }, (_, i) => profile(i)));
  assert.notEqual(profiles[0].actor, profiles[1].actor);
  for (const owner of owners) {
    const [tabs, bills, items] = await Promise.all([
      profiles[0].rows("customer_tabs", { customer_name: "eq." + owner.guest, select: "id" }),
      profiles[0].rows("bills", { customer_name: "eq." + owner.guest, select: "id" }),
      profiles[0].rows("inventory_items", {
        id: "eq." + owner.sku,
        select: "id,name,price,stock_qty,active,is_reusable"
      })
    ]);
    assert.deepEqual(tabs, []);
    assert.deepEqual(bills, []);
    if (mode === "--execute")
      assert.deepEqual(items, [
        { id: owner.sku, name: owner.itemName, price: 7, stock_qty: 1, active: true, is_reusable: false }
      ]);
    else assert.deepEqual(items, []);
  }
  if (mode === "--execute") {
    const writers = profiles.slice(0, 2),
      peers = profiles.slice(2);
    const ready = async (profile, name, action) => {
      profile.lease = name;
      const [response] = await Promise.all([
        profile.page.waitForResponse(
          (r) => r.url() === db + "/rest/v1/rpc/" + name && r.request().method() === "POST",
          { timeout: 30000 }
        ),
        action()
      ]);
      assert.equal(response.status(), 200);
      return response;
    };
    for (const [i, w] of writers.entries()) {
      const o = owners[i],
        p = w.page;
      await click(p, "Consumables Tab");
      await p.getByLabel("Customer Name", { exact: true }).fill(o.guest);
      await ready(w, "open_customer_tab", () => click(p, "Open / Find Tab"));
      await waitForSynced(p);
      const card = p.locator("button.catalog-card").filter({ hasText: o.itemName });
      await expect(card).toHaveCount(1);
      await ready(w, "add_customer_tab_item", () => card.click());
      await waitForSynced(p);
      await click(p, "Proceed to Checkout");
      w.dialog = p.getByRole("dialog", { name: "Finalize Customer Tab Bill", exact: true });
      await expect(w.dialog).toContainText(o.itemName);
    }
    const visible = owners.map(() => []);
    await Promise.all(
      peers.map(async (peer, index) => {
        const p = peer.page;
        await p.exposeFunction("seenStockFixture", (which) => {
          visible[which][index] = performance.now();
        });
        await p.evaluate(
          (names) => {
            const todo = new Set([0, 1]);
            const watch = new MutationObserver(() => {
              for (const row of document.querySelectorAll(".bill-register-list-scroll tbody tr")) {
                if (!row.getBoundingClientRect().height) continue;
                for (const which of todo)
                  if (row.innerText.includes(names[which])) {
                    todo.delete(which);
                    window.seenStockFixture(which);
                  }
              }
              if (!todo.size) watch.disconnect();
            });
            watch.observe(document.body, { subtree: true, childList: true, characterData: true });
          },
          owners.map((o) => o.guest)
        );
      })
    );
    const opening = Promise.all(
      peers.map(async (peer) => {
        peer.opened = performance.now();
        await click(peer.page, "Bill Register");
        const rows = peer.page.locator(".bill-register-list-scroll tbody tr td:first-child strong");
        await expect(rows).toHaveCount(50, { timeout: 15000 });
        await peer.page.waitForFunction(
          () => {
            const rows = document.querySelectorAll(".bill-register-list-scroll tbody tr td:first-child strong");
            const frame = document.querySelector(".bill-register-preview-pane iframe");
            return (
              rows.length === 50 &&
              frame?.getBoundingClientRect().height > 0 &&
              frame.title === "Receipt preview for " + rows[0].innerText
            );
          },
          undefined,
          { timeout: 15000 }
        );
        peer.warm = performance.now();
      })
    );
    if (arm === "warm") {
      await opening;
      await expect.poll(() => peers.filter((p) => p.joinedAt !== undefined).length, { timeout: 15000 }).toBe(4);
    } else {
      await new Promise((resolve, reject) => {
        const started = performance.now();
        const check = () => {
          if (peers.some((peer) => peer.firstListAt !== undefined)) return resolve();
          if (performance.now() - started > 10000) return reject(Error("No opening list request"));
          setTimeout(check, 3);
        };
        check();
      });
    }
    const results = await Promise.allSettled(
      writers.map(async (w, i) => {
        const o = owners[i];
        o.click = performance.now();
        const ack = await ready(w, "commit_checkout_bill_v2", () => click(w.dialog, "Issue Bill"));
        o.ack = performance.now();
        const data = await ack.json();
        assert.equal(data.bill_id, o.bill);
        assert.equal(data.mutation_id, o.mutation);
        assert(data.event_id);
        o.eventId = String(data.event_id);
        o.server = data.server_duration_ms;
        await expect(w.dialog).toBeHidden({ timeout: 10000 });
        note("ack", {
          i,
          bill: o.bill,
          mutation: o.mutation,
          clickToAckMs: Math.round(o.ack - o.click),
          serverMs: o.server
        });
      })
    );
    assert(
      results.every((x) => x.status === "fulfilled"),
      results
        .filter((x) => x.status === "rejected")
        .map((x) => safeError(x.reason))
        .join(" ")
    );
    await expect.poll(() => visible.flat().filter(Boolean).length, { timeout: 15000 }).toBe(8);
    await opening;
    await new Promise((resolve) => setTimeout(resolve, 1400));
    const firstSend = Math.min(...owners.map((o) => o.send));
    const ms = (time) => (time === undefined ? null : Math.round(time - firstSend));
    note("fixture phase timeline", {
      arm,
      clock:
        "Node monotonic timestamps in ms relative to first guarded dispatch. Response/draw hooks include CDP delivery.",
      writers: owners.map((o) => ({
        bill: o.bill,
        mutation: o.mutation,
        eventId: o.eventId,
        headers: ms(o.headers),
        click: ms(o.click),
        send: ms(o.send),
        ack: ms(o.ack),
        serverMs: o.server
      })),
      observers: peers.map((p, j) => ({
        index: p.index,
        privateJoined: ms(p.joinedAt),
        durableIdMatches: owners.map((o) => p.durableIds.get(o.mutation) === o.eventId),
        broadcast: owners.map((o) => ms(p.hints.get(o.eventId))),
        opened: ms(p.opened),
        verified50RowsAndReceipt: ms(p.warm),
        event: owners.map((_, i) => ms(p.notificationAt[i])),
        visible: owners.map((_, i) => ms(visible[i][j])),
        reads: p.reads
          .filter((r) => (r.finished ?? Infinity) >= firstSend - 2000)
          .map((r) => ({
            ...r,
            start: ms(r.start),
            headers: ms(r.headers),
            finished: ms(r.finished)
          }))
      }))
    });
    assert(owners.every((o) => Number.isFinite(o.headers) && Number.isFinite(o.server) && o.server >= 0));
    note("concurrent observations", {
      lastVisible: owners.map((o, i) => {
        const last = Math.max(...visible[i]);
        return {
          bill: o.bill,
          rawHeadersToVisibleMs: Math.round(last - o.headers),
          dispatchToVisibleMs: Math.ceil(last - o.send),
          handlerAdjustedUpperMs: Math.ceil(last - o.send - o.server + 0.001)
        };
      }),
      dispatchSkewMs: Math.round(Math.abs(owners[0].send - owners[1].send)),
      upstreamOverlapMs: Math.round(Math.min(...owners.map((o) => o.headers)) - Math.max(...owners.map((o) => o.send))),
      peerEventAfterAckMs: owners.map((o, i) =>
        peers.map((p) => (p.notificationAt[i] === undefined ? null : Math.round(p.notificationAt[i] - o.ack)))
      ),
      eventToDomMs: owners.map((o, i) =>
        peers.map((p, j) =>
          p.notificationAt[i] === undefined ? null : Math.round(visible[i][j] - p.notificationAt[i])
        )
      ),
      readsAfterFirstDispatch: peers.map((p) =>
        p.reads.map((r) => ({
          startAfterFirstDispatchMs: Math.round(r.start - Math.min(...owners.map((o) => o.send))),
          responseMs: r.headers ? Math.round(r.headers - r.start) : null
        }))
      ),
      peerVisibleAfterAckMs: visible.map((v, i) => v.map((t) => Math.round(t - owners[i].ack)))
    });
    const queues = await Promise.all(
      profiles.map(async ({ page, index }) => {
        const counts = await page.evaluate(() => {
          const pending = JSON.parse(
            localStorage.getItem("game-parlour-management-system/pending-operations/v1") ?? "[]"
          );
          return {
            operational: Array.isArray(pending) ? pending.length : null,
            financial: Object.keys(localStorage).filter((key) => key.startsWith("gp/financial-recovery/v1/")).length
          };
        });
        return { index, ...counts };
      })
    );
    note("queue postflight", { queues });
    assert(
      queues.every((counts) => counts.operational === 0 && counts.financial === 0),
      "Outstanding local operation"
    );
    assert(
      Math.min(...owners.map((o) => o.headers)) > Math.max(...owners.map((o) => o.send)),
      "No actual dispatch overlap"
    );
    if (arm === "warm")
      assert(
        peers.every((peer) => peer.warm <= firstSend),
        "Not warm at dispatch"
      );
    if (arm === "cold")
      assert(
        peers.some((peer) =>
          peer.reads.some(
            (r) =>
              r.name === "read_peer_register_list" && !r.conditional && r.start <= firstSend && r.finished > firstSend
          )
        ),
        "No cold list in flight at first dispatch"
      );
  }
  assert.equal(blocked, 0);
  assert(!throttled, "Staging rate limit observed");
  if (mode === "--prepare") {
    for (const purpose of ["seed", "postflight", "retire"]) {
      const template = fs.readFileSync(new URL("./f13-stock-fixture/" + purpose + ".sql", import.meta.url), "utf8");
      assert(template.includes("F13_FIXTURE_TAG"));
      fs.writeFileSync(dir + "/" + purpose + ".sql", template.replaceAll("F13_FIXTURE_TAG", run), {
        flag: "wx",
        mode: 0o600
      });
    }
  }
  note("complete");
} catch (e) {
  note("stop", { reason: safeError(e) });
  throw e;
} finally {
  await browser.close();
  fs.closeSync(fd);
}

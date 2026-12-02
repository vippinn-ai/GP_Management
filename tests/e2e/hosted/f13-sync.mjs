// Requires a candidate directory and fresh fixture ID. No command retries or production mode.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { RealtimeClient } from "@supabase/realtime-js";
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
  readRestRows,
  rejectSessionIfOpen,
  startSession,
  stationCard,
  openManagedSession,
  waitForSynced
} from "../staging/support/app.ts";
const preflight = process.argv[2] === "--preflight";
const inspectRegister = process.argv[2] === "--inspect-register";
const inspectLinked = process.argv[2] === "--inspect-linked";
const inspectSettleIntent = process.argv[2] === "--inspect-settle-intent";
const postflight = process.argv[2] === "--postflight" || inspectRegister || inspectLinked || inspectSettleIntent;
const closeUnbilled = process.argv[2] === "--close-unbilled";
const finishSettlement = process.argv[2] === "--finish-settlement";
assert(preflight || postflight || closeUnbilled || finishSettlement || process.argv[2] === "--execute");
const run = process.env.F13_RUN_ID || "f13-" + crypto.randomUUID();
assert.match(run, /^f13-[a-z0-9-]{6,48}$/);
const screens = Number(process.env.F13_TEST_SCREENS || 2);
assert.ok([2, 5, 6].includes(screens));
const scenario = process.env.F13_SCENARIO || "issue";
assert.ok(["issue", "reject", "lost-ack", "settle", "rollback", "healthy"].includes(scenario));
const healthyTransition = process.env.F13_TRANSITION_DELIVERY === "healthy";
assert(!process.env.F13_TRANSITION_DELIVERY || (healthyTransition && ["reject", "settle"].includes(scenario)));
const registerScope = process.env.F13_REGISTER_SCOPE || "fixture";
assert.ok(["fixture", "unfiltered"].includes(registerScope));
const guest = "QA " + run,
  org = "org-primary",
  station = "8 Ball Pool";
const qa = parseEnvFile("../../../.env.e2e.local"),
  stage = parseEnvFile("../../../.env.staging");
assertLiveCredentials(qa);
assertStagingBaseUrl(qa.E2E_BASE_URL);
assertStagingSupabaseEnvironment(stage, true);
const localCandidate = process.env.F13_LOCAL_CANDIDATE === "yes";
let web = new URL(STAGING_APP_URL).origin,
  localServer,
  candidateHash,
  switchRollback,
  rollbackEntry,
  rollbackHash,
  rollbackStarted = false;
if (scenario === "rollback") assert(localCandidate);
function pinnedManifest(dist) {
  const manifest = JSON.parse(fs.readFileSync(process.env.F13_MANIFEST, "utf8"));
  const entry = fs.readFileSync(dist + "/index.html", "utf8").match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  assert.equal(entry, manifest.entry);
  const data = fs.readFileSync(dist + entry);
  const hash = crypto.createHash("sha256").update(data).digest("hex");
  assert.equal(hash, manifest.sha);
  assert(data.includes(STAGING_PROJECT_REF) && !data.includes("rrdwbxvuwrbxefarxnse"));
  return manifest;
}
if (localCandidate) {
  assert(process.env.F13_DIST && process.env.F13_MANIFEST, "Exact staging candidate manifest and dist required");
  const dist = path.resolve(process.env.F13_DIST);
  const manifest = pinnedManifest(dist);
  candidateHash = manifest.sha;
  const whitelist = new Set([
    "/index.html",
    "/favicon.png",
    ...fs.readdirSync(dist + "/assets").map((f) => "/assets/" + f)
  ]);
  let servedFiles = new Map([...whitelist].map((file) => [file, fs.readFileSync(dist + file)]));
  if (scenario === "rollback") {
    const rollback = JSON.parse(fs.readFileSync(process.env.F13_ROLLBACK_MANIFEST, "utf8"));
    assert.equal(rollback.commit, manifest.commit);
    assert.notEqual(rollback.sha, manifest.sha);
    const rpath = path.resolve(process.env.F13_ROLLBACK_DIST);
    const snapshot = new Map(
      ["/index.html", "/favicon.png", ...fs.readdirSync(rpath + "/assets").map((f) => "/assets/" + f)].map((f) => [
        f,
        fs.readFileSync(rpath + f)
      ])
    );
    rollbackEntry = snapshot
      .get("/index.html")
      .toString()
      .match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
    assert.equal(rollbackEntry, rollback.entry);
    const bytes = snapshot.get(rollbackEntry);
    rollbackHash = crypto.createHash("sha256").update(bytes).digest("hex");
    assert.equal(rollbackHash, rollback.sha);
    assert(bytes.includes(STAGING_PROJECT_REF) && !bytes.includes("rrdwbxvuwrbxefarxnse"));
    switchRollback = () => {
      servedFiles = snapshot;
      rollbackStarted = true;
    };
  }
  localServer = http.createServer((request, response) => {
    const requested = new URL(request.url, "http://localhost").pathname,
      file = requested === "/" ? "/index.html" : requested;
    if (request.method !== "GET" || !servedFiles.has(file)) {
      response.writeHead(404).end();
      return;
    }
    const type = file.endsWith(".html")
      ? "text/html"
      : file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "application/octet-stream";
    response.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    response.end(servedFiles.get(file));
  });
  await new Promise((resolve, reject) => localServer.once("error", reject).listen(4173, "127.0.0.1", resolve));
  web = "http://localhost:" + localServer.address().port;
}
const db = "https://" + STAGING_PROJECT_REF + ".supabase.co";
const dir = path.join("test-artifacts", run);
fs.mkdirSync(dir, { recursive: true });
const priorUnsubmitted = finishSettlement && fs.existsSync(path.join(dir, "first-settlement.jsonl"));
if (priorUnsubmitted) {
  const previousAttempt = fs
    .readFileSync(path.join(dir, "first-settlement.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert(previousAttempt.at(-1)?.step === "failed" && previousAttempt.at(-1)?.commandCount === 0);
  assert(!previousAttempt.some((row) => row.step === "admitted isolated fixture command"));
}
const fd = fs.openSync(
  path.join(
    dir,
    closeUnbilled
      ? "close-unbilled.jsonl"
      : preflight
        ? "preflight.jsonl"
        : postflight
          ? inspectRegister
            ? "register-inspection.jsonl"
            : "postflight.jsonl"
          : finishSettlement
            ? priorUnsubmitted
              ? "first-settlement-after-login-failure.jsonl"
              : "first-settlement.jsonl"
            : "execute.jsonl"
  ),
  "wx"
);
const record = (step, data = {}) =>
  fs.writeSync(fd, JSON.stringify({ step, at: new Date().toISOString(), ...data }) + "\n");
const browser = await chromium.launch({ channel: "chrome" });
const sockets = { drop: false, suppressed: 0 };
const expectPrivateWake = process.env.F13_EXPECT_PRIVATE_WAKE === "yes";
let commandWake;
let dropMutation;
function newCommandWake(mutationId) {
  let resolve;
  const eventId = new Promise(done => { resolve = done; });
  return { mutationId, eventId, resolve };
}
async function verifyPrivateWake(peers) {
  if (!expectPrivateWake) return;
  const eventId = await commandWake.eventId;
  assert.equal(typeof eventId, "string");
  await Promise.all(peers.map(peer => expect.poll(() => peer.counts.privateWakes.get(eventId), { timeout: 10000 })
    .toBe(sockets.drop ? "suppressed" : "delivered")));
}
let armed,
  sessionId,
  stationId,
  committed,
  failHydration = false,
  faultedReads = 0,
  commandCount = 0,
  observedCanonicalAt,
  observedTransitionAt;
let holdNextTargetDetail;
const seen = new Set();
async function open(isWriter, screen) {
  const ctx = await browser.newContext({
    baseURL: web,
    serviceWorkers: "block",
    locale: "en-IN",
    timezoneId: "Asia/Calcutta"
  });
  const registerRequests = new Map();
  const rpcSamples = [];
  const counts = { privateWakes: new Map(), registerRequests, billReads: 0, joins: 0, drops: 0, eventAt: undefined, renderedAt: undefined };
  if (!isWriter)
    await ctx.routeWebSocket(/\/realtime\/v1\/websocket/, (socket) => {
      assert.equal(new URL(socket.url()).hostname, STAGING_PROJECT_REF + ".supabase.co");
      const remote = socket.connectToServer();
      const decoder = new RealtimeClient("wss://decoder.invalid", { vsn: "2.0.0", params: { apikey: "decoder-only" } });
      remote.onMessage(async (message) => {
        const raw = typeof message === "string" ? message : message.toString();
        let frame;
        if (typeof message === "string") {
          const parsed = JSON.parse(message);
          frame = Array.isArray(parsed) ? { topic: parsed[2], event: parsed[3], payload: parsed[4] } : parsed;
        } else {
          decoder.decode(message.buffer.slice(message.byteOffset, message.byteOffset + message.byteLength), value => { frame = value; });
        }
        const change = frame?.event === "postgres_changes" && frame.payload?.data;
        const mutationId = change?.record?.metadata?.mutation_id;
        const dropWal = sockets.drop && mutationId && mutationId === dropMutation;
        if (seen.has(mutationId)) {
          record("own WAL event received", {
            screen, mutationId, eventType: change.record.event_type, commitTimestamp: change.commit_timestamp ?? null,
            socketReceivedUtc: new Date().toISOString(), suppressed: Boolean(dropWal)
          });
          if (commandWake?.mutationId === mutationId) commandWake.resolve(change.record.id);
        }
        if (frame?.topic === "realtime:f13-register:" + org && frame.event === "broadcast" &&
            frame.payload?.event === "register_dirty" && commandWake) {
          const wake = commandWake;
          const id = frame.payload.payload?.event_id;
          const observedUtc = new Date().toISOString();
          const mayDrop = sockets.drop && wake.mutationId === dropMutation;
          if (!mayDrop) socket.send(message);
          // The hint can beat the command response. Only the matching durable event may be suppressed.
          const ownId = await wake.eventId;
          if (typeof id === "string" && id === ownId) {
            counts.privateWakes.set(id, mayDrop ? "suppressed" : "delivered");
            record("own private register wake", { screen, eventId: id, observedUtc, suppressed: mayDrop });
          } else if (mayDrop) socket.send(message);
          return;
        }
        if (raw.includes("phx_reply") && raw.includes("postgres_changes")) counts.joins++;
        if (raw.includes("financial_checkout_committed_v2") && [...seen].some((id) => raw.includes(id)))
          counts.eventAt = performance.now();
        if (
          (raw.includes("financial_adjustment_committed_v2") || raw.includes("reject_session_v2")) &&
          [...seen].some((id) => raw.includes(id))
        )
          counts.transitionEventAt = performance.now();
        if (dropWal) {
          counts.drops++;
          sockets.suppressed++;
          return;
        }
        socket.send(message);
      });
    });
  await ctx.route("**/*", async (route) => {
    const req = route.request(),
      u = new URL(req.url()),
      method = req.method();
    if (u.origin === web && ["GET", "HEAD"].includes(method)) return route.continue();
    if (u.origin !== db) return route.abort();
    if (["GET", "HEAD", "OPTIONS"].includes(method)) {
      if (
        failHydration &&
        isWriter &&
        u.pathname === "/rest/v1/bills" &&
        u.search.includes(encodeURIComponent(committed?.bill_id || "no-id"))
      ) {
        faultedReads++;
        return route.fulfill({ status: 503, json: { message: "Synthetic F13 post-commit bill read failure" } });
      }
      return route.continue();
    }
    if (method === "POST" && ["/auth/v1/token", "/functions/v1/resolve-login-email"].includes(u.pathname))
      return route.continue();
    const name = u.pathname.split("/").pop();
    if (method === "POST" && u.pathname.startsWith("/rest/v1/rpc/") && /^(read_|get_|current_user_)/.test(name)) {
      if (
        inspectSettleIntent &&
        name === "read_peer_bill_detail" &&
        holdNextTargetDetail &&
        req.postDataJSON()?.p_bill_id === holdNextTargetDetail
      ) {
        holdNextTargetDetail = undefined;
        record("delayed read-only detail request", { delayMs: 500 });
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (
        name === "read_peer_register_list" ||
        (name === "read_peer_view" && req.postDataJSON()?.p_view === "register")
      )
        counts.billReads++;
      if (name === "get_financial_mutation_result" && isWriter && scenario === "rollback") {
        assert.equal(req.postDataJSON().payload.mutation_id, committed.mutation_id);
        if (!rollbackStarted)
          return route.fulfill({ status: 503, json: { message: "Synthetic status outage until rollback" } });
      }
      return route.continue();
    }
    if (
      !isWriter ||
      preflight ||
      postflight ||
      armed !== name ||
      !u.pathname.startsWith("/rest/v1/rpc/") ||
      method !== "POST"
    )
      return route.abort();
    armed = undefined;
    try {
      const p = req.postDataJSON().payload;
      assert.equal(p.organization_id, org);
      assert.ok(p.mutation_id && !seen.has(p.mutation_id));
      seen.add(p.mutation_id);
      if (name === "start_session") {
        assert.equal(p.payload.session.stationId, stationId);
        assert.equal(p.payload.session.customerName, guest);
      } else if (name === "commit_session_rejection") {
        assert.equal(p.entity_id, sessionId);
        assert.equal(p.payload.reason, run);
        assert.ok(p.payload.expected_revision);
      } else if (name === "commit_checkout_bill_v2") {
        assert.deepEqual(p.payload.source_session_ids, [sessionId]);
        assert.deepEqual(p.payload.source_customer_tab_ids, []);
        assert.equal(p.payload.primary_bill.customerName, guest);
        assert.deepEqual(p.payload.settlement_expectations, []);
        assert.equal(p.payload.primary_bill.paymentMode, scenario === "settle" ? "deferred" : "cash");
        assert.equal(p.payload.payments.length, scenario === "settle" ? 0 : 1);
        if (scenario !== "settle") assert.equal(p.payload.payments[0].amount, p.payload.primary_bill.total);
        assert.ok(p.payload.primary_bill.total > 0);
      } else if (name === "commit_financial_adjustment_v2" && scenario === "settle") {
        assert.equal(p.mutation_kind, "settlePendingBills");
        assert.deepEqual(
          p.payload.bill_updates.map((b) => b.id),
          [committed.bill_id]
        );
        assert.deepEqual(
          p.payload.payments.map((v) => v.billId),
          [committed.bill_id]
        );
        assert.deepEqual(p.payload.inventory_updates, []);
        assert.deepEqual(p.payload.stock_movements, []);
        assert.equal(p.payload.payments[0].amount, committed.canonical_bill.amountDue);
      } else assert.fail("unapproved command");
      record("admitted isolated fixture command", { name, mutationId: p.mutation_id });
      commandCount++;
      if (sockets.drop) dropMutation = p.mutation_id;
      if (name === "commit_checkout_bill_v2" || name === "commit_financial_adjustment_v2") {
        commandWake = newCommandWake(p.mutation_id);
      }
      const dispatchedAt = performance.now();
      const dispatchedUtc = new Date().toISOString();
      const res = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      record("upstream command window", {
        name,
        mutationId: p.mutation_id,
        dispatchedUtc,
        receivedUtc: new Date().toISOString(),
        status: res.status()
      });
      if (["commit_session_rejection", "commit_financial_adjustment_v2"].includes(name) && res.ok()) {
        observedTransitionAt = performance.now();
        record("upstream canonical transition", { name, requestMs: Math.round(observedTransitionAt - dispatchedAt) });
      }
      if (name === "commit_checkout_bill_v2" && res.ok()) {
        observedCanonicalAt = performance.now();
        committed = await res.json();
        failHydration = scenario === "issue";
        assert.ok(committed.bill_id && committed.bill_number);
        record("upstream canonical checkout", { billId: committed.bill_id });
      }
      if (commandWake?.mutationId === p.mutation_id) {
        const receipt = name === "commit_checkout_bill_v2" ? committed : res.ok() ? await res.json() : null;
        commandWake.resolve(receipt?.event_id ?? null);
      }
      if (name === "commit_checkout_bill_v2" && res.ok() && ["lost-ack", "rollback"].includes(scenario))
        return route.abort("connectionreset");
      return route.fulfill({ response: res });
    } catch (e) {
      commandWake?.resolve(null);
      record("guard or transport failure", { name, error: String(e.message).split("\n")[0] });
      return route.abort();
    }
  });
  const page = await ctx.newPage(),
    requests = [];
  const loadedFiles = new Map();
  if (isWriter && process.env.F13_USE_RELEASE_RECEIPT === "yes")
    page.on("response", (response) => {
      const u = new URL(response.url());
      if (u.origin === web && (u.pathname === "/" || /^\/assets\/index-[\w-]+\.js$/.test(u.pathname)))
        loadedFiles.set(u.pathname, response);
    });
  page.on("response", (response) => {
    const u = new URL(response.url());
    if (
      u.origin === db &&
      response.status() >= 400 &&
      ["/auth/v1/token", "/functions/v1/resolve-login-email"].includes(u.pathname)
    )
      record("login request failed", {
        role: isWriter ? "writer" : "peer",
        path: u.pathname,
        status: response.status()
      });
  });
  captureAuthenticatedRestRequests(page, requests);
  if (!isWriter) {
    page.on("response", async (res) => {
      const u = new URL(res.url());
      const endpoint = u.pathname.split("/").at(-1);
      if (u.origin !== db || !["read_peer_register_list", "read_peer_bill_detail", "read_peer_view"].includes(endpoint))
        return;
      if (endpoint === "read_peer_view" && res.request().postDataJSON()?.p_view !== "register") return;
      const receivedAt = performance.now();
      try {
        const bytes = await res.body();
        const result = JSON.parse(bytes);
        rpcSamples.push({
          receivedAt,
          endpoint,
          status: res.status(),
          changed: result.projection !== null,
          bytes: bytes.length
        });
        if (rpcSamples.length > 60) rpcSamples.shift();
      } catch {
        /* Contexts can be disposed with a read outstanding. */
      }
    });
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        (new URL(request.url()).pathname.endsWith("/rpc/read_peer_register_list") ||
          (new URL(request.url()).pathname.endsWith("/rpc/read_peer_view") &&
            request.postDataJSON()?.p_view === "register"))
      ) {
        registerRequests.set(request, { start: performance.now() });
        if (registerRequests.size > 15) registerRequests.delete(registerRequests.keys().next().value);
      }
    });
    page.on("requestfinished", (request) => {
      const row = registerRequests.get(request);
      if (row) row.end = performance.now();
    });
  }
  const slot = isWriter ? "A" : "B";
  await page.goto(web);
  await page.getByLabel("Username", { exact: true }).fill(qa["E2E_USER_" + slot]);
  await page.getByLabel("Password", { exact: true }).fill(qa["E2E_PASSWORD_" + slot]);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Live Dashboard", exact: true })).toBeVisible({ timeout: 45000 });
  await waitForSynced(page);
  return { page, requests, counts, loadedFiles, rpcSamples };
}
async function monitorOpeningDom(page, observed, started) {
  await page.exposeFunction("f13OpenRendered", (phase) => {
    observed[phase] = Math.round(performance.now() - started());
  });
  await page.evaluate(() => {
    let first = false;
    const observer = new MutationObserver(() => {
      const no = document.querySelector(".bill-register-list-scroll tbody tr td:first-child strong");
      if (!no || !no.getBoundingClientRect().height) return;
      if (!first) {
        first = true;
        void window.f13OpenRendered("rowMs");
      }
      const receipt = [...document.querySelectorAll("iframe[title]")].find(
        (frame) =>
          frame.title === "Receipt preview for " + no.innerText.trim() &&
          frame.getBoundingClientRect().height &&
          frame.getAttribute("srcdoc")
      );
      if (receipt) {
        observer.disconnect();
        void window.f13OpenRendered("receiptMs");
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}
async function attestDistribution(w) {
  const { page } = w;
  assert(process.env.F13_DIST, "F13_DIST must contain the exact approved candidate");
  const dist = path.resolve(process.env.F13_DIST);
  const manifest = process.env.F13_MANIFEST ? pinnedManifest(dist) : undefined;
  if (manifest) candidateHash = manifest.sha;
  const files = ["index.html", "favicon.png", ...fs.readdirSync(path.join(dist, "assets")).map((f) => "assets/" + f)];
  let checks = files;
  const useReleaseReceipt = process.env.F13_USE_RELEASE_RECEIPT === "yes";
  if (useReleaseReceipt) {
    assert(!localCandidate && manifest);
    const dir = path.dirname(process.env.F13_MANIFEST);
    const json = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    const served = json("served.json");
    assert.equal(served.entry, manifest.entry);
    assert.equal(served.sha, manifest.sha);
    const deployed = json("deployment.json");
    assert(deployed.result.includes(new URL(web).hostname));
    const assets = json("curl-served-assets.json");
    assert.equal(assets.length, files.length);
    for (const file of files) {
      const hash = crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(dist, file)))
        .digest("hex");
      assert(
        assets.some((r) => r.file === file && r.sha256 === hash),
        file
      );
    }
    checks = ["index.html", manifest.entry.slice(1)];
  }
  for (const file of checks) {
    const pathname = file === "index.html" ? "/" : "/" + file;
    const result = useReleaseReceipt
      ? w.loadedFiles.get(pathname)
      : await page.request.get(web + pathname, { maxRedirects: 0, timeout: 180000 });
    assert(result, "Browser must actually load " + pathname);
    assert.equal(result.status(), 200);
    const bytes = await result.body();
    assert.ok(fs.readFileSync(path.join(dist, file)).equals(bytes), file);
    record("served file matched", {
      file,
      bytes: bytes.length,
      region: result.headers()["cf-ray"]?.split("-").at(-1),
      sha256: crypto.createHash("sha256").update(bytes).digest("hex")
    });
  }
  if (manifest)
    assert(
      await page
        .locator("script[src]")
        .evaluateAll((scripts, entry) => scripts.some((el) => new URL(el.src).pathname === entry), manifest.entry)
    );
  record("served candidate matches distribution", { candidateHash, useReleaseReceipt, liveFiles: checks.length });
}
async function monitorTransition(peers, kind, identifier) {
  await Promise.all(
    peers.map(async (peer, index) => {
      peer.counts.transitionRenderedAt = undefined;
      await peer.page.exposeFunction("f13TransitionRendered", (browserDomUtc) => {
        peer.counts.transitionRenderedAt = performance.now();
        record("peer rendered transition", {
          kind,
          browserDomUtc,
          screen: index + 2,
          eventToDomMs:
            peer.counts.transitionEventAt === undefined
              ? null
              : Math.round(peer.counts.transitionRenderedAt - peer.counts.transitionEventAt),
          elapsedSinceCanonicalResponseMs:
            observedTransitionAt === undefined
              ? null
              : Math.round(peer.counts.transitionRenderedAt - observedTransitionAt)
        });
      });
      await peer.page.evaluate(
        ({ kind, identifier }) => {
          const matches =
            kind === "settle"
              ? () =>
                  [...document.querySelectorAll(".bill-register-list-scroll tbody tr")].some(
                    (row) =>
                      row.getBoundingClientRect().height > 0 &&
                      row.cells[0]?.innerText.trim() === identifier &&
                      row.cells[8]?.querySelector(".bill-status-badge.issued")?.textContent.trim() === "Issued" &&
                      row.cells[7]?.innerText.trim() === "-" &&
                      row.cells[6]?.innerText.trim() === row.cells[5]?.innerText.trim()
                  )
              : () =>
                  [...document.querySelectorAll("article.station-card.is-available")].some(
                    (card) =>
                      card.getBoundingClientRect().height > 0 &&
                      card.querySelector(".station-card-header h3")?.textContent.trim() === identifier &&
                      card.querySelector(".station-card-header p")?.textContent.trim() === "Available"
                  );
          const observer = new MutationObserver(() => {
            if (matches()) {
              observer.disconnect();
              void window.f13TransitionRendered(new Date().toISOString());
            }
          });
          observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        },
        { kind, identifier }
      );
    })
  );
}
async function settleFixture(page, peers) {
  const rowFor = (page) =>
    page.locator(".bill-register-list-scroll tbody tr").filter({ hasText: committed.bill_number });
  await Promise.all(peers.map((peer) => expect(rowFor(peer.page)).toContainText("Pending")));
  const notice = page.getByRole("dialog", { name: "Saved bill " + committed.bill_number, exact: true });
  if (await notice.isVisible()) await notice.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Bill Register", exact: true }).click();
  await page.getByPlaceholder("Search bill #, customer name or phone...").fill(committed.bill_number);
  await rowFor(page).getByRole("button", { name: "Settle", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "Settle Bill - " + committed.bill_number, exact: true });
  await modal.getByRole("button", { name: /^Pay Full Amount/ }).click();
  await monitorTransition(peers, "settle", committed.bill_number);
  sockets.drop = !healthyTransition;
  armed = "commit_financial_adjustment_v2";
  const submittedAt = performance.now();
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith("/rpc/commit_financial_adjustment_v2") && r.request().method() === "POST"
    ),
    modal.getByRole("button", { name: "Confirm Settlement", exact: true }).click()
  ]);
  assert.equal(response.status(), 200);
  const ackAt = performance.now();
  await expect(modal).toBeHidden({ timeout: 10000 });
  const settleMs = await Promise.all(
    peers.map(async (peer) => {
      await expect(rowFor(peer.page)).toContainText("Issued", { timeout: 10000 });
      const elapsed = Math.round(performance.now() - ackAt);
      if (sockets.drop) await expect.poll(() => peer.counts.drops, { timeout: 10000 }).toBeGreaterThan(0);
      await expect.poll(() => peer.counts.transitionRenderedAt, { timeout: 10000 }).toBeDefined();
      return elapsed;
    })
  );
  await verifyPrivateWake(peers);
  record(healthyTransition ? "healthy settlement" : "quiet final settlement", {
    ackMs: Math.round(ackAt - submittedAt),
    peerVisibleAfterAckMs: settleMs
  });
}
try {
  const w = await open(true),
    page = w.page;
  const identity = await assertAuthoritativeOrganizationIdentity(page, w.requests, "admin", org);
  assert.equal(identity.restBase, db + "/rest/v1");
  const rows = (table, query) =>
    readRestRows(page, identity.restBase, identity.headers, table, { organization_id: "eq." + org, ...query });
  const owned = (table, select) => rows(table, { customer_name: "eq." + guest, select });
  if (closeUnbilled) {
    assert(process.env.F13_RUN_ID && /^session-[0-9a-f-]+$/.test(process.env.F13_UNBILLED_SESSION));
    await attestDistribution(w);
    const trace = fs
      .readFileSync(path.join(dir, "execute.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert(trace.some((r) => r.step === "admitted" && r.run === run));
    const commands = trace.filter(row => row.step === "admitted isolated fixture command");
    const failedMutation = process.env.F13_FAILED_CHECKOUT;
    assert.deepEqual(commands.map(row => row.name), failedMutation ? ["start_session", "commit_checkout_bill_v2"] : ["start_session"]);
    if (failedMutation) {
      assert.match(failedMutation, /^financial-[a-f0-9-]{36}$/);
      assert.equal(commands[1].mutationId, failedMutation);
      assert(trace.some(row => row.step === "failed" && row.sessionId === process.env.F13_UNBILLED_SESSION));
      assert(trace.some(row => row.step === "upstream command window" && row.mutationId === failedMutation && row.status === 500));
      const check = await page.request.post(identity.restBase + "/rpc/get_financial_mutation_result", {
        headers: identity.headers, data: { payload: { organization_id: org, mutation_id: failedMutation } },
        maxRetries: 0, maxRedirects: 0
      });
      assert([200, 204].includes(check.status()));
      const result = await check.text();
      assert(result === "" || result === "null");
      assert.deepEqual(await rows("operational_events", { "metadata->>mutation_id": "eq." + failedMutation, select: "id" }), []);
      record("verified failed checkout has no canonical result or operational event", { mutationId: failedMutation });
    }
    const entries = await owned("sessions", "id,status,station_id,closed_bill_id");
    assert.equal(entries.length, 1);
    const [source] = entries;
    assert.equal(source.id, process.env.F13_UNBILLED_SESSION);
    assert.equal(source.station_id, trace.find((r) => r.step === "admitted").stationId);
    assert.equal(source.status, "active");
    assert.equal(source.closed_bill_id, null);
    assert.deepEqual(await owned("bills", "id"), []);
    sessionId = source.id;
    armed = "commit_session_rejection";
    assert(await rejectSessionIfOpen(page, station, guest, run));
    const closed = await owned("sessions", "id,status,close_disposition,closed_bill_id");
    assert.deepEqual(closed, [
      { id: sessionId, status: "closed", close_disposition: "rejected", closed_bill_id: null }
    ]);
    assert.deepEqual(await owned("bills", "id"), []);
    assert.equal(commandCount, 1);
    record("unbilled fixture retired and reconciled", { sessionId, bills: 0, commandCount });
  } else if (finishSettlement) {
    assert(scenario === "settle" && localCandidate);
    const previous = fs
      .readFileSync(path.join(dir, "execute.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert(previous.some((row) => row.step === "failed"));
    if (process.env.F13_PREVIOUS_MANIFEST) {
      assert(process.env.F13_RUN_ID && process.env.F13_EXPECT_PENDING_BILL);
      const previousManifest = JSON.parse(fs.readFileSync(process.env.F13_PREVIOUS_MANIFEST, "utf8"));
      assert(/^[a-f0-9]{64}$/.test(previousManifest.sha));
      assert(
        previous.some(
          (r) => r.step === "admitted" && r.run === run && r.scenario === "settle" && r.origin === "hosted worker"
        )
      );
      assert(
        previous.some(
          (r) => r.step === "served candidate matches distribution" && r.candidateHash === previousManifest.sha
        )
      );
      assert(
        previous.some(
          (r) =>
            r.step === "failed" && r.committedBillId === process.env.F13_EXPECT_PENDING_BILL && r.commandCount === 2
        )
      );
      await attestDistribution(w);
      record("first settlement builds verified", { previousSha: previousManifest.sha, currentSha: candidateHash });
    } else {
      assert(
        previous.some(
          (row) => row.step === "admitted" && row.scenario === "settle" && row.candidateHash === candidateHash
        )
      );
    }
    assert.deepEqual(
      previous.filter((r) => r.step === "admitted isolated fixture command").map((r) => r.name),
      ["start_session", "commit_checkout_bill_v2"]
    );
    const sources = await owned("sessions", "id,closed_bill_id,status");
    assert.equal(sources.length, 1);
    const [closed] = sources;
    const bs = await owned("bills", "id,bill_number,amount_due,total,amount_paid,status");
    assert.equal(bs.length, 1);
    assert.equal(closed.status, "closed");
    assert.equal(closed.closed_bill_id, bs[0].id);
    assert(previous.some((row) => row.step === "upstream canonical checkout" && row.billId === bs[0].id));
    assert.equal(bs[0].status, "pending");
    if (process.env.F13_EXPECT_PENDING_BILL) assert.equal(bs[0].id, process.env.F13_EXPECT_PENDING_BILL);
    assert.equal(Number(bs[0].amount_paid), 0);
    assert(Number(bs[0].amount_due) > 0);
    assert.equal(Number(bs[0].amount_due), Number(bs[0].total));
    assert.deepEqual(await rows("payments", { bill_id: "eq." + bs[0].id, select: "id" }), []);
    committed = {
      bill_number: bs[0].bill_number,
      bill_id: bs[0].id,
      canonical_bill: { amountDue: Number(bs[0].amount_due) }
    };
    const peers = [];
    for (let i = 1; i < screens; i++) peers.push(await open(false, i + 1));
    await Promise.all(
      peers.map(async (peer) => {
        await peer.page.getByRole("button", { name: "Bill Register", exact: true }).click();
        const search = peer.page.getByPlaceholder("Search bill #, customer name or phone...");
        if (registerScope === "fixture") await search.fill(guest);
        else await expect(search).toHaveValue("");
        await expect.poll(() => peer.counts.joins).toBeGreaterThan(0);
      })
    );
    await settleFixture(page, peers);
    assert.equal(commandCount, 1);
    const paid = await owned("bills", "id,status,amount_paid,total,amount_due");
    assert.equal(paid.length, 1);
    assert.equal(paid[0].status, "issued");
    assert.equal(Number(paid[0].amount_due), 0);
    const payments = await rows("payments", { bill_id: "eq." + committed.bill_id, select: "id,amount" });
    assert.equal(payments.length, 1);
    assert.equal(Number(payments[0].amount), Number(bs[0].total));
    record("first settlement postflight confirmed", { billId: committed.bill_id, payments: 1, candidateHash });
  } else if (inspectSettleIntent) {
    await attestDistribution(w);
    const fixture = process.env.F13_PENDING_FIXTURE;
    assert.match(fixture, /^f13-[a-z0-9-]{6,48}$/);
    const original = fs
      .readFileSync(path.join("test-artifacts", fixture, "execute.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      original.filter((e) => e.step === "admitted isolated fixture command").map((e) => e.name),
      ["start_session", "commit_checkout_bill_v2"]
    );
    const list = await rows("bills", {
      customer_name: "eq.QA " + fixture,
      select: "id,bill_number,status,amount_due,total,amount_paid"
    });
    assert.equal(list.length, 1);
    const [b] = list;
    assert(original.some((e) => e.step === "upstream canonical checkout" && e.billId === b.id));
    assert.equal(b.status, "pending");
    assert.equal(Number(b.amount_paid), 0);
    assert.equal(Number(b.amount_due), Number(b.total));
    assert.deepEqual(await rows("payments", { bill_id: "eq." + b.id, select: "id" }), []);
    const start = performance.now();
    page.on("request", (r) => {
      const endpoint = new URL(r.url()).pathname.split("/").at(-1);
      if (!["read_peer_register_list", "read_peer_bill_detail"].includes(endpoint)) return;
      const q = r.postDataJSON();
      record("scoped read while opening settlement", {
        endpoint,
        filtered: q.p_query?.pattern === "%" + b.bill_number + "%",
        selected: q.p_bill_id === b.id,
        ms: Math.round(performance.now() - start)
      });
    });
    const row = page.locator(".bill-register-list-scroll tbody tr").filter({ hasText: b.bill_number });
    const modal = page.getByRole("dialog", { name: "Settle Bill - " + b.bill_number, exact: true });
    await page.getByRole("button", { name: "Bill Register", exact: true }).click();
    await expect(row).toBeVisible();
    const search = page.getByPlaceholder("Search bill #, customer name or phone...");
    if (process.env.F13_DELAY_READONLY_DETAIL === "yes") {
      await expect(page.getByTitle("Receipt preview for " + b.bill_number, { exact: true })).toBeVisible();
      holdNextTargetDetail = b.id;
    }
    await search.fill(b.bill_number);
    await row.getByRole("button", { name: "Settle", exact: true }).click();
    const clickedAt = performance.now();
    record("immediate row settle click", { ms: Math.round(clickedAt - start) });
    let opened = true;
    try {
      await expect(modal).toBeVisible({ timeout: 2500 });
    } catch {
      opened = false;
    }
    record("immediate action observed", { opened, waitMs: Math.round(performance.now() - clickedAt) });
    if (!opened) {
      await expect(row).toHaveCount(1);
      await row.getByRole("button", { name: "Settle", exact: true }).click();
      await expect(modal).toBeVisible();
      record("stable-query control opened settlement");
    }
    await expect(modal.getByRole("button", { name: /^Pay Full Amount/ })).toBeVisible();
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    assert.deepEqual(await rows("payments", { bill_id: "eq." + b.id, select: "id" }), []);
    assert.equal(commandCount, 0);
    record("settle intent inspected without submission", { openedOnFirstClick: opened, financialCommands: 0 });
  } else if (inspectLinked) {
    await attestDistribution(w);
    const fixture = process.env.F13_LINKED_FIXTURE;
    assert.match(fixture, /^f01-[a-z0-9-]{6,50}$/);
    const bills = await rows("bills", {
      customer_name: "eq.QA " + fixture,
      select: "id,bill_number,total,amount_paid,amount_due,status"
    });
    assert(bills.length >= 3 && bills.length < 20);
    const payments = await rows("payments", {
      bill_id: "in.(" + bills.map((b) => b.id).join(",") + ")",
      select: "id,bill_id,related_checkout_bill_id,amount"
    });
    const linked = payments.filter((p) => p.related_checkout_bill_id);
    const target = bills.find((b) => linked.filter((p) => p.related_checkout_bill_id === b.id).length >= 2);
    assert(target, "Expected previously reconciled QA checkout paying multiple earlier bills");
    const older = linked
      .filter((p) => p.related_checkout_bill_id === target.id)
      .map((p) => bills.find((b) => b.id === p.bill_id));
    assert(older.every((b) => b && Number(b.amount_due) === 0 && b.status === "issued"));
    assert.equal(Number(target.amount_paid), Number(target.total));
    const openingDom = {};
    let openedAt;
    await monitorOpeningDom(page, openingDom, () => openedAt);
    openedAt = performance.now();
    await page.getByRole("button", { name: "Bill Register", exact: true }).click();
    const table = page
      .locator(".bill-register-list-scroll table")
      .filter({ has: page.getByRole("columnheader", { name: "Bill #", exact: true }) });
    const visibleNumbers = () => table.locator("tbody tr td:first-child strong").allTextContents();
    await expect.poll(async () => (await visibleNumbers()).length).toBe(50);
    const first = await visibleNumbers();
    const preview = (number) => page.getByTitle("Receipt preview for " + number, { exact: true });
    await expect(preview(first[0])).toBeVisible();
    await expect.poll(() => openingDom.receiptMs).toBeDefined();
    record("linked inspection initial DOM", { ...openingDom });
    await page.getByRole("button", { name: "Load More Bills", exact: true }).click();
    await expect.poll(async () => (await visibleNumbers()).length).toBeGreaterThan(50);
    const expanded = await visibleNumbers();
    assert.deepEqual(expanded.slice(0, 50), first);
    assert.equal(new Set(expanded).size, expanded.length);
    const search = page.getByPlaceholder("Search bill #, customer name or phone...");
    await search.fill(target.bill_number);
    await expect.poll(visibleNumbers).toEqual([target.bill_number]);
    const targetPreview = preview(target.bill_number);
    await expect(targetPreview).toBeVisible();
    for (const b of older) await expect(targetPreview).toHaveAttribute("srcdoc", new RegExp(b.bill_number));
    const targetRow = table.locator("tbody tr").filter({ hasText: target.bill_number });
    await targetRow.getByRole("button", { name: "Void", exact: true }).click();
    const voidDialog = page.getByRole("dialog", { name: "Void or Refund - " + target.bill_number, exact: true });
    await expect(voidDialog).toBeVisible();
    await voidDialog.getByRole("button", { name: "Close", exact: true }).click();
    await targetRow.getByRole("button", { name: "Replace", exact: true }).click();
    const replaceDialog = page.getByRole("dialog", { name: "Replace Issued Bill", exact: true });
    await expect(replaceDialog).toBeVisible();
    await expect(replaceDialog).toContainText(target.bill_number);
    await replaceDialog.getByRole("button", { name: "Close", exact: true }).click();
    await search.fill(older[0].bill_number);
    await expect.poll(visibleNumbers).toEqual([older[0].bill_number]);
    await expect(preview(older[0].bill_number)).toBeVisible();
    await expect(targetPreview).toHaveCount(0);
    await page.getByRole("button", { name: "Live Dashboard", exact: true }).click();
    await page.getByRole("button", { name: "Bill Register", exact: true }).click();
    await search.fill(target.bill_number);
    await expect.poll(visibleNumbers).toEqual([target.bill_number]);
    for (const b of older) await expect(targetPreview).toHaveAttribute("srcdoc", new RegExp(b.bill_number));
    assert.equal(commandCount, 0);
    record("linked receipt and paging verified", {
      pages: [first.length, expanded.length],
      linkedBills: older.length,
      financialCommands: commandCount
    });
  } else if (postflight) {
    const sessions = await owned("sessions", "id,closed_bill_id,status"),
      bills = await owned("bills", "id,bill_number,total,amount_due,amount_paid,status");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].status, "closed");
    assert.equal(bills.length, 1);
    const [bill] = bills;
    assert.equal(sessions[0].closed_bill_id, bill.id);
    assert.equal(Number(bill.amount_due), 0);
    const pay = await rows("payments", { bill_id: "eq." + bill.id, select: "id,amount" });
    assert.equal(pay.length, 1);
    assert.equal(Number(pay[0].amount), Number(bill.total));
    record("postflight confirmed", { billId: bill.id, sessionId: sessions[0].id, payments: 1 });
    if (inspectRegister) {
      const peer = await open(false);
      await peer.page.getByRole("button", { name: "Bill Register", exact: true }).click();
      await peer.page.getByPlaceholder("Search bill #, customer name or phone...").fill(guest);
      const row = peer.page.locator(".bill-register-list-scroll tbody tr").filter({ hasText: bill.bill_number });
      await expect(row).toBeVisible();
      const cells = await row.locator("td").allInnerTexts();
      record("fresh profile scoped financial fields", {
        billNumber: bill.bill_number,
        displayBillNumber: cells[0],
        total: cells[5],
        paid: cells[6],
        due: cells[7],
        status: cells[8],
        count: cells.length,
        dbTotal: bill.total,
        dbPaid: bill.amount_paid,
        dbDue: bill.amount_due,
        dbStatus: bill.status
      });
    }
  } else {
    const [stations, sessions, bills] = await Promise.all([
      rows("stations", { name: "eq." + station, select: "id,active,mode" }),
      owned("sessions", "id"),
      owned("bills", "id")
    ]);
    assert.equal(stations.length, 1);
    assert.ok(stations[0].active);
    assert.equal(stations[0].mode, "timed");
    stationId = stations[0].id;
    assert.deepEqual(sessions, []);
    assert.deepEqual(bills, []);
    await expect(stationCard(page, station)).toContainText("Available");
    record("admitted", {
      stationId,
      run,
      screens,
      scenario,
      candidateHash,
      healthyTransition,
      registerScope,
      origin: localCandidate ? "loopback candidate" : "hosted worker"
    });
    if (preflight && process.env.F13_READ_BASELINE === "yes") {
      const view = async (p_view, p_query, p_digest) => {
        const started = performance.now();
        const r = await page.request.post(identity.restBase + "/rpc/read_peer_view", {
          headers: identity.headers,
          data: { p_org: org, p_view, p_query, p_digest }
        });
        assert.equal(r.status(), 200);
        const bytes = await r.body(),
          value = JSON.parse(bytes.toString());
        assert.match(value.digest, /^[a-f0-9]{64}$/);
        return {
          ms: Math.round(performance.now() - started),
          digest: value.digest,
          changed: value.projection !== null,
          bytes: bytes.length
        };
      };
      const probes = [
        ["floor", { sessions: [], tabs: [] }],
        ["register", { limit: 50 }]
      ];
      for (const [name, q] of probes) {
        const seed = await view(name, q, null);
        assert.ok(seed.changed);
        for (const n of [2, 5, 6]) {
          const result = await Promise.all(Array.from({ length: n }, () => view(name, q, seed.digest)));
          record("read-only projection baseline", {
            view: name,
            requests: n,
            initialBytes: seed.bytes,
            returnedBytes: result.map((x) => x.bytes),
            changed: result.map((x) => x.changed),
            ms: result.map((x) => x.ms)
          });
        }
      }
    }
    if (!preflight) {
      await attestDistribution(w);
      const peers = await Promise.all(Array.from({ length: screens - 1 }, (_, index) => open(false, index + 2)));
      for (const peer of peers) {
        if (scenario === "reject") {
          await expect.poll(() => peer.counts.joins).toBeGreaterThan(0);
          continue;
        }
        let registerOpenedAt;
        const openingDom = {};
        const openingRequests = [];
        const onOpeningResponse = (res) => {
          const u = new URL(res.url());
          if (u.origin === db && u.pathname.startsWith("/rest/v1/") && res.ok()) {
            const receivedAfterOpenMs = Math.round(performance.now() - registerOpenedAt);
            openingRequests.push(
              res
                .body()
                .then((body) => ({
                  resource: u.pathname.replace("/rest/v1/", ""),
                  decodedBytes: body.length,
                  receivedAfterOpenMs
                }))
                .catch(() => ({ resource: u.pathname.replace("/rest/v1/", ""), decodedBytes: null }))
            );
          }
        };
        const sampleOpening = registerScope === "unfiltered" && peer === peers[0];
        if (sampleOpening) {
          await monitorOpeningDom(peer.page, openingDom, () => registerOpenedAt);
          peer.page.on("response", onOpeningResponse);
        }
        registerOpenedAt = performance.now();
        await peer.page.getByRole("button", { name: "Bill Register", exact: true }).click();
        if (sampleOpening) {
          await expect(
            peer.page
              .locator(".bill-register-list-scroll tbody tr")
              .filter({ has: peer.page.locator("td strong") })
              .first()
          ).toBeVisible();
          const visibleMs = Math.round(performance.now() - registerOpenedAt);
          await expect.poll(() => peer.counts.billReads, { timeout: 12000 }).toBeGreaterThan(0);
          await expect
            .poll(
              () =>
                peer.page.evaluate(() =>
                  window.__GP_PEER_CHECKS__?.getSamples().some((s) => s.view === "register" && s.status === "changed")
                ),
              { timeout: 12000 }
            )
            .toBeTruthy();
          const initialBill = await peer.page
            .locator(".bill-register-list-scroll tbody tr td:first-child strong")
            .first()
            .innerText();
          await expect(peer.page.getByTitle("Receipt preview for " + initialBill, { exact: true })).toBeVisible();
          const receiptReadyMs = Math.round(performance.now() - registerOpenedAt);
          peer.page.off("response", onOpeningResponse);
          record("first unfiltered register open", {
            visibleMs,
            receiptReadyMs,
            actualDom: openingDom,
            resources: await Promise.all(openingRequests)
          });
        }
        const search = peer.page.getByPlaceholder("Search bill #, customer name or phone...");
        if (registerScope === "fixture") await search.fill(guest);
        else await expect(search).toHaveValue("");
        await expect.poll(() => peer.counts.joins).toBeGreaterThan(0);
        await expect.poll(() => peer.counts.billReads, { timeout: 12000 }).toBeGreaterThan(0);
      }
      armed = "start_session";
      await startSession(page, station, guest);
      const [s] = await owned("sessions", "id,status,started_at");
      assert.equal(s.status, "active");
      sessionId = s.id;
      if (scenario === "reject") {
        await Promise.all(
          peers.map((p) => expect(stationCard(p.page, station)).toContainText(guest, { timeout: 10000 }))
        );
        await monitorTransition(peers, "reject", station);
        sockets.drop = !healthyTransition;
        armed = "commit_session_rejection";
        const t = performance.now();
        const ack = page.waitForResponse(
          (r) => r.url().endsWith("/rpc/commit_session_rejection") && r.request().method() === "POST"
        );
        let rejectDialogAt;
        page.once("dialog", () => {
          rejectDialogAt = performance.now();
        });
        const acted = rejectSessionIfOpen(page, station, guest, run);
        const response = await ack;
        assert.equal(response.status(), 200);
        const acknowledged = performance.now();
        const times = await Promise.all(
          peers.map(async (p) => {
            await expect(stationCard(p.page, station)).toContainText("Available", { timeout: 10000 });
            if (sockets.drop) await expect.poll(() => p.counts.drops, { timeout: 10000 }).toBeGreaterThan(0);
            await expect.poll(() => p.counts.transitionRenderedAt, { timeout: 10000 }).toBeDefined();
            return Math.round(performance.now() - acknowledged);
          })
        );
        assert.ok(await acted);
        const sourceSessions = await owned("sessions", "id,status,close_disposition,closed_bill_id");
        assert.equal(sourceSessions.length, 1);
        const [closed] = sourceSessions;
        assert.equal(closed.id, sessionId);
        assert.equal(closed.status, "closed");
        assert.equal(closed.close_disposition, "rejected");
        assert.equal(closed.closed_bill_id, null);
        assert.deepEqual(await owned("bills", "id"), []);
        assert.equal(commandCount, 2);
        record("verified normalized rejection", {
          sessionId,
          commandCount,
          ackMs: Math.round(acknowledged - t),
          dialogToAckMs: Math.round(acknowledged - rejectDialogAt),
          peerVisibleAfterAckMs: times,
          suppressed: sockets.suppressed
        });
      } else {
        const manage = await openManagedSession(page, station);
        // Advance elapsed time without mutating station/session timestamps or venue settings.
        const elapsed = Date.now() - Date.parse(s.started_at);
        if (elapsed < 61000) await page.waitForTimeout(61000 - elapsed);
        await manage.getByRole("button", { name: "Proceed to Checkout", exact: true }).click();
        const checkout = page.getByRole("dialog", { name: "Close Session Bill", exact: true });
        if (scenario === "settle")
          await checkout
            .locator("label")
            .filter({ hasText: "Payment Mode" })
            .locator("select")
            .selectOption("deferred");
        await Promise.all(
          peers.map(async (peer, index) => {
            await peer.page.exposeFunction("f13Rendered", (browserDomUtc) => {
              peer.counts.renderedAt ??= performance.now();
              record("peer rendered checkout", {
                screen: index + 2,
                notificationSuppressed: sockets.drop,
                browserDomUtc,
                elapsedSinceCanonicalResponseMs: observedCanonicalAt
                  ? Math.round(peer.counts.renderedAt - observedCanonicalAt)
                  : null,
                eventToDomMs: peer.counts.eventAt ? Math.round(peer.counts.renderedAt - peer.counts.eventAt) : null
              });
            });
            await peer.page.evaluate((guest) => {
              const monitor = new MutationObserver(() => {
                for (const row of document.querySelectorAll(".bill-register-list-scroll tbody tr")) {
                  if (row.getBoundingClientRect().height > 0 && row.innerText.includes(guest)) {
                    monitor.disconnect();
                    void window.f13Rendered(new Date().toISOString());
                    break;
                  }
                }
              });
              monitor.observe(document.body, { childList: true, subtree: true, characterData: true });
            }, guest);
          })
        );
        sockets.drop = scenario === "issue";
        armed = "commit_checkout_bill_v2";
        const t = performance.now();
        const traceStarted = Date.now();
        const [ack] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r
                .url()
                .endsWith(
                  ["lost-ack", "rollback"].includes(scenario)
                    ? "/rpc/get_financial_mutation_result"
                    : "/rpc/commit_checkout_bill_v2"
                ) && r.request().method() === "POST"
          ),
          checkout.getByRole("button", { name: "Issue Bill", exact: true }).click()
        ]);
        if (scenario === "rollback") {
          assert.equal(ack.status(), 503);
          const pending = () =>
            page.evaluate(() =>
              Object.keys(localStorage)
                .filter((k) => k.startsWith("gp/financial-recovery/v1/"))
                .map((k) => JSON.parse(localStorage.getItem(k)).id)
            );
          assert.deepEqual(await pending(), [committed.mutation_id]);
          const outbox = () =>
            page.evaluate(() =>
              Object.keys(localStorage)
                .filter((k) => k.startsWith("bp-receipt-outbox-v1:"))
                .sort()
            );
          const printedBefore = await outbox();
          switchRollback();
          const [status] = await Promise.all([
            page.waitForResponse((r) => r.url().endsWith("/rpc/get_financial_mutation_result") && r.status() === 200, {
              timeout: 45000
            }),
            page.reload({ waitUntil: "domcontentloaded" })
          ]);
          assert.equal(status.status(), 200);
          const scripts = await page
            .locator("script[src]")
            .evaluateAll((els) => els.map((el) => new URL(el.src).pathname));
          assert(scripts.includes(rollbackEntry));
          await expect.poll(pending, { timeout: 45000 }).toEqual([]);
          assert.deepEqual(await outbox(), printedBefore);
          assert.equal(commandCount, 2);
          record("original operation recovered on same-origin rollback", {
            mutationId: committed.mutation_id,
            originalSha: candidateHash,
            rollbackSha: rollbackHash,
            extraPrintJobs: 0
          });
        } else assert.equal(ack.status(), 200);
        const acknowledged = performance.now();
        const times = await Promise.all(
          peers.map(async (peer) => {
            await expect(peer.page.getByText(committed.bill_number, { exact: true }).first()).toBeVisible({
              timeout: 10000
            });
            if (scenario === "issue") {
              const elapsed = Math.round(performance.now() - acknowledged);
              await expect.poll(() => peer.counts.drops, { timeout: 10000 }).toBeGreaterThan(0);
              return elapsed;
            }
            return Math.round(performance.now() - acknowledged);
          })
        );
        await verifyPrivateWake(peers);
        await expect(checkout).toBeHidden({ timeout: 10000 });
        if (scenario === "issue") assert.ok(faultedReads > 0, "writer post-commit read was not fault-injected");
        failHydration = false;
        record("issue peer observation", {
          screens,
          ackMs: Math.round(acknowledged - t),
          peerVisibleAfterAckMs: times,
          registerWaterfall: peers.map((peer) =>
            [...peer.counts.registerRequests.values()]
              .filter((r) => r.start >= t - 1000)
              .map((r) => ({
                startFromCommandMs: Math.round(r.start - t),
                endFromCommandMs: r.end ? Math.round(r.end - t) : null,
                eventToRequestMs: peer.counts.eventAt ? Math.round(r.start - peer.counts.eventAt) : null,
                responseToRenderMs: r.end && peer.counts.renderedAt ? Math.round(peer.counts.renderedAt - r.end) : null
              }))
          ),
          registerReadSamples: await Promise.all(
            peers.map((peer) =>
              peer.page.evaluate(
                (since) =>
                  (window.__GP_PEER_CHECKS__?.getSamples() ?? [])
                    .filter((sample) => sample.view === "register" && sample.at >= since)
                    .map(({ status, durationMs, bytes }) => ({ status, durationMs, bytes })),
                traceStarted
              )
            )
          )
        });
        if (registerScope === "unfiltered") {
          // Observe the detail response and a full quiet check separately from the DOM timing above.
          await page.waitForTimeout(5500);
          record("register list and detail network window", {
            durationMs: Math.round(performance.now() - t),
            peers: peers.map((peer) =>
              peer.rpcSamples
                .filter((row) => row.receivedAt >= t)
                .map(({ receivedAt, ...sample }) => ({ ...sample, fromCommandMs: Math.round(receivedAt - t) }))
            )
          });
        }
        if (scenario === "settle") {
          await settleFixture(page, peers);
        }
        assert.equal(commandCount, scenario === "settle" ? 3 : 2);
        const sourceSessions = await owned("sessions", "id,status,closed_bill_id");
        assert.equal(sourceSessions.length, 1);
        const [closed] = sourceSessions;
        const bs = await owned("bills", "id,total,amount_paid,amount_due");
        assert.equal(bs.length, 1);
        assert.equal(closed.status, "closed");
        assert.equal(closed.closed_bill_id, bs[0].id);
        assert.equal(bs[0].id, committed.bill_id);
        assert.equal(Number(bs[0].amount_due), 0);
        assert.equal(Number(bs[0].amount_paid), Number(bs[0].total));
        const pays = await rows("payments", { bill_id: "eq." + committed.bill_id, select: "id,amount" });
        assert.equal(pays.length, 1);
        assert.equal(Number(pays[0].amount), Number(bs[0].total));
        record("independent reconciled result", {
          commandCount,
          screens,
          ackMs: Math.round(acknowledged - t),
          peerVisibleAfterAckMs: times,
          eventToRenderedMs: peers.map((p) =>
            p.counts.renderedAt && p.counts.eventAt ? Math.round(p.counts.renderedAt - p.counts.eventAt) : null
          ),
          faultedReads,
          suppressed: sockets.suppressed,
          billId: bs[0].id,
          payments: pays.length
        });
      }
    }
  }
  console.log("PASS F13", preflight ? "preflight" : localCandidate ? "local candidate + staging DB" : "hosted", dir);
} catch (e) {
  record("failed", {
    error: String(e.message).split("\n")[0].slice(0, 500),
    sessionId,
    committedBillId: committed?.bill_id,
    commandCount
  });
  throw e;
} finally {
  await browser.close();
  if (localServer) await new Promise((resolve) => localServer.close(resolve));
  fs.closeSync(fd);
}

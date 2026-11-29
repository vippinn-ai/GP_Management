// Run from the repository root with E2E_RUN_ID, F07_STAGING_RUN_DIR and F07_EXPECTED_ASSET_SHA256.
// The account provisioning script must already have verified the two temporary roles.
// Set F07_REJECTION_TARGET=customer_tab to run the consumables-tab flow.
// Supply the phase (baseline, candidate or recovery) and a fresh trial suffix.
// For a flag-off recovery rehearsal, set F07_ROLLBACK_DIST and F07_ROLLBACK_SHA256.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { prepareCustomerTab } = require("./staging-customer-tab-rejection.cjs");
const { chromium } = require(path.resolve("node_modules/playwright"));
(async () => {
  const {
    parseEnvFile,
    assertStagingBaseUrl,
    assertStagingSupabaseEnvironment,
    STAGING_PROJECT_REF,
    PRODUCTION_PROJECT_REF,
    STAGING_MUTATION_CONFIRMATION
  } = await import(path.resolve("scripts/playwright-staging-env.mjs"));
  const dir = path.resolve(process.env.F07_STAGING_RUN_DIR || "."),
    params = (file) => parseEnvFile(path.join(dir, file)),
    config = params(".env.staging"),
    env = params(".env.e2e.local"),
    roles = params(".env.e2e.roles.local");
  assertStagingSupabaseEnvironment(config, true);
  assert.equal(env.E2E_CONFIRM_STAGING_MUTATIONS, STAGING_MUTATION_CONFIRMATION);
  assert.match(process.env.E2E_RUN_ID || "", /^[a-zA-Z0-9_-]{6,48}$/);
  assert.equal(roles.E2E_RUN_ID, process.env.E2E_RUN_ID);
  assert.equal(roles.E2E_ROLE_ACCOUNT_STATE, "active");
  const base = assertStagingBaseUrl(env.E2E_BASE_URL),
    db = "https://" + STAGING_PROJECT_REF + ".supabase.co",
    station = "Playstation";
  const kind = process.argv[2],
    run = process.argv[3];
  assert(["baseline", "candidate", "recovery"].includes(kind) && run && /^[a-z0-9-]{1,18}$/.test(run));
  const target = process.env.F07_REJECTION_TARGET || "session";
  assert(["session", "customer_tab"].includes(target));
  const isTab = target === "customer_tab";
  const legacyRpc = isTab ? "reject_customer_tab" : "reject_session";
  const candidateRpc = isTab ? "commit_customer_tab_rejection" : "commit_session_rejection";
  const expectedRpc = kind === "baseline" ? legacyRpc : candidateRpc;
  const fixture = (isTab ? "F07 Tab " : "F07 Reject ") + process.env.E2E_RUN_ID + " " + kind + " " + run,
    report = { fixture, stageRef: STAGING_PROJECT_REF, startedAt: new Date().toISOString(), steps: [] };
  const out = path.join(dir, kind + "-" + run + ".json");
  fs.writeFileSync(out, "{}", { flag: "wx" });
  const record = (s) => {
    report.steps.push(s);
    fs.writeFileSync(out, JSON.stringify(report, null, 2));
    console.log(s);
  };
  const html = await (await fetch(base, { redirect: "error" })).text();
  report.entry = html.match(/<script[^>]+src=["'](\/assets\/index-[^"']+\.js)["']/)?.[1];
  assert(report.entry);
  const bundle = await (await fetch(new URL(report.entry, base), { redirect: "error" })).text();
  assert(bundle.includes(STAGING_PROJECT_REF) && !bundle.includes(PRODUCTION_PROJECT_REF));
  report.buildSha256 = crypto.createHash("sha256").update(bundle).digest("hex");
  assert.match(process.env.F07_EXPECTED_ASSET_SHA256 || "", /^[a-f0-9]{64}$/);
  assert.equal(
    report.buildSha256,
    process.env.F07_EXPECTED_ASSET_SHA256,
    "The served module differs from the intended release"
  );
  record("verified served module and staging project");
  let rollbackBuild;
  if (process.env.F07_ROLLBACK_DIST || process.env.F07_ROLLBACK_SHA256) {
    assert.equal(kind, "recovery");
    const dist = fs.realpathSync(process.env.F07_ROLLBACK_DIST);
    const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
    const entry = html.match(/<script[^>]+src=["'](\/assets\/index-[^"']+\.js)["']/)?.[1];
    assert(entry && entry !== report.entry);
    const content = fs.readFileSync(path.join(dist, entry));
    assert(content.includes(STAGING_PROJECT_REF) && !content.includes(PRODUCTION_PROJECT_REF));
    const sha256 = crypto.createHash("sha256").update(content).digest("hex");
    assert.match(process.env.F07_ROLLBACK_SHA256 || "", /^[a-f0-9]{64}$/);
    assert.equal(sha256, process.env.F07_ROLLBACK_SHA256);
    rollbackBuild = { dist, entry, sha256 };
  }
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    let observerSocket,
      observerServer,
      disconnected = false,
      joined = false;
    const pages = await Promise.all(
      ["MANAGER", "RECEPTIONIST"].map(async (role) => {
        const ctx = await browser.newContext({ baseURL: base, timezoneId: "Asia/Calcutta", locale: "en-IN" });
        await ctx.route("**/*", (r) =>
          [new URL(base).origin, db].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort()
        );
        if (kind === "recovery" && role === "RECEPTIONIST") {
          await ctx.routeWebSocket("wss://" + STAGING_PROJECT_REF + ".supabase.co/**", (ws) => {
            if (disconnected) {
              ws.close({ code: 1001 });
              return;
            }
            observerSocket = ws;
            observerServer = ws.connectToServer();
            observerServer.onMessage((msg) => {
              if (
                String(msg).includes("phx_reply") &&
                String(msg).includes('"postgres_changes"') &&
                String(msg).includes('"ok"')
              )
                joined = true;
              ws.send(msg);
            });
          });
        }
        const p = await ctx.newPage();
        p.setDefaultTimeout(30000);
        let headers;
        p.on("request", async (r) => {
          if (!headers && r.url().startsWith(db + "/rest/v1/")) {
            const h = await r.allHeaders();
            if (h.authorization) headers = { authorization: h.authorization, apikey: h.apikey };
          }
        });
        await p.goto("/");
        assert.equal(await p.locator("script[type=module][src]").first().getAttribute("src"), report.entry);
        await p.getByLabel("Username", { exact: true }).fill(roles["E2E_" + role + "_USER"]);
        await p.getByLabel("Password", { exact: true }).fill(roles["E2E_" + role + "_PASSWORD"]);
        await p.getByRole("button", { name: "Sign In", exact: true }).click();
        await p
          .getByText(/^Synced(?:\s|$)/)
          .first()
          .waitFor();
        assert(headers);
        const a = await p.request.post(db + "/rest/v1/rpc/current_user_org_role", {
          headers,
          data: { target_organization_id: "org-primary" }
        });
        assert(a.ok());
        assert.equal(await a.json(), role.toLowerCase());
        return { p, headers };
      })
    );
    const [{ p: a, headers }, { p: b }] = pages;
    const read = async (table, params) => {
      const r = await a.request.get(db + "/rest/v1/" + table, { headers, params });
      assert(r.ok(), table + " " + r.status());
      return r.json();
    };
    const rows = () =>
      read(isTab ? "customer_tabs" : "sessions", {
        organization_id: "eq.org-primary",
        customer_name: "eq." + fixture,
        select: "id,status,close_disposition,close_reason,closed_bill_id"
      });
    const version = async () => (await read("app_state", { id: "eq.primary", select: "version" }))[0].version;
    async function prepareSession() {
      const card = (p) =>
        p.locator("article.station-card").filter({ has: p.getByRole("heading", { name: station, exact: true }) });
      assert.equal((await rows()).length, 0);
      await Promise.all([a, b].map((p) => card(p).getByRole("button", { name: "Start", exact: true }).waitFor()));
      record("distinct operators verified and fixture absent");
      await card(a).getByRole("button", { name: "Start", exact: true }).click();
      const f = a.getByRole("dialog", { name: "Start New Session" });
      await f.getByLabel("Customer Name", { exact: true }).fill(fixture);
      await f.getByRole("button", { name: "Start Session", exact: true }).click();
      await Promise.all([a, b].map((p) => card(p).getByText(fixture, { exact: true }).waitFor()));
      await a
        .locator(".sync-detail-card")
        .getByText(/^Synced/)
        .waitFor();
      const initial = await rows();
      assert.equal(initial.length, 1);
      assert.notEqual(initial[0].status, "closed");
      report.sessionId = initial[0].id;

      record("both terminals saw exact synthetic session");
      await card(a).getByRole("button", { name: "Manage", exact: true }).click();
      const d = a.getByRole("dialog", { name: station, exact: true });
      return {
        id: report.sessionId,
        rejectButton: d.getByRole("button", { name: "Reject Session", exact: true }),
        isPresent: async () => (await card(b).innerText()).includes(fixture),
        waitClosed: (p) => card(p).getByRole("button", { name: "Start", exact: true }).waitFor({ timeout: 60000 })
      };
    }
    const flow = isTab
      ? await prepareCustomerTab({ a, b, db, read, rows, fixture, report, record })
      : await prepareSession();
    report.versionBefore = await version();
    const reason = (isTab ? "Staging F07 tab rejection " : "Staging F07 rejection ") + run;
    const otherRpc = kind === "baseline" ? candidateRpc : legacyRpc;
    let wrongRouteAttempts = 0;
    const blockUnexpectedRejection = (route) => {
      if (route.request().method() !== "POST") return route.continue();
      wrongRouteAttempts++;
      return route.abort();
    };
    await a.route(db + "/rest/v1/rpc/" + otherRpc, blockUnexpectedRejection);
    if (isTab) await a.route(db + "/rest/v1/rpc/reject_customer_tab_v2", blockUnexpectedRejection);
    const endpoint = db + "/rest/v1/rpc/" + expectedRpc;
    function assertOwnedCommand(request) {
      const command = request.postDataJSON()?.payload;
      assert(
        command &&
          command.organization_id === "org-primary" &&
          command.mutation_kind === (isTab ? "rejectCustomerTab" : "rejectSession") &&
          command.entity_type === target &&
          command.entity_id === flow.id,
        "Command targets a different fixture"
      );
      if (kind === "baseline") {
        const legacyEntity = isTab ? command.payload?.tab : command.payload?.session;
        assert(
          legacyEntity?.id === flow.id &&
            legacyEntity?.customerName === fixture &&
            legacyEntity?.closeReason === reason &&
            command.payload?.auditLog?.entityId === flow.id,
          "Legacy command does not match the staging fixture"
        );
      } else {
        assert.equal(command.payload?.reason, reason, "Command reason does not match the staging trial");
      }
    }
    await a.route(endpoint, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      try {
        assertOwnedCommand(route.request());
      } catch {
        wrongRouteAttempts++;
        return route.abort();
      }
      return route.continue();
    });
    let commands = 0;
    let start;
    a.on("request", (r) => {
      if (r.method() === "POST" && r.url() === db + "/rest/v1/rpc/" + expectedRpc) {
        commands++;
        report.requestMs = Math.round(performance.now() - start);
      }
    });
    a.on("dialog", async (dlg) => {
      if (dlg.type() === "prompt" && /reason.*reject/i.test(dlg.message())) return dlg.accept(reason);
      report.unexpectedDialog = dlg.message();
      await dlg.dismiss();
    });
    if (kind === "recovery") {
      assert(joined && observerSocket && observerServer, "observer must be subscribed before disconnect");
      disconnected = true;
      await b.context().setOffline(true);
      await observerSocket.close({ code: 1001 });
      await observerServer.close({ code: 1001 });
      await b.getByText("Offline fallback", { exact: true }).waitFor();
      let saved, original, notify;
      const firstOutcome = new Promise((resolve) => {
        notify = resolve;
      });
      await a.route(endpoint, async (route) => {
        const req = route.request();
        if (req.method() !== "POST") return route.fallback();
        try {
          assertOwnedCommand(req);
          if (saved) {
            assert.deepEqual(req.postDataJSON(), original, "Only the identical lost command may be retried");
            return route.fallback();
          }
          assert(!original, "Duplicate in-flight command");
          original = req.postDataJSON();
          const result = await route.fetch({ maxRetries: 0 });
          saved = await result.json();
          assert(result.ok() && saved.event_id && !saved.idempotent);
          await route.abort("failed");
          notify({ committed: true });
        } catch (e) {
          await route.abort().catch(() => {});
          notify({ error: e.message });
        }
      });
      start = performance.now();
      const click = flow.rejectButton.click();
      const observed = await Promise.race([
        firstOutcome,
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve({ error: "no intercepted commit" }), 35000);
          timer.unref();
        })
      ]);
      assert(observed.committed, observed.error);
      await click;
      assert(await flow.isPresent(), "observer applied a release while disconnected");
      disconnected = false;
      const reconnectStart = performance.now();
      await b.context().setOffline(false);
      const observerRecovered = flow.waitClosed(b).then(() => {
        report.reconnectMs = Math.round(performance.now() - reconnectStart);
      });
      const retry = a.locator(".sync-detail-card").getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor();
      if (rollbackBuild) {
        await a.route(new URL(base).origin + "/**", async (route) => {
          const name = decodeURIComponent(new URL(route.request().url()).pathname);
          const file = path.resolve(rollbackBuild.dist, "." + (name === "/" ? "/index.html" : name));
          if (!file.startsWith(rollbackBuild.dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile())
            return route.abort();
          return route.fulfill({ path: file });
        });
        await a.reload({ waitUntil: "domcontentloaded" });
        assert.equal(await a.locator("script[type=module][src]").first().getAttribute("src"), rollbackBuild.entry);
        await retry.waitFor();
        report.flagOffRecoverySha256 = rollbackBuild.sha256;
      }
      const [replayed] = await Promise.all([
        a.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST"),
        retry.click()
      ]);
      const response = await replayed.json();
      assert(replayed.ok() && response.idempotent && response.event_id === saved.event_id);
      assert.deepEqual(replayed.request().postDataJSON(), original);
      report.serverMs = saved.server_duration_ms;
      report.replayedSameCommand = true;
      if (flow.openPanel) await flow.openPanel(a);
      await Promise.all([observerRecovered, flow.waitClosed(a)]);
    } else {
      const rpc = a
        .waitForResponse((r) => r.request().method() === "POST" && r.url() === db + "/rest/v1/rpc/" + expectedRpc)
        .then(async (r) => {
          report.httpResponseMs = Math.round(performance.now() - start);
          report.httpStatus = r.status();
          const body = await r.json();
          assert(r.ok(), "RPC status " + r.status() + " " + JSON.stringify(body).slice(0, 140));
          report.serverMs = body.server_duration_ms;
        });
      const available = (p, key) =>
        flow.waitClosed(p).then(() => {
          report[key] = Math.round(performance.now() - start);
        });
      start = performance.now();
      await Promise.all([
        rpc,
        available(a, "actorAvailableMs"),
        available(b, "observerAvailableMs"),
        flow.rejectButton.click()
      ]);
    }
    assert.equal(wrongRouteAttempts, 0, "rejection crossed the intended release boundary");
    assert.equal(commands, kind === "recovery" ? 2 : 1);
    report.commands = commands;
    report.versionAfter = await version();
    assert.equal(
      report.versionAfter,
      report.versionBefore + (kind === "baseline" ? 1 : 0),
      "snapshot version changed unexpectedly"
    );
    const end = await rows();
    assert.equal(end.length, 1);
    assert.equal(end[0].id, flow.id);
    assert.equal(end[0].status, "closed");
    assert.equal(end[0].close_disposition, "rejected");
    assert.equal(end[0].close_reason, reason);
    assert.equal(end[0].closed_bill_id, null);
    const countRows = async (table, params) =>
      (
        await read(table, {
          organization_id: "eq.org-primary",
          entity_id: "eq." + flow.id,
          select: "id",
          ...params
        })
      ).length;
    report.rejectionEvents = await countRows("operational_events", {
      event_type: "eq." + (kind === "baseline" ? legacyRpc : legacyRpc + "_v2")
    });
    assert.equal(report.rejectionEvents, 1);
    report.rejectionAudits = await countRows("audit_logs", { action: "eq." + target + "_rejected" });
    assert.equal(report.rejectionAudits, 1);
    if (flow.verifyEffects) await flow.verifyEffects();
    await b.reload();
    if (flow.openPanel) {
      await flow.openPanel(b);
      await b
        .locator(".sync-detail-card")
        .getByText(/^Synced/)
        .waitFor();
    }
    await flow.waitClosed(b);
    report.result = "passed";
    record(
      isTab
        ? "single rejected tab with expected reason and no bill, absent after observer reload"
        : "single rejected session with expected reason and no bill, station available after observer reload"
    );
  } catch (e) {
    report.result = "failed";
    report.error = e.message.split("\n")[0];
    record("run stopped; inspect exact fixture before recovery");
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.split("\n")[0]);
  process.exitCode = 1;
});

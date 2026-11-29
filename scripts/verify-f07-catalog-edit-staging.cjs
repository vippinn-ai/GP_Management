// Run one phase per invocation with the staging module hash, role run ID and a private run directory.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { chromium } = require("playwright");

async function main() {
  const {
    parseEnvFile,
    assertStagingBaseUrl,
    assertStagingSupabaseEnvironment,
    STAGING_PROJECT_REF,
    PRODUCTION_PROJECT_REF,
    STAGING_MUTATION_CONFIRMATION
  } = await import("./playwright-staging-env.mjs");
  const dir = process.env.F07_STAGING_RUN_DIR,
    run = process.env.E2E_RUN_ID,
    [phase, trial] = process.argv.slice(2);
  assert(dir && run && /^[a-z0-9-]{6,48}$/.test(run));
  const templatePhase = [
    "template-baseline",
    "template-candidate",
    "template-recovery",
    "template-keep",
    "template-gap",
    "template-cleanup"
  ].includes(phase);
  const expensePhase = ["expense-baseline", "expense-candidate", "expense-recovery", "expense-race"].includes(phase);
  const comboPhase = [
    "combo-fixture",
    "combo-baseline",
    "combo-candidate",
    "combo-recovery",
    "combo-history",
    "combo-cleanup"
  ].includes(phase);
  const tabRevision = [
    "tab-revision-reviewed-close",
    "tab-revision-baseline",
    "tab-revision-candidate",
    "tab-revision-repeat",
    "tab-revision-peer-before",
    "tab-revision-peer",
    "tab-revision-recovery",
    "tab-revision-cleanup"
  ].includes(phase);
  const comboAvailability = [
    "combo-availability-baseline",
    "combo-availability-candidate",
    "combo-availability-recovery",
    "combo-availability-history",
    "combo-availability-cleanup"
  ].includes(phase);
  const creationPhase = ["creation-candidate", "creation-recovery", "creation-gap"].includes(phase);
  const stockPhase = ["stock-baseline", "stock-candidate", "stock-recovery", "stock-denial"].includes(phase);
  const availabilityPhase = [
    "availability-baseline",
    "availability-candidate",
    "availability-recovery",
    "availability-denial"
  ].includes(phase);
  assert(
    templatePhase ||
      expensePhase ||
      tabRevision ||
      comboAvailability ||
      comboPhase ||
      phase === "creation-cleanup" ||
      creationPhase ||
      availabilityPhase ||
      stockPhase ||
      ["create", "baseline", "candidate", "recovery", "collision", "restore", "archive"].includes(phase)
  );
  assert(trial && /^[a-z0-9-]{1,20}$/.test(trial));
  const load = (k) => parseEnvFile(path.join(dir, k));
  const env = load(".env.e2e.local"),
    stage = load(".env.staging"),
    roles = load(".env.e2e.roles.local");
  assertStagingSupabaseEnvironment(stage, true);
  assert.equal(env.E2E_CONFIRM_STAGING_MUTATIONS, STAGING_MUTATION_CONFIRMATION);
  assert.equal(roles.E2E_RUN_ID, run);
  assert.equal(roles.E2E_ROLE_ACCOUNT_STATE, "active");
  const base = assertStagingBaseUrl(env.E2E_BASE_URL),
    host = new URL(base).origin,
    db = "https://" + STAGING_PROJECT_REF + ".supabase.co",
    org = "org-primary";
  const suffix = process.env.F07_CATALOG_FIXTURE_SUFFIX || "";
  assert(!suffix || /^[a-z0-9-]{1,18}$/.test(suffix));
  const name = "F07 Catalog " + run + (suffix ? " " + suffix : ""),
    file = path.join(dir, phase + "-" + trial + ".json"),
    manifestFile = path.join(dir, suffix ? "owned-item-" + suffix + ".json" : "owned-item.json");
  const report = { phase, trial, run, name, stageRef: STAGING_PROJECT_REF, startedAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(report, null, 2), { flag: "wx" });
  const editV2 = ["candidate", "collision", "recovery", "restore"].includes(phase);
  let browser;
  const flush = () => fs.writeFileSync(file, JSON.stringify(report, null, 2));
  try {
    const html = await (await fetch(base, { redirect: "error" })).text(),
      entry = html.match(/<script[^>]+src=["'](\/assets\/index-[^"']+\.js)["']/)?.[1];
    assert(entry);
    const bundle = await (await fetch(new URL(entry, base), { redirect: "error" })).text();
    assert(bundle.includes(STAGING_PROJECT_REF) && !bundle.includes(PRODUCTION_PROJECT_REF));
    const digest = crypto.createHash("sha256").update(bundle).digest("hex");
    assert.equal(digest, process.env.F07_EXPECTED_ASSET_SHA256);
    report.entry = entry;
    report.sha256 = digest;
    flush();
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const observerWire = { joined: false, offline: false };
    const tabWire = { paused: false, held: [], count: 0 };
    const inventoryPanel = async (page) => {
      await page.getByRole("button", { name: "Inventory", exact: true }).click();
      await page
        .getByRole("tablist", { name: "Inventory section" })
        .getByRole("button", { name: "Catalog", exact: true })
        .click();
    };
    const login = async (user, password, expectedRole) => {
      const context = await browser.newContext({ baseURL: base, locale: "en-IN", timezoneId: "Asia/Calcutta" });
      await context.route("**/*", (r) =>
        [host, db].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort()
      );
      await context.route(db + "/rest/v1/app_state**", (r) =>
        ["GET", "HEAD", "OPTIONS"].includes(r.request().method()) ? r.continue() : r.abort()
      );
      if (
        (phase === "recovery" || phase === "stock-recovery" || phase === "availability-recovery") &&
        user === roles.E2E_ADMIN_USER
      ) {
        await context.routeWebSocket("wss://" + STAGING_PROJECT_REF + ".supabase.co/**", (socket) => {
          if (observerWire.offline) {
            socket.close({ code: 1001 });
            return;
          }
          const server = socket.connectToServer();
          observerWire.socket = socket;
          observerWire.server = server;
          server.onMessage((message) => {
            const packet = String(message);
            if (packet.includes("phx_reply") && packet.includes('"postgres_changes"') && packet.includes('"ok"'))
              observerWire.joined = true;
            socket.send(message);
          });
        });
      }
      if (phase === "template-gap" && user === env.E2E_USER_A) {
        report.gap = { suppressed: [], otherOperationalEvents: [] };
        await context.routeWebSocket("wss://" + STAGING_PROJECT_REF + ".supabase.co/**", (socket) => {
          const server = socket.connectToServer();
          server.onMessage((message) => {
            const action = report.actions?.at(-1);
            if (action?.action === "cleanup" && action.mutationId) {
              let packet;
              try {
                packet = JSON.parse(String(message));
              } catch {}
              const event = Array.isArray(packet) ? packet[3] : packet?.event;
              const payload = Array.isArray(packet) ? packet[4] : packet?.payload;
              if (event === "postgres_changes" && payload?.data?.table === "operational_events") {
                const r = payload.data.record,
                  m = r?.metadata,
                  ids = m?.changed_rows?.expense_templates;
                if (
                  r.organization_id === org &&
                  r.event_type === "admin_data_committed" &&
                  m?.mutation_id === action.mutationId &&
                  Array.isArray(ids) &&
                  ids.length === 1 &&
                  ids[0] === report.templateId
                ) {
                  report.gap.suppressed.push({ id: r.id, at: Date.now() });
                  flush();
                  return;
                }
                report.gap.otherOperationalEvents.push({ id: r.id, at: Date.now() });
              }
            }
            socket.send(message);
          });
        });
      }
      if (tabRevision && user === roles.E2E_ADMIN_USER) {
        await context.routeWebSocket("wss://" + STAGING_PROJECT_REF + ".supabase.co/**", (socket) => {
          const server = socket.connectToServer();
          server.onMessage((message) => {
            if (tabWire.paused && String(message).includes('"postgres_changes"')) {
              tabWire.held.push(() => socket.send(message));
              tabWire.count++;
            } else socket.send(message);
          });
        });
      }
      const page = await context.newPage();
      if (templatePhase) {
        const diagnostic = { realtime: [], reads: [] };
        report.browserDiagnostics ??= {};
        report.browserDiagnostics[user === roles.E2E_ADMIN_USER ? "actor" : "observer"] = diagnostic;
        page.on("websocket", (socket) =>
          socket.on("framereceived", ({ payload }) => {
            let packet;
            try {
              packet = JSON.parse(String(payload));
            } catch {
              return;
            }
            const event = Array.isArray(packet) ? packet[3] : packet.event;
            const message = Array.isArray(packet) ? packet[4] : packet.payload;
            if (event === "phx_reply" && message?.response?.postgres_changes) {
              diagnostic.realtime.push({ at: Date.now(), joined: true });
            } else if (event === "postgres_changes" && message?.data?.table === "operational_events") {
              const row = message.data.record,
                meta = row?.metadata;
              if (
                row &&
                (row.entity_type === "expense_template" ||
                  meta?.changed_rows?.expense_templates?.length ||
                  meta?.changed_rows?.expense_template_overrides?.length)
              ) {
                diagnostic.realtime.push({
                  at: Date.now(),
                  id: row.id,
                  type: row.event_type,
                  mutation: meta?.mutation_id,
                  templateIds: meta?.changed_rows?.expense_templates || []
                });
              }
            }
          })
        );
        page.on("response", (response) => {
          const url = new URL(response.url()),
            table = url.pathname.replace("/rest/v1/", "");
          if (
            url.origin === db &&
            ["expense_templates", "expense_template_overrides", "audit_logs", "app_state"].includes(table) &&
            response.request().method() === "GET"
          ) {
            const select = url.searchParams.get("select");
            const item = {
              at: Date.now(),
              table,
              status: response.status(),
              idFilter: url.searchParams.get("id") || undefined
            };
            diagnostic.reads.push(item);
            if (select === "id,updated_at") {
              item.select = select;
              item.contentRange = response.headers()["content-range"];
              void response
                .body()
                .then((bytes) => {
                  item.bodyBytes = bytes.length;
                })
                .catch(() => {});
            }
          }
        });
      }
      page.setDefaultTimeout(35000);
      let headers;
      page.on("request", async (r) => {
        if (!headers && r.url().startsWith(db + "/rest/v1/")) {
          const h = await r.allHeaders();
          if (h.authorization) headers = { authorization: h.authorization, apikey: h.apikey };
        }
      });
      const loginHttp = {};
      page.on("response", (response) => {
        const target = new URL(response.url());
        if (
          target.origin === db &&
          ["/functions/v1/resolve-login-email", "/auth/v1/token"].includes(target.pathname) &&
          response.request().method() === "POST"
        )
          loginHttp[target.pathname] = response.status();
      });
      await page.goto("/");
      assert.equal(await page.locator("script[type=module][src]").first().getAttribute("src"), entry);
      await page.getByLabel("Username", { exact: true }).fill(user);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Sign In", exact: true }).click();
      const synced = page.getByText(/^Synced(?:\s|$)/).first();
      const loginError = page.locator(".login-form-panel .error-text");
      await synced.or(loginError).first().waitFor({ timeout: 60000 });
      if (await loginError.isVisible())
        throw Error("Staging login: " + (await loginError.innerText()) + " " + JSON.stringify(loginHttp));
      await synced.waitFor();
      assert(headers);
      const role = await page.request.post(db + "/rest/v1/rpc/current_user_org_role", {
        headers,
        data: { target_organization_id: org }
      });
      assert(role.ok());
      assert.equal(await role.json(), expectedRole);
      const subject = JSON.parse(Buffer.from(headers.authorization.split(".")[1], "base64url")).sub;
      assert(subject);
      if (expectedRole === "admin") await inventoryPanel(page);
      return { page, subject, headers };
    };
    const [first, second] = await Promise.all([
      login(env.E2E_USER_A, env.E2E_PASSWORD_A, "admin"),
      login(roles.E2E_ADMIN_USER, roles.E2E_ADMIN_PASSWORD, "admin")
    ]);
    assert.notEqual(first.subject, second.subject);
    const a = first.page,
      b = second.page;
    const read = async (table, params) => {
      const r = await a.request.get(db + "/rest/v1/" + table, { headers: first.headers, params });
      assert(r.ok(), table + " " + r.status());
      return r.json();
    };
    const byName = () =>
      read("inventory_items", {
        organization_id: "eq." + org,
        name: "eq." + name,
        select:
          "id,name,price,stock_qty,active,category,low_stock_threshold,barcode,raw_data" +
          (editV2 || stockPhase || availabilityPhase || creationPhase ? ",catalog_revision" : "") +
          (availabilityPhase ? ",archived_at,archived_by_user_id,archive_reason" : "")
      });
    const version = async () => (await read("app_state", { id: "eq.primary", select: "version" }))[0].version;
    if (templatePhase || expensePhase || comboPhase || comboAvailability || tabRevision) {
      const verify = templatePhase
        ? require("./verify-f07-template-staging.cjs")
        : expensePhase
          ? require("./verify-f07-expense-staging.cjs")
          : tabRevision
            ? require("./verify-f07-tab-revision-staging.cjs")
            : comboAvailability
              ? require("./verify-f07-combo-availability-staging.cjs")
              : require("./verify-f07-combo-staging.cjs");
      await verify({
        phase,
        tabWire,
        trial,
        run,
        dir,
        org,
        db,
        host,
        entry,
        a,
        b,
        first,
        second,
        report,
        read,
        version,
        flush,
        inventoryPanel,
        ...(expensePhase
          ? {
              loginReceptionist: () =>
                login(roles.E2E_RECEPTIONIST_USER, roles.E2E_RECEPTIONIST_PASSWORD, "receptionist")
            }
          : {}),
        STAGING_PROJECT_REF,
        PRODUCTION_PROJECT_REF
      });
      report.result = "passed";
      flush();
      console.log(JSON.stringify(report));
      return;
    }
    if (phase === "creation-cleanup") {
      await require("./cleanup-f07-creation-staging.cjs")({
        run,
        dir,
        db,
        org,
        a,
        first,
        report,
        read,
        version,
        flush
      });
      report.result = "passed";
      flush();
      console.log(JSON.stringify(report));
      return;
    }
    const before = await byName();
    let owner;
    if (phase === "create" || creationPhase) {
      assert.equal(before.length, 0);
      assert(!fs.existsSync(manifestFile));
    } else {
      owner = JSON.parse(fs.readFileSync(manifestFile));
      assert.equal(owner.name, name);
      assert.equal(owner.run, run);
      assert.equal(before.length, 1);
      assert.equal(before[0].id, owner.id);
      if (!availabilityPhase) assert.equal(before[0].active, true);
    }
    if (creationPhase || stockPhase || availabilityPhase) {
      const verify = creationPhase
        ? require("./verify-f07-creation-staging.cjs")
        : availabilityPhase
          ? require("./verify-f07-availability-staging.cjs")
          : require("./verify-f07-stock-movement-staging.cjs");
      await verify({
        phase,
        trial,
        run,
        name,
        report,
        owner,
        manifestFile,
        second,
        item: before[0],
        a,
        b,
        org,
        first,
        roles,
        login,
        host,
        db,
        entry,
        read,
        byName,
        version,
        flush,
        observerWire,
        inventoryPanel,
        STAGING_PROJECT_REF,
        PRODUCTION_PROJECT_REF
      });
      report.result = "passed";
      flush();
      console.log(JSON.stringify(report));
      return;
    }
    const openingStock = phase === "create" ? Number(process.env.F07_OPENING_STOCK || 0) : 0;
    assert([0, 2].includes(openingStock));
    const price = phase === "create" || phase === "restore" ? 20 : Number(process.env.F07_TEST_PRICE);
    if (phase !== "archive") assert(Number.isInteger(price) && price >= 20 && price <= 99);
    const row = (p) =>
      p.locator(".inventory-table-wrap tr").filter({ has: p.getByRole("cell", { name, exact: true }) });
    const priceVisible = (p, n) =>
      row(p)
        .getByRole("cell", { name: "₹" + n.toFixed(2), exact: true })
        .waitFor({ timeout: 60000 });
    const legacy = db + "/rest/v1/rpc/commit_admin_data_change",
      candidate = db + "/rest/v1/rpc/commit_inventory_item_edit";

    const endpoint = editV2 ? candidate : legacy;
    const auditAction =
      phase === "create" ? "inventory_created" : phase === "archive" ? "inventory_archived" : "inventory_updated";
    let sends = 0,
      start;
    const verify = (cmd, wantedPrice = price) => {
      assert.equal(cmd.organization_id, org);
      if (endpoint === legacy) {
        assert.equal(cmd.mutation_kind, "commitAdminDataChange");
        assert.equal(cmd.entity_type, "admin_data");
        const p = cmd.payload;
        for (const [key, value] of Object.entries(p))
          if (!["inventoryItems", "auditLogs"].includes(key))
            assert(Array.isArray(value) && !value.length, "unexpected admin patch section " + key);
        assert.equal(p.inventoryItems.length, 1);
        assert.equal(p.auditLogs.length, 1);
        const item = p.inventoryItems[0],
          audit = p.auditLogs[0];
        assert.equal(item.name, name);
        assert.equal(item.category, "Beverages");
        assert.equal(Number(item.stockQty), openingStock);
        assert.equal(Number(item.price), phase === "archive" ? 20 : price);
        assert.equal(audit.action, auditAction);
        assert.equal(audit.entityType, "inventory_item");
        assert.equal(audit.entityId, item.id);
        if (phase === "create") {
          assert(!owner);
          assert(/^inventory-[a-z0-9-]+$/i.test(item.id));
          owner = { run, name, id: item.id };
          fs.writeFileSync(manifestFile, JSON.stringify(owner), { flag: "wx" });
        }
        assert.equal(item.id, owner.id);
      } else {
        assert.equal(cmd.entity_id, owner.id);
        assert.equal(cmd.entity_type, "inventory_item");
        assert.equal(cmd.mutation_kind, "editInventoryItem");
        const payload = cmd.payload,
          item = payload.item;
        assert.equal(payload.expected_revision, before[0].catalog_revision);
        assert(payload.audit_log_id && !payload.stock);
        assert.equal(item.name, name);
        assert.equal(item.category, "Beverages");
        assert.equal(item.price, wantedPrice);
        assert.equal(item.lowStockThreshold, 0);
        assert.equal(item.isReusable, false);
        assert.equal(item.sellBaseItem, true);
        assert(!item.barcode && !item.cigarettePack && !item.saleVariants?.length);
      }
      assert(cmd.mutation_id);
      if (phase === "archive" || wantedPrice === price) report.mutationId = cmd.mutation_id;
      report.itemId = owner.id;
      flush();
    };
    await a.route(editV2 ? legacy : candidate, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
    let original, committed, notify;
    const intercepted = new Promise((resolve) => {
      notify = resolve;
    });
    await a.route(endpoint, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      try {
        const body = route.request().postDataJSON();
        const count = ++sends;
        verify(body.payload);
        if (phase === "recovery" && count === 2) {
          assert(committed);
          assert.deepEqual(body, original);
        } else {
          assert.equal(count, 1);
          original = body;
        }
        if (phase === "recovery" && count === 1) {
          const reply = await route.fetch({ maxRetries: 0 });
          const value = await reply.json();
          assert(reply.ok() && value.event_id && !value.idempotent);
          assert.equal(value.mutation_id, body.payload.mutation_id);
          committed = value;
          report.eventId = value.event_id;
          report.serverMs = value.server_duration_ms;
          flush();
          await route.abort("failed");
          notify({ ok: true });
          return;
        }
        report.requestMs = Math.round(performance.now() - start);
      } catch (e) {
        if (phase === "recovery") notify({ error: e.message });
        report.guardError = e.message;
        flush();
        return route.abort();
      }
      return route.continue();
    });
    let submit;
    if (phase === "create") {
      const form = a.getByRole("button", { name: "Create Item", exact: true }).locator("xpath=ancestor::form");
      await form.getByLabel("Item Name", { exact: true }).fill(name);
      await form.locator("select").first().selectOption({ label: "Beverages" });
      await form.getByLabel("Price", { exact: true }).fill("20");
      await form.getByLabel("Opening Stock", { exact: true }).fill(String(openingStock));
      await form.getByLabel("Low Stock Threshold", { exact: true }).fill("0");
      submit = form.getByRole("button", { name: "Create Item", exact: true });
    } else if (phase === "archive") {
      await row(a).getByRole("button", { name: "Archive", exact: true }).click();
      const dialog = a.getByRole("dialog", { name: "Archive Inventory Item - " + name, exact: true });
      await dialog.getByLabel(/Archive Reason/).fill("F07 staging catalog acceptance completed");
      submit = dialog.getByRole("button", { name: "Archive Item", exact: true });
    } else {
      assert.notEqual(Number(before[0].price), price);
      await Promise.all([priceVisible(a, Number(before[0].price)), priceVisible(b, Number(before[0].price))]);
      await row(a).getByRole("button", { name: "Edit", exact: true }).click();
      const editor = a.getByRole("dialog", { name: "Edit Inventory Item - " + name, exact: true });
      await editor.getByLabel("Price", { exact: true }).fill(String(price));
      submit = editor.getByRole("button", { name: "Update Item", exact: true });
    }
    let staleEditor;
    if (phase === "collision") {
      await row(b).getByRole("button", { name: "Edit", exact: true }).click();
      staleEditor = b.getByRole("dialog", { name: "Edit Inventory Item - " + name, exact: true });
      await staleEditor.getByLabel("Price", { exact: true }).fill(String(price + 1));
      await b.route(legacy, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
      await b.route(endpoint, async (r) => {
        if (r.request().method() !== "POST") return r.continue();
        try {
          assert(!report.losingId);
          const cmd = r.request().postDataJSON().payload;
          verify(cmd, price + 1);
          report.losingId = cmd.mutation_id;
          report.losingAudit = cmd.payload.audit_log_id;
          flush();
        } catch (e) {
          report.guardError = e.message;
          flush();
          return r.abort();
        }
        return r.continue();
      });
    }
    if (phase === "recovery") {
      assert(observerWire.joined && observerWire.socket && observerWire.server);
      observerWire.offline = true;
      await b.context().setOffline(true);
      await observerWire.socket.close({ code: 1001 });
      await observerWire.server.close({ code: 1001 });
      await b.getByText("Offline fallback", { exact: true }).waitFor();
    }
    report.versionBefore = await version();
    start = performance.now();
    if (phase === "recovery") {
      const submitClick = submit.click();
      const result = await Promise.race([
        intercepted,
        new Promise((resolve) => {
          const t = setTimeout(() => resolve({ error: "no commit acknowledgement" }), 40000);
          t.unref();
        })
      ]);
      assert(result.ok, result.error);
      await submitClick;
      const editor = a.getByRole("dialog", { name: "Edit Inventory Item - " + name, exact: true });
      await editor.getByText(/Check Live actions/i).waitFor();
      await priceVisible(b, Number(before[0].price));
      const reconnect = performance.now();
      observerWire.offline = false;
      await b.context().setOffline(false);
      const seen = priceVisible(b, price).then(() => {
        report.reconnectMs = Math.round(performance.now() - reconnect);
      });
      const dist = fs.realpathSync(process.env.F07_ROLLBACK_DIST);
      const rollbackHtml = fs.readFileSync(path.join(dist, "index.html"), "utf8");
      const rollbackEntry = rollbackHtml.match(/<script[^>]+src=["'](\/assets\/index-[^"']+\.js)["']/)?.[1];
      assert(rollbackEntry && rollbackEntry !== entry);
      const content = fs.readFileSync(path.join(dist, rollbackEntry));
      assert(content.includes(STAGING_PROJECT_REF) && !content.includes(PRODUCTION_PROJECT_REF));
      report.rollbackSha256 = crypto.createHash("sha256").update(content).digest("hex");
      assert.equal(report.rollbackSha256, process.env.F07_ROLLBACK_SHA256);
      await a.route(host + "/**", (r) => {
        const n = decodeURIComponent(new URL(r.request().url()).pathname),
          f = path.resolve(dist, "." + (n === "/" ? "/index.html" : n));
        return f.startsWith(dist + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()
          ? r.fulfill({ path: f })
          : r.abort();
      });
      await a.reload({ waitUntil: "domcontentloaded" });
      assert.equal(await a.locator("script[type=module][src]").first().getAttribute("src"), rollbackEntry);
      const retry = a.locator(".sync-detail-card").getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor();
      const storageKey = "game-parlour-management-system/pending-operations/v1";
      const pending = await a.evaluate((k) => JSON.parse(localStorage.getItem(k) || "[]"), storageKey);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].id, report.mutationId);
      assert.equal(pending[0].status, "failed");
      report.durableFailedCommandBeforeRetry = true;
      const [replay] = await Promise.all([
        a.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST"),
        retry.click()
      ]);
      const ack = await replay.json();
      assert(replay.ok() && ack.idempotent && ack.event_id === committed.event_id);
      assert.equal(ack.mutation_id, report.mutationId);
      assert.equal(sends, 2);
      await a
        .locator(".sync-detail-card")
        .getByText(/^Synced/)
        .waitFor();
      await a.waitForFunction((k) => {
        const pending = JSON.parse(localStorage.getItem(k) || "[]");
        return Array.isArray(pending) && pending.length === 0;
      }, storageKey);
      report.syncedAndDurableQueueEmpty = true;
      report.replayConfirmed = true;
      await seen;
      await inventoryPanel(a);
      await priceVisible(a, price);
    } else {
      const response = a
        .waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST")
        .then(async (r) => {
          report.httpMs = Math.round(performance.now() - start);
          assert(r.ok(), "RPC status " + r.status());
          const result = await r.json();
          assert(result.event_id);
          assert.equal(result.mutation_id, report.mutationId);
          report.serverMs = result.server_duration_ms;
          report.eventId = result.event_id;
        });
      const observe = async (p, key) => {
        if (phase === "archive") await row(p).waitFor({ state: "detached", timeout: 60000 });
        else await priceVisible(p, price);
        report[key] = Math.round(performance.now() - start);
      };
      await Promise.all([response, observe(a, "actorMs"), observe(b, "observerMs"), submit.click()]);
    }
    if (phase === "collision") {
      const [loss] = await Promise.all([
        b.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST"),
        staleEditor.getByRole("button", { name: "Update Item", exact: true }).click()
      ]);
      const err = await loss.json();
      assert(
        !loss.ok() && /catalog.*conflict|catalog.*changed|inventory_item_changed/i.test(JSON.stringify(err)),
        "unexpected collision response " + JSON.stringify(err)
      );
      await staleEditor.getByText(/conflict in Live actions/i).waitFor();
      report.losingStatus = loss.status();
      const effects = await Promise.all([
        read("operational_events", {
          organization_id: "eq." + org,
          "metadata->>mutation_id": "eq." + report.losingId,
          select: "id"
        }),
        read("audit_logs", { organization_id: "eq." + org, id: "eq." + report.losingAudit, select: "id" })
      ]);
      assert(effects.every((rows) => rows.length === 0));
      report.noLosingEffects = true;
    }
    const after = await byName();
    assert.equal(after.length, 1);
    assert.equal(after[0].id, owner.id);
    assert.equal(Number(after[0].stock_qty), openingStock);
    assert.equal(after[0].active, phase !== "archive");
    assert.equal(Number(after[0].price), phase === "archive" ? 20 : price);
    report.versionAfter = await version();
    assert.equal(report.versionAfter, report.versionBefore + (editV2 ? 0 : 1));
    if (editV2) {
      assert.equal(after[0].catalog_revision, before[0].catalog_revision + 1);
      const ev = await read("operational_events", {
        organization_id: "eq." + org,
        id: "eq." + report.eventId,
        "metadata->>mutation_id": "eq." + report.mutationId,
        select: "event_type,entity_id,created_by"
      });
      assert.deepEqual(ev, [{ event_type: "inventory_item_edited", entity_id: owner.id, created_by: first.subject }]);
      const aud = await read("audit_logs", {
        organization_id: "eq." + org,
        id: "eq." + original.payload.payload.audit_log_id,
        select: "action,entity_id,user_id"
      });
      assert.deepEqual(aud, [{ action: "inventory_updated", entity_id: owner.id, user_id: first.subject }]);
      report.beforeRevision = before[0].catalog_revision;
      report.afterRevision = after[0].catalog_revision;
      await b.reload();
      await inventoryPanel(b);
      await priceVisible(b, price);
    }
    report.sends = sends;
    report.result = "passed";
    flush();
    console.log(JSON.stringify(report));
  } catch (e) {
    report.error = e.message.split("\n")[0];
    report.result = "failed";
    flush();
    throw e;
  } finally {
    await browser?.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

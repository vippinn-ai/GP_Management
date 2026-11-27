// Invoked through verify-f07-catalog-edit-staging.cjs to reuse the pinned staging session and item manifest.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

module.exports = async function verifyStock({
  phase,
  trial,
  run,
  name,
  report,
  owner,
  item,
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
}) {
  const legacy = phase === "stock-baseline",
    recovery = phase === "stock-recovery",
    denied = phase === "stock-denial";
  const type = process.env.F07_MOVEMENT_TYPE || "restock",
    qty = Number(process.env.F07_MOVEMENT_QUANTITY || 1),
    before = Number(process.env.F07_STARTING_STOCK),
    delta = type === "restock" ? qty : -qty,
    reason = run + " " + phase + " " + trial;
  assert(["restock", "adjustment"].includes(type) && Number.isSafeInteger(qty) && qty > 0 && qty <= 30);
  assert(Number.isSafeInteger(before) && before >= 0 && before + delta >= 0);
  assert.equal(Number(item.stock_qty), before);
  assert.equal(Number(item.price), 20);
  assert.equal(item.category, "Beverages");
  assert.equal(item.name, name);
  const legacyUrl = db + "/rest/v1/rpc/commit_admin_data_change",
    normalizedUrl = db + "/rest/v1/rpc/commit_inventory_stock_movement",
    endpoint = legacy ? legacyUrl : normalizedUrl;
  const selectRows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  const ownedMovements = () =>
    selectRows("stock_movements", {
      item_id: "eq." + owner.id,
      reason: "eq." + reason,
      select: "id,type,quantity,user_id"
    });
  assert.deepEqual(await ownedMovements(), []);
  Object.assign(report, { itemId: owner.id, before, quantity: qty, type, reason, versionBefore: await version() });
  const rows = (p) =>
    p
      .locator(".activity-row")
      .filter({ has: p.getByText(name, { exact: true }) })
      .filter({ has: p.getByText(type + " · " + delta + " · " + reason, { exact: true }) });
  let original,
    receipt,
    count = 0,
    start,
    guardError;
  const verifyCommand = (cmd) => {
    assert.equal(cmd.organization_id, org);
    assert(cmd.mutation_id);
    if (original) assert.deepEqual(cmd, original);
    const p = cmd.payload;
    if (legacy) {
      assert.equal(cmd.mutation_kind, "commitAdminDataChange");
      assert.equal(cmd.entity_type, "admin_data");
      assert.equal(cmd.entity_id, "Recording stock movement...");
      for (const [key, v] of Object.entries(p)) {
        if (!["inventoryItems", "stockMovements", "auditLogs"].includes(key))
          assert(Array.isArray(v) && !v.length, key);
      }
      assert.equal(p.inventoryItems.length, 1);
      assert.equal(p.stockMovements.length, 1);
      assert.equal(p.auditLogs.length, 1);
      const [i] = p.inventoryItems,
        [m] = p.stockMovements,
        [log] = p.auditLogs;
      assert.equal(i.id, owner.id);
      assert.equal(i.name, name);
      assert.equal(i.expectedStockQty, before);
      assert.equal(i.stockQty, before + delta);
      assert.equal(m.itemId, owner.id);
      assert.equal(m.type, type);
      assert.equal(m.quantity, delta);
      assert.equal(m.reason, reason);
      assert.equal(m.userId, first.subject);
      assert.equal(log.entityId, owner.id);
      assert.equal(log.entityType, "inventory_item");
      assert.equal(log.action, "stock_movement");
      assert.equal(log.userId, first.subject);
      report.auditId = log.id;
      report.movementId = m.id;
    } else {
      assert.equal(cmd.mutation_kind, "recordInventoryStockMovement");
      assert.equal(cmd.entity_type, "inventory_item");
      assert.equal(cmd.entity_id, owner.id);
      assert.deepEqual(p, {
        movement_type: type,
        quantity: qty,
        reason,
        stock_movement_id: p.stock_movement_id,
        audit_log_id: p.audit_log_id,
        expected_catalog_revision: item.catalog_revision
      });
      report.auditId = p.audit_log_id;
      report.movementId = p.stock_movement_id;
    }
    assert(/^stock-[a-z0-9-]+$/i.test(report.movementId) && /^audit-[a-z0-9-]+$/i.test(report.auditId));
    report.mutationId = cmd.mutation_id;
    flush();
  };
  if (denied) {
    const rec = await login(roles.E2E_RECEPTIONIST_USER, roles.E2E_RECEPTIONIST_PASSWORD, "receptionist");
    assert.notEqual(rec.subject, first.subject);
    const uuid = () => crypto.randomUUID();
    const cmd = {
      mutation_id: "mutation-" + uuid(),
      mutation_kind: "recordInventoryStockMovement",
      organization_id: org,
      entity_type: "inventory_item",
      entity_id: owner.id,
      payload: {
        movement_type: type,
        quantity: qty,
        reason,
        stock_movement_id: "stock-" + uuid(),
        audit_log_id: "audit-" + uuid(),
        expected_catalog_revision: item.catalog_revision
      }
    };
    verifyCommand(cmd);
    const r = await rec.page.request.post(normalizedUrl, { headers: rec.headers, data: { payload: cmd } });
    const error = await r.json();
    assert(!r.ok() && /permission|admin|forbidden|denied|unauthorized/i.test(error.message), JSON.stringify(error));
    assert.deepEqual(await ownedMovements(), []);
    assert.deepEqual(await selectRows("audit_logs", { id: "eq." + report.auditId, select: "id" }), []);
    assert.deepEqual(
      await selectRows("operational_events", { "metadata->>mutation_id": "eq." + cmd.mutation_id, select: "id" }),
      []
    );
    assert.equal(Number((await byName())[0].stock_qty), before);
    assert.equal(await version(), report.versionBefore);
    report.denialStatus = r.status();
    report.denialMessage = error.message;
    return;
  }
  await a.route(legacy ? normalizedUrl : legacyUrl, (r) =>
    r.request().method() === "POST" ? r.abort() : r.continue()
  );
  await a.route(endpoint, async (r) => {
    if (r.request().method() !== "POST") return r.continue();
    try {
      const cmd = r.request().postDataJSON().payload;
      verifyCommand(cmd);
      count++;
      assert(count === 1 || (recovery && count === 2 && receipt));
      original = cmd;
      if (count === 1) report.requestMs = Math.round(performance.now() - start);
      if (recovery && count === 1) {
        const response = await r.fetch({ maxRetries: 0 });
        receipt = await response.json();
        assert(response.ok() && receipt.event_id && !receipt.idempotent && receipt.mutation_id === cmd.mutation_id);
        report.eventId = receipt.event_id;
        report.serverMs = receipt.server_duration_ms;
        flush();
        return r.abort("failed");
      }
    } catch (e) {
      guardError = e.message;
      report.guardError = guardError;
      flush();
      return r.abort();
    }
    return r.continue();
  });
  const movement = a
    .locator(".section-block")
    .filter({ has: a.getByRole("heading", { name: "Record Movement", exact: true }) });
  await movement.locator("select").selectOption(owner.id);
  await movement.getByLabel("Quantity", { exact: true }).fill(String(qty));
  await movement.getByLabel("Reason", { exact: true }).fill(reason);
  const submit = movement.getByRole("button", {
    name: type === "restock" ? "Restock" : "Deduct / Adjust",
    exact: true
  });
  const onReport = process.env.F07_REPORT_OBSERVER === "true";
  const reportStock = b
    .locator(".inventory-report-table-wrap tbody tr")
    .filter({ has: b.getByRole("cell", { name, exact: true }) })
    .locator("td")
    .nth(8);
  if (onReport) {
    assert(!legacy && !recovery);
    await b.getByRole("button", { name: "Inventory Report", exact: true }).click();
    await reportStock.filter({ hasText: new RegExp("^" + before + "$") }).waitFor();
  }
  if (recovery) {
    assert(observerWire.socket && observerWire.server);
    observerWire.offline = true;
    await b.context().setOffline(true);
    observerWire.socket.close({ code: 1001 });
    observerWire.server.close({ code: 1001 });
  }
  start = performance.now();
  if (!recovery) {
    const response = a
      .waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST")
      .then(async (r) => {
        report.httpMs = Math.round(performance.now() - start);
        const value = await r.json();
        assert(r.ok(), JSON.stringify(value));
        assert.equal(value.mutation_id, report.mutationId);
        assert(value.event_id);
        report.eventId = value.event_id;
        report.serverMs = value.server_duration_ms;
      });
    const visible = async (page, key) => {
      if (page === b && onReport) {
        await reportStock.filter({ hasText: new RegExp("^" + (before + delta) + "$") }).waitFor({ timeout: 60000 });
        report.openReportUpdated = true;
      } else await rows(page).waitFor({ timeout: 60000 });
      report[key] = Math.round(performance.now() - start);
    };
    await Promise.all([response, visible(a, "actorMs"), visible(b, "observerMs"), submit.click()]);
  } else {
    await submit.click();
    await movement
      .getByRole("alert")
      .filter({ hasText: /Live actions/i })
      .waitFor();
    assert(receipt && !guardError);
    assert.equal(await rows(b).count(), 0);
    const reconnected = performance.now();
    observerWire.offline = false;
    await b.context().setOffline(false);
    const seen = rows(b)
      .waitFor({ timeout: 60000 })
      .then(() => (report.reconnectMs = Math.round(performance.now() - reconnected)));
    const dist = fs.realpathSync(process.env.F07_ROLLBACK_DIST);
    const rollbackEntry = fs
      .readFileSync(path.join(dist, "index.html"), "utf8")
      .match(/<script[^>]+src=["'](\/assets\/index-[^"']+\.js)["']/)?.[1];
    assert(rollbackEntry && rollbackEntry !== entry);
    const js = fs.readFileSync(path.join(dist, rollbackEntry));
    assert(js.includes(STAGING_PROJECT_REF) && !js.includes(PRODUCTION_PROJECT_REF));
    report.rollbackSha256 = crypto.createHash("sha256").update(js).digest("hex");
    assert.equal(report.rollbackSha256, process.env.F07_ROLLBACK_SHA256);
    await a.route(host + "/**", (r) => {
      const pathname = decodeURIComponent(new URL(r.request().url()).pathname);
      const f = path.resolve(dist, "." + (pathname === "/" ? "/index.html" : pathname));
      return f.startsWith(dist + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()
        ? r.fulfill({ path: f })
        : r.abort();
    });
    await a.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await a.locator("script[type=module][src]").first().getAttribute("src"), rollbackEntry);
    const card = a.locator(".sync-detail-card"),
      retry = card.getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor();
    const key = "game-parlour-management-system/pending-operations/v1";
    const pending = await a.evaluate((k) => JSON.parse(localStorage.getItem(k) || "[]"), key);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].status, "failed");
    assert.equal(pending[0].id, report.mutationId);
    const [resp] = await Promise.all([
      a.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST"),
      retry.click()
    ]);
    const ack = await resp.json();
    assert(resp.ok() && ack.idempotent && ack.event_id === receipt.event_id && ack.mutation_id === report.mutationId);
    await card.getByText(/^Synced/).waitFor();
    await a.waitForFunction((k) => JSON.parse(localStorage.getItem(k) || "[]").length === 0, key);
    await seen;
    await inventoryPanel(a);
    await rows(a).waitFor();
    report.replayConfirmedAndQueueEmpty = true;
  }
  assert(!guardError, guardError);
  assert.equal(count, recovery ? 2 : 1);
  const after = (await byName())[0];
  assert.equal(Number(after.stock_qty), before + delta);
  if (!legacy) assert.equal(after.catalog_revision, item.catalog_revision);
  assert.equal(Number(after.price), 20);
  assert.equal(after.active, true);
  assert.deepEqual(await ownedMovements(), [{ id: report.movementId, type, quantity: delta, user_id: first.subject }]);
  assert.deepEqual(await selectRows("audit_logs", { id: "eq." + report.auditId, select: "action,entity_id,user_id" }), [
    { action: "stock_movement", entity_id: owner.id, user_id: first.subject }
  ]);
  if (!legacy)
    assert.deepEqual(
      await selectRows("operational_events", {
        id: "eq." + report.eventId,
        "metadata->>mutation_id": "eq." + report.mutationId,
        select: "event_type,entity_id,created_by"
      }),
      [{ event_type: "inventory_stock_movement_recorded", entity_id: owner.id, created_by: first.subject }]
    );
  report.versionAfter = await version();
  assert.equal(report.versionAfter, report.versionBefore + (legacy ? 1 : 0));
  report.sends = count;
  report.after = Number(after.stock_qty);
};

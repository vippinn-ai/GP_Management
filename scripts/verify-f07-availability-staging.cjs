// Called by the shared staging harness after asset, role, venue and ownership verification.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const retryPinnedCommand = require("./retry-f07-staging-command.cjs");

module.exports = async function verifyAvailability({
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
  STAGING_PROJECT_REF,
  PRODUCTION_PROJECT_REF
}) {
  const legacy = phase === "availability-baseline",
    recovery = phase === "availability-recovery",
    denial = phase === "availability-denial",
    action = process.env.F07_AVAILABILITY_ACTION;
  assert(["archive", "restore"].includes(action));
  const archive = action === "archive",
    reason = run + " " + trial + " archive",
    auditAction = archive ? "inventory_archived" : "inventory_restored",
    stock = Number(process.env.F07_FIXTURE_STOCK ?? 2);
  assert([0, 2].includes(stock));
  assert.equal(item.active, archive);
  assert.equal(Number(item.stock_qty), stock);
  assert.equal(Number(item.price), 20);
  assert.equal(item.category, "Beverages");
  const rows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  const movements = () => rows("stock_movements", { item_id: "eq." + owner.id, select: "id,quantity", order: "id" });
  const priorMovements = await movements();
  Object.assign(report, {
    action,
    itemId: owner.id,
    stock,
    revisionBefore: item.catalog_revision,
    versionBefore: await version()
  });
  flush();
  const oldUrl = db + "/rest/v1/rpc/commit_admin_data_change",
    newUrl = db + "/rest/v1/rpc/commit_inventory_item_availability",
    endpoint = legacy ? oldUrl : newUrl;
  let original,
    receipt,
    sends = 0,
    start;
  const verify = (cmd) => {
    assert.equal(cmd.organization_id, org);
    assert(cmd.mutation_id);
    const p = cmd.payload;
    if (legacy) {
      assert.equal(cmd.entity_type, "admin_data");
      assert.equal(cmd.entity_id, archive ? "Archiving inventory item..." : "Restoring inventory item...");
      assert.equal(cmd.mutation_kind, "commitAdminDataChange");
      for (const [key, value] of Object.entries(p))
        if (!["inventoryItems", "auditLogs"].includes(key)) assert(Array.isArray(value) && value.length === 0, key);
      assert.equal(p.inventoryItems.length, 1);
      assert.equal(p.auditLogs.length, 1);
      const [i] = p.inventoryItems,
        [log] = p.auditLogs;
      assert.equal(i.id, owner.id);
      assert.equal(i.name, name);
      assert.equal(i.category, item.category);
      assert.equal(i.price, 20);
      assert.equal(i.stockQty, stock);
      assert.equal(i.expectedStockQty, stock);
      assert.equal(i.active, !archive);
      if (archive) {
        assert.equal(i.archiveReason, reason);
        assert.equal(i.archivedByUserId, first.subject);
        assert(i.archivedAt);
      } else assert(!i.archiveReason && !i.archivedByUserId && !i.archivedAt);
      assert.equal(log.action, auditAction);
      assert.equal(log.entityId, owner.id);
      assert.equal(log.entityType, "inventory_item");
      assert.equal(log.userId, first.subject);
      report.auditId = log.id;
    } else {
      assert.equal(cmd.entity_type, "inventory_item");
      assert.equal(cmd.entity_id, owner.id);
      assert.equal(cmd.mutation_kind, "setInventoryItemAvailability");
      const want = { action, expected_catalog_revision: item.catalog_revision, audit_log_id: p.audit_log_id };
      if (archive) want.reason = reason;
      assert.deepEqual(p, want);
      report.auditId = p.audit_log_id;
    }
    assert(/^audit-[a-z0-9-]+$/i.test(report.auditId));
    report.mutationId = cmd.mutation_id;
    flush();
  };
  if (denial) {
    const rec = await login(roles.E2E_RECEPTIONIST_USER, roles.E2E_RECEPTIONIST_PASSWORD, "receptionist");
    const cmd = {
      organization_id: org,
      mutation_id: "op-" + randomUUID(),
      mutation_kind: "setInventoryItemAvailability",
      entity_type: "inventory_item",
      entity_id: owner.id,
      payload: {
        action,
        expected_catalog_revision: item.catalog_revision,
        ...(archive ? { reason } : {}),
        audit_log_id: "audit-" + randomUUID()
      }
    };
    verify(cmd);
    const r = await rec.page.request.post(endpoint, { headers: rec.headers, data: { payload: cmd } });
    const err = await r.json();
    assert(!r.ok() && /admin|permission|access_denied/i.test(JSON.stringify(err)), JSON.stringify(err));
    assert.deepEqual(await byName(), [item]);
    assert.deepEqual(await rows("audit_logs", { id: "eq." + report.auditId, select: "id" }), []);
    assert.deepEqual(
      await rows("operational_events", { "metadata->>mutation_id": "eq." + cmd.mutation_id, select: "id" }),
      []
    );
    assert.equal(await version(), report.versionBefore);
    report.denialStatus = r.status();
    report.denialMessage = err.message;
    return;
  }
  await a.route(legacy ? newUrl : oldUrl, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
  await a.route(endpoint, async (r) => {
    if (r.request().method() !== "POST") return r.continue();
    try {
      const cmd = r.request().postDataJSON().payload;
      if (original) {
        assert(recovery && sends === 1 && receipt);
        assert.deepEqual(cmd, original);
      }
      verify(cmd);
      sends++;
      original = cmd;
      if (sends === 1) report.requestMs = Math.round(performance.now() - start);
      if (recovery && sends === 1) {
        const res = await r.fetch({ maxRetries: 0 });
        receipt = await res.json();
        assert(res.ok() && !receipt.idempotent && receipt.event_id && receipt.mutation_id === cmd.mutation_id);
        report.eventId = receipt.event_id;
        report.serverMs = receipt.server_duration_ms;
        flush();
        return r.abort("failed");
      }
      return r.continue();
    } catch (e) {
      report.guardError = e.message;
      flush();
      return r.abort();
    }
  });
  const row = (p) =>
    p.locator(".inventory-table-wrap tbody tr").filter({ has: p.getByRole("cell", { name, exact: true }) });
  const list = (p, active) =>
    p
      .getByRole("tablist", { name: "Inventory item status" })
      .getByRole("button", { name: active ? /^Active Items \(/ : /^Archived \(/ })
      .click();
  await Promise.all([list(a, archive), list(b, !archive)]);
  await row(a).waitFor();
  assert.equal(await row(b).count(), 0);
  let click;
  if (archive) {
    await row(a).getByRole("button", { name: "Archive", exact: true }).click();
    const modal = a.getByRole("dialog", { name: "Archive Inventory Item - " + name, exact: true });
    await modal.getByLabel(/Archive Reason/).fill(reason);
    click = modal.getByRole("button", { name: "Archive Item", exact: true });
  } else click = row(a).getByRole("button", { name: "Restore", exact: true });
  if (recovery) {
    assert(observerWire.socket && observerWire.server);
    observerWire.offline = true;
    await b.context().setOffline(true);
    observerWire.socket.close({ code: 1001 });
    observerWire.server.close({ code: 1001 });
  }
  start = performance.now();
  if (recovery) {
    await Promise.all([
      a.waitForEvent("requestfailed", { predicate: (r) => r.url() === endpoint && r.method() === "POST" }),
      click.click()
    ]);
    assert(receipt && !report.guardError);
    const key = "game-parlour-management-system/pending-operations/v1";
    await a.waitForFunction(
      ({ key, id }) => JSON.parse(localStorage.getItem(key) || "[]").some((x) => x.id === id && x.status === "failed"),
      { key, id: report.mutationId }
    );
    assert.equal(await row(b).count(), 0);
    const reconnect = performance.now();
    observerWire.offline = false;
    await b.context().setOffline(false);
    const seen = row(b)
      .waitFor({ timeout: 60000 })
      .then(() => (report.reconnectMs = Math.round(performance.now() - reconnect)));
    await retryPinnedCommand({
      a,
      host,
      entry,
      report,
      endpoint,
      receipt,
      STAGING_PROJECT_REF,
      PRODUCTION_PROJECT_REF
    });
    await seen;
    report.replayConfirmedAndQueueEmpty = true;
  } else {
    await Promise.all([
      a
        .waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST")
        .then(async (r) => {
          report.httpMs = Math.round(performance.now() - start);
          const ack = await r.json();
          assert(r.ok() && ack.event_id && ack.mutation_id === report.mutationId, JSON.stringify(ack));
          report.eventId = ack.event_id;
          report.serverMs = ack.server_duration_ms;
        }),
      row(a)
        .waitFor({ state: "detached", timeout: 60000 })
        .then(() => (report.actorMs = Math.round(performance.now() - start))),
      row(b)
        .waitFor({ timeout: 60000 })
        .then(() => (report.observerMs = Math.round(performance.now() - start))),
      click.click()
    ]);
  }
  assert.equal(sends, recovery ? 2 : 1);
  const after = (await byName())[0];
  assert.equal(after.id, owner.id);
  assert.equal(after.active, !archive);
  assert.equal(Number(after.stock_qty), stock);
  assert.equal(after.price, item.price);
  assert.equal(after.catalog_revision, item.catalog_revision + 1);
  const preservedCatalogFields = (raw) => {
    const fields = { ...raw };
    for (const key of [
      "active",
      "archiveReason",
      "archivedAt",
      "archivedByUserId",
      "catalogRevision",
      "catalogRowVersion"
    ]) {
      delete fields[key];
    }
    return fields;
  };
  assert.deepEqual(preservedCatalogFields(after.raw_data), preservedCatalogFields(item.raw_data));
  assert.equal(after.raw_data.active, !archive);
  if (archive) {
    assert.equal(after.raw_data.archiveReason, reason);
    assert.equal(after.raw_data.archivedByUserId, first.subject);
    assert.equal(Date.parse(after.raw_data.archivedAt), Date.parse(after.archived_at));
  } else assert(!after.raw_data.archiveReason && !after.raw_data.archivedByUserId && !after.raw_data.archivedAt);
  assert.equal(after.archive_reason, archive ? reason : null);
  assert.equal(after.archived_by_user_id, archive ? first.subject : null);
  assert.equal(Boolean(after.archived_at), archive);
  if (archive) await row(b).getByText(new RegExp(reason)).waitFor();
  assert.deepEqual(await movements(), priorMovements);
  assert.deepEqual(await rows("audit_logs", { id: "eq." + report.auditId, select: "action,entity_id,user_id" }), [
    { action: auditAction, entity_id: owner.id, user_id: first.subject }
  ]);
  if (!legacy)
    assert.deepEqual(
      await rows("operational_events", {
        id: "eq." + report.eventId,
        "metadata->>mutation_id": "eq." + report.mutationId,
        select: "event_type,entity_id,created_by"
      }),
      [{ event_type: "inventory_item_availability_changed", entity_id: owner.id, created_by: first.subject }]
    );
  report.versionAfter = await version();
  assert.equal(report.versionAfter, report.versionBefore + (legacy ? 1 : 0));
  Object.assign(report, {
    sends,
    revisionAfter: after.catalog_revision,
    activeAfter: after.active,
    movementCount: priorMovements.length
  });
};

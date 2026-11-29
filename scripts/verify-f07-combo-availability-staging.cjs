const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const retryPinnedCommand = require("./retry-f07-staging-command.cjs");

module.exports = async function verifyComboAvailability(ctx) {
  const { a, b, first, second, org, db, dir, run, phase, read, version, flush, report } = ctx;
  const legacy = phase === "combo-availability-baseline";
  const recovery = phase === "combo-availability-recovery";
  const manifest = (f) => JSON.parse(fs.readFileSync(path.join(dir, f)));
  const combo = manifest("owned-combo-combo-fixture-seed.json");
  const sku = manifest("owned-item-sku-a.json");
  assert.equal(combo.run, run);
  assert.equal(sku.run, run);
  assert.equal(combo.name, "F07 Combo " + run + " combo-fixture seed");
  assert.equal(sku.name, "F07 Catalog " + run + " sku-a");
  const rows = (t, params) => read(t, { organization_id: "eq." + org, ...params });
  const list = (p) =>
    p.getByRole("tablist", { name: "Inventory section" }).getByRole("button", { name: "Combos", exact: true }).click();
  const panel = (p) => p.locator(".combo-list-row").filter({ has: p.getByText(combo.name, { exact: true }) });
  const shown = (p, active) =>
    panel(p)
      .getByText(active ? "Active" : "Archived", { exact: true })
      .waitFor({ timeout: 60000 });
  const legacyUrl = db + "/rest/v1/rpc/commit_admin_data_change",
    nextUrl = db + "/rest/v1/rpc/commit_combo_availability";
  const ep = legacy ? legacyUrl : nextUrl;
  const blocked = legacy ? nextUrl : legacyUrl;
  const current = async () => {
    const parents = await rows("combos", {
      id: "eq." + combo.id,
      select: "id,name,price,type,definition_revision,active"
    });
    assert.equal(parents.length, 1);
    const c = parents[0];
    assert.equal(c.name, combo.name);
    assert.equal(c.price, 25);
    assert.equal(c.type, "consumables");
    assert.deepEqual(
      await rows("combo_fixed_items", { combo_id: "eq." + combo.id, select: "id,sellable_option_id,quantity" }),
      [{ id: combo.fixedId, sellable_option_id: sku.id, quantity: 1 }]
    );
    assert.deepEqual(await rows("inventory_items", { id: "eq." + sku.id, select: "name,active,price,stock_qty" }), [
      { name: sku.name, active: true, price: 20, stock_qty: 2 }
    ]);
    assert.deepEqual(await rows("stock_movements", { item_id: "eq." + sku.id, select: "id" }), []);
    return c;
  };
  Object.assign(report, {
    name: combo.name,
    comboId: combo.id,
    skuId: sku.id,
    actorId: first.subject,
    observerId: second.subject,
    actions: []
  });
  await Promise.all([list(a), list(b)]);
  await a.route(blocked, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
  async function toggle(action, observer = (active) => shown(b, active)) {
    const active = action === "restore",
      prior = await current(),
      auditAction = active ? "combo_restored" : "combo_archived";
    assert.equal(prior.active, !active);
    await Promise.all([shown(a, !active), observer(!active)]);
    const ob = { action, versionBefore: await version(), revisionBefore: prior.definition_revision };
    report.actions.push(ob);
    flush();
    let original,
      receipt,
      start,
      sends = 0;
    function verifyReceipt(result) {
      assert(result.event_id && result.mutation_id === ob.mutationId && !result.idempotent);
      if (!legacy) {
        assert.equal(result.entity_id, combo.id);
        assert.equal(result.action, action);
        assert.equal(result.active, active);
        assert.equal(result.definition_revision, prior.definition_revision + 1);
        assert.deepEqual(result.changed_rows, {
          combos: [combo.id],
          audit_logs: [ob.auditId],
          operational_events: [result.event_id]
        });
      }
    }
    const guard = async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      try {
        const c = route.request().postDataJSON().payload,
          p = c.payload;
        assert.equal(c.organization_id, org);
        assert.equal(c.user_id, first.subject);
        assert(c.mutation_id);
        if (legacy) {
          assert.equal(c.entity_type, "admin_data");
          assert.equal(c.entity_id, "Updating combo status...");
          assert.equal(c.mutation_kind, "commitAdminDataChange");
          for (const [k, v] of Object.entries(p)) if (!["combos", "auditLogs"].includes(k)) assert.deepEqual(v, [], k);
          assert.equal(p.combos.length, 1);
          const d = p.combos[0];
          assert.equal(d.id, combo.id);
          assert.equal(d.name, combo.name);
          assert.equal(d.price, 25);
          assert.equal(d.active, active);
          assert.equal(d.type, "consumables");
          assert.equal(d.includedMinutes, 0);
          assert.equal(d.definitionRevision, prior.definition_revision);
          assert.deepEqual(d.choiceGroups, []);
          assert.deepEqual(d.stationIds, []);
          assert.deepEqual(d.fixedItems, [{ id: combo.fixedId, sellableOptionId: sku.id, quantity: 1 }]);
          assert.equal(p.auditLogs.length, 1);
          const log = p.auditLogs[0];
          assert.equal(log.entityId, combo.id);
          assert.equal(log.entityType, "combo");
          assert.equal(log.userId, first.subject);
          assert.equal(log.action, auditAction);
          ob.auditId = log.id;
        } else {
          assert.equal(c.entity_type, "combo");
          assert.equal(c.entity_id, combo.id);
          assert.equal(c.mutation_kind, "setComboAvailability");
          assert.deepEqual(p, { action, expected_revision: prior.definition_revision, audit_log_id: p.audit_log_id });
          ob.auditId = p.audit_log_id;
        }
        assert(/^audit-[a-z0-9-]+$/i.test(ob.auditId));
        if (original) {
          assert(recovery && sends === 1 && receipt);
          assert.deepEqual(c, original);
        }
        original = c;
        ob.mutationId = c.mutation_id;
        ob.sends = ++sends;
        flush();
        if (recovery && sends === 1) {
          const resp = await route.fetch({ maxRetries: 0 });
          receipt = await resp.json();
          assert(resp.ok(), JSON.stringify(receipt));
          verifyReceipt(receipt);
          Object.assign(ob, { eventId: receipt.event_id, serverMs: receipt.server_duration_ms });
          flush();
          return route.abort("failed");
        }
        return route.continue();
      } catch (e) {
        ob.guardError = e.message;
        flush();
        return route.abort();
      }
    };
    await a.route(ep, guard);
    const button = panel(a).getByRole("button", { name: active ? "Restore" : "Archive", exact: true });
    start = performance.now();
    if (recovery) {
      await Promise.all([
        a.waitForEvent("requestfailed", { predicate: (r) => r.url() === ep && r.method() === "POST" }),
        button.click()
      ]);
      assert(receipt && !ob.guardError, ob.guardError);
      await a.waitForFunction(
        (id) =>
          JSON.parse(localStorage.getItem("game-parlour-management-system/pending-operations/v1") || "[]").some(
            (x) => x.id === id && x.status === "failed"
          ),
        ob.mutationId
      );
      await retryPinnedCommand({ ...ctx, report: ob, endpoint: ep, receipt });
      await ctx.inventoryPanel(a);
      await list(a);
      await Promise.all([shown(a, active), observer(active)]);
    } else {
      const ack = a
        .waitForResponse((r) => r.url() === ep && r.request().method() === "POST")
        .then(async (resp) => {
          ob.httpMs = Math.round(performance.now() - start);
          const result = await resp.json();
          assert(resp.ok(), JSON.stringify(result));
          verifyReceipt(result);
          Object.assign(ob, { eventId: result.event_id, serverMs: result.server_duration_ms });
          flush();
        });
      await Promise.all([
        ack,
        shown(a, active).then(() => (ob.actorMs = Math.round(performance.now() - start))),
        observer(active).then(() => (ob.observerMs = Math.round(performance.now() - start))),
        button.click()
      ]);
    }
    await a.unroute(ep, guard);
    assert.equal(sends, recovery ? 2 : 1);
    const post = await current();
    assert.equal(post.active, active);
    ob.revisionAfter = post.definition_revision;
    assert.equal(ob.revisionAfter, prior.definition_revision + 1);
    assert.deepEqual(await rows("audit_logs", { id: "eq." + ob.auditId, select: "action,entity_id,user_id" }), [
      { action: auditAction, entity_id: combo.id, user_id: first.subject }
    ]);
    if (!legacy)
      assert.deepEqual(
        await rows("operational_events", {
          id: "eq." + ob.eventId,
          "metadata->>mutation_id": "eq." + ob.mutationId,
          select: "event_type,entity_id,created_by"
        }),
        [{ event_type: "combo_availability_changed", entity_id: combo.id, created_by: first.subject }]
      );
    ob.versionAfter = await version();
    assert.equal(ob.versionAfter, ob.versionBefore + (legacy ? 1 : 0));
    ob.result = "passed";
    flush();
  }
  if (phase === "combo-availability-cleanup") {
    const tabs = await rows("customer_tabs", {
      customer_name: "like.F07 Combo Tab " + run + " *",
      select: "id,status,closed_bill_id,close_disposition"
    });
    assert(
      tabs.length &&
        tabs.every((t) => t.status === "closed" && t.closed_bill_id === null && t.close_disposition === "rejected")
    );
    await toggle("archive");
    return require("./cleanup-f07-creation-staging.cjs")(ctx);
  }
  if (phase === "combo-availability-history") {
    const tab = await require("./staging-combo-tab-history.cjs")({
      ...ctx,
      rows,
      name: combo.name,
      comboId: combo.id,
      skus: [sku],
      availability: true
    });
    await tab.apply(false);
    await ctx.inventoryPanel(a);
    await list(a);
    await tab.apply(false, () => toggle("archive", tab.visibleAvailability));
    await toggle("restore", tab.visibleAvailability);
    await tab.apply(true);
    await tab.close();
    return;
  }
  await toggle("archive");
  if (recovery) {
    await a.unroute(ctx.host + "/**");
    await a.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await a.locator("script[type=module][src]").first().getAttribute("src"), ctx.entry);
    await ctx.inventoryPanel(a);
    await list(a);
  }
  await toggle("restore");
};

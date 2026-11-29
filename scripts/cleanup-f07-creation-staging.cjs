// Called after the shared staging harness has verified the deployed SHA and the two signed-in Admin subjects.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

module.exports = async function cleanupCreatedItems({ run, dir, db, org, a, first, report, read, version, flush }) {
  const rows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  const files = fs.readdirSync(dir);
  const fixtures = [];
  for (const filename of files.filter((f) => /^owned-item-[a-z0-9-]+\.json$/.test(f))) {
    const suffix = filename.slice("owned-item-".length, -5);
    const owner = JSON.parse(fs.readFileSync(path.join(dir, filename)));
    assert.equal(owner.run, run);
    assert.equal(owner.name, "F07 Catalog " + run + " " + suffix);
    assert(/^inventory-[0-9a-f-]{36}$/.test(owner.id));
    const sources = files
      .filter((f) => /^(create|creation-candidate|creation-recovery|creation-gap)-[a-z0-9-]+\.json$/.test(f))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f))))
      .filter((x) => x.itemId === owner.id && x.eventId && x.mutationId);
    assert.equal(sources.length, 1, "missing or ambiguous creation receipt for " + suffix);
    const src = sources[0];
    assert.equal(src.run, run);
    assert.equal(src.name, owner.name);
    const [ev] = await rows("operational_events", {
      id: "eq." + src.eventId,
      select: "entity_id,event_type,created_by,metadata"
    });
    assert(ev && ev.created_by === first.subject && ev.metadata.mutation_id === src.mutationId);
    assert.deepEqual(ev.metadata.changed_rows.inventory_items, [owner.id]);
    assert.equal(ev.event_type, src.phase === "create" ? "admin_data_committed" : "inventory_item_created");
    fixtures.push({ ...owner, suffix });
  }
  assert(fixtures.length > 0);
  // A failed proof can leave a run-owned empty tab. Reconcile its exact opening actor and reject only an empty, unbilled source.
  report.closedFailedTabs = [];
  for (const filename of files.filter((f) => /^creation-gap-[a-z0-9-]+\.json$/.test(f))) {
    const gap = JSON.parse(fs.readFileSync(path.join(dir, filename)));
    if (gap.result !== "failed" || !gap.tabId) continue;
    assert.equal(gap.run, run);
    assert(fixtures.some((f) => f.id === gap.itemId));
    const [tab] = await rows("customer_tabs", {
      id: "eq." + gap.tabId,
      select: "id,customer_name,status,close_disposition,closed_bill_id,updated_at"
    });
    assert.equal(tab?.customer_name, "F07 Create Tab " + run + " " + gap.trial);
    assert.equal(tab.closed_bill_id, null);
    if (tab.status === "closed") {
      assert.equal(tab.close_disposition, "rejected");
      continue;
    }
    assert.equal(tab.status, "open");
    const opened = await rows("operational_events", {
      entity_id: "eq." + tab.id,
      event_type: "eq.open_customer_tab",
      select: "created_by"
    });
    assert.deepEqual(opened, [{ created_by: gap.observerId }]);
    assert.deepEqual(await rows("customer_tab_items", { customer_tab_id: "eq." + tab.id, select: "id" }), []);
    const suffix = tab.id.slice("customer-tab-".length);
    assert(/^[0-9a-f-]{36}$/.test(suffix));
    const cmd = {
      organization_id: org,
      mutation_id: "f07-create-clean-tab-" + suffix,
      mutation_kind: "rejectCustomerTab",
      entity_type: "customer_tab",
      entity_id: tab.id,
      payload: {
        reason: "F07 creation gap empty tab cleanup " + run + " " + gap.trial,
        audit_log_id: "audit-f07-create-tab-" + suffix,
        expected_revision: tab.updated_at
      }
    };
    const res = await a.request.post(db + "/rest/v1/rpc/commit_customer_tab_rejection", {
      headers: first.headers,
      data: { payload: cmd }
    });
    const ack = await res.json();
    assert(
      res.ok() && ack.mutation_id === cmd.mutation_id && ack.entity_id === tab.id && ack.event_id,
      JSON.stringify(ack)
    );
    report.closedFailedTabs.push({ tabId: tab.id, eventId: ack.event_id });
    flush();
  }
  const fixtureTabs = await rows("customer_tabs", {
    customer_name: "like.F07 Create Tab " + run + " *",
    select: "id,status,close_disposition,closed_bill_id"
  });
  assert(
    fixtureTabs.every((t) => t.status === "closed" && t.close_disposition === "rejected" && t.closed_bill_id === null),
    "an owned test tab is open"
  );
  report.versionBefore = await version();
  report.items = [];
  for (const f of fixtures) {
    const item = async () => {
      const result = await rows("inventory_items", {
        id: "eq." + f.id,
        select: "name,stock_qty,price,active,catalog_revision,archive_reason"
      });
      assert.equal(result.length, 1);
      assert.equal(result[0].name, f.name);
      assert.equal(Number(result[0].price), 20);
      return result[0];
    };
    const initial = await item();
    const reason = "F07 item creation cleanup " + run + " " + f.suffix;
    const suffix = f.id.slice("inventory-".length);
    const moves = () => rows("stock_movements", { item_id: "eq." + f.id, select: "id,quantity,type,reason,user_id" });
    const events = [];
    const send = async (rpc, kind, mid, payload) => {
      const cmd = {
        organization_id: org,
        entity_type: "inventory_item",
        entity_id: f.id,
        mutation_id: mid,
        mutation_kind: kind,
        payload
      };
      const response = await a.request.post(db + "/rest/v1/rpc/" + rpc, {
        headers: first.headers,
        data: { payload: cmd }
      });
      const result = await response.json();
      assert(
        response.ok() && result.mutation_id === mid && result.entity_id === f.id && result.event_id,
        JSON.stringify(result)
      );
      events.push(result.event_id);
    };
    if (Number(initial.stock_qty) === 2) {
      assert(initial.active);
      assert.deepEqual(await moves(), []);
      await send(
        "commit_inventory_stock_movement",
        "recordInventoryStockMovement",
        "f07-create-clean-stock-" + suffix,
        {
          movement_type: "adjustment",
          quantity: 2,
          reason,
          stock_movement_id: "stock-f07-create-" + suffix,
          audit_log_id: "audit-f07-create-stock-" + suffix,
          expected_catalog_revision: initial.catalog_revision
        }
      );
    }
    assert.deepEqual(await moves(), [
      { id: "stock-f07-create-" + suffix, quantity: -2, type: "adjustment", reason, user_id: first.subject }
    ]);
    const reduced = await item();
    assert.equal(reduced.stock_qty, 0);
    if (reduced.active)
      await send(
        "commit_inventory_item_availability",
        "setInventoryItemAvailability",
        "f07-create-clean-archive-" + suffix,
        {
          action: "archive",
          reason,
          audit_log_id: "audit-f07-create-archive-" + suffix,
          expected_catalog_revision: reduced.catalog_revision
        }
      );
    const end = await item();
    assert.equal(end.active, false);
    assert.equal(end.stock_qty, 0);
    assert.equal(end.archive_reason, reason);
    report.items.push({ id: f.id, suffix: f.suffix, active: end.active, stock: end.stock_qty, events });
    flush();
  }
  report.versionAfter = await version();
  assert.equal(report.versionAfter, report.versionBefore);
};

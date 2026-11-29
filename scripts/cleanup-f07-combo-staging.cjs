const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cleanupItems = require("./cleanup-f07-creation-staging.cjs");

module.exports = async function cleanupCombos(ctx) {
  const { dir, run, org, db, a, first, read, report, flush, version } = ctx;
  const rows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  const tabs = await rows("customer_tabs", {
    customer_name: "like.F07 Combo Tab " + run + " *",
    select: "id,status,closed_bill_id,close_disposition"
  });
  assert(
    tabs.length > 0 &&
      tabs.every((t) => t.status === "closed" && t.close_disposition === "rejected" && t.closed_bill_id === null),
    "An owned combo-history tab is open or billed"
  );
  const skus = ["sku-a", "sku-b"].map((s) => JSON.parse(fs.readFileSync(path.join(dir, "owned-item-" + s + ".json"))));
  assert(skus.every((s) => s.run === run));
  const comboFiles = fs
    .readdirSync(dir)
    .filter((f) => /^owned-combo-combo-(baseline|candidate|history|recovery)-[a-z0-9-]+\.json$/.test(f));
  assert(comboFiles.length);
  report.cleanupVersionBefore = await version();
  report.combos = [];
  for (const f of comboFiles) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f))),
      source = JSON.parse(fs.readFileSync(path.join(dir, f.replace("owned-combo-", ""))));
    assert.equal(m.run, run);
    assert.equal(source.run, run);
    assert.equal(m.name, "F07 Combo " + run + " " + source.phase + " " + source.trial);
    assert.equal(m.name, source.name);
    assert(/^combo-[0-9a-f-]{36}$/.test(m.id) && /^combo-fixed-[0-9a-f-]{36}$/.test(m.fixedId));
    const create = source.actions.find((x) => x.action === "create");
    assert.equal(source.comboId, m.id);
    assert(create?.eventId && create?.auditId && create?.mutationId);
    assert.deepEqual(await rows("audit_logs", { id: "eq." + create.auditId, select: "user_id,action,entity_id" }), [
      { user_id: first.subject, action: "combo_created", entity_id: m.id }
    ]);
    const [ev] = await rows("operational_events", {
      id: "eq." + create.eventId,
      "metadata->>mutation_id": "eq." + create.mutationId,
      select: "created_by,event_type"
    });
    assert(
      ev.created_by === first.subject &&
        ev.event_type === (source.phase === "combo-baseline" ? "admin_data_committed" : "combo_definition_saved")
    );
    const state = async () => {
      const [c] = await rows("combos", {
        id: "eq." + m.id,
        name: "eq." + m.name,
        select: "id,name,active,type,price,included_minutes,definition_revision"
      });
      const fixed = await rows("combo_fixed_items", {
        combo_id: "eq." + m.id,
        select: "id,sellable_option_id,quantity"
      });
      assert(c.type === "consumables" && c.included_minutes === 0 && fixed.length === 1 && fixed[0].id === m.fixedId);
      const which = c.price === 25 ? 0 : c.price === 35 ? 1 : -1;
      assert(which !== -1);
      assert.equal(fixed[0].sellable_option_id, skus[which].id);
      assert.equal(fixed[0].quantity, which + 1);
      assert.deepEqual(await rows("combo_choice_groups", { combo_id: "eq." + m.id, select: "id" }), []);
      assert.deepEqual(await rows("combo_station_targets", { combo_id: "eq." + m.id, select: "station_id" }), []);
      return { c, fixed: fixed[0] };
    };
    const { c, fixed } = await state();
    let eventId;
    if (c.active) {
      const suffix = c.id.slice(6),
        mid = "f07-combo-clean-" + suffix;
      const cmd = {
        organization_id: org,
        mutation_kind: "saveComboDefinition",
        mutation_id: mid,
        entity_id: m.id,
        entity_type: "combo",
        payload: {
          action: "edit",
          expected_revision: c.definition_revision,
          audit_log_id: "audit-f07-combo-clean-" + suffix,
          combo: {
            name: m.name,
            type: "consumables",
            active: false,
            price: c.price,
            includedMinutes: 0,
            stationIds: [],
            choiceGroups: [],
            fixedItems: [{ id: fixed.id, sellableOptionId: fixed.sellable_option_id, quantity: fixed.quantity }]
          }
        }
      };
      const r = await a.request.post(db + "/rest/v1/rpc/commit_combo_definition", {
        headers: first.headers,
        data: { payload: cmd }
      });
      const ack = await r.json();
      assert(r.ok() && ack.event_id && ack.mutation_id === mid && ack.entity_id === m.id, JSON.stringify(ack));
      eventId = ack.event_id;
    }
    const end = await state();
    assert.equal(end.c.active, false);
    report.combos.push({ id: m.id, active: false, revision: end.c.definition_revision, eventId });
    flush();
  }
  await cleanupItems(ctx);
  report.cleanupVersionAfter = await version();
  assert.equal(report.cleanupVersionAfter, report.cleanupVersionBefore);
};

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cleanupItems = require("./cleanup-f07-creation-staging.cjs");

module.exports = async function cleanupCombos(ctx) {
  const { dir, run, org, db, a, first, read, report, flush, version } = ctx;
  const rows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  // A stale rejection can leave a successfully exercised history fixture open. Retry only after a new UI login and exact revision read.
  for (const f of fs.readdirSync(dir).filter((f) => /^combo-history-[a-z0-9-]+\.json$/.test(f))) {
    const h = JSON.parse(fs.readFileSync(path.join(dir, f)));
    if (h.result !== "failed" || !h.error?.includes("customer_tab_changed")) continue;
    assert.equal(h.run, run);
    assert.equal(h.observerId, ctx.second.subject);
    assert.equal(h.applications.length, 2);
    const fixture = "F07 Combo Tab " + run + " " + h.trial;
    const [tab] = await rows("customer_tabs", {
      id: "eq." + h.tabId,
      customer_name: "eq." + fixture,
      select: "id,status,closed_bill_id,close_disposition,updated_at"
    });
    assert(tab && tab.closed_bill_id === null);
    if (tab.status === "closed") {
      assert.equal(tab.close_disposition, "rejected");
      continue;
    }
    assert.equal(tab.status, "open");
    const getApps = () =>
      rows("customer_tab_combo_applications", {
        customer_tab_id: "eq." + tab.id,
        select: "id,combo_id,price,fixed_items,raw_data",
        order: "applied_at.asc,id.asc"
      });
    const getLines = () =>
      rows("customer_tab_items", {
        customer_tab_id: "eq." + tab.id,
        select: "id,combo_id,combo_application_id,inventory_item_id,quantity,unit_price,raw_data",
        order: "added_at.asc,id.asc"
      });
    const apps = await getApps(),
      lines = await getLines();
    assert.equal(apps.length, 2);
    assert.equal(lines.length, 2);
    for (const [i, ap] of apps.entries()) {
      const proof = h.applications[i],
        l = lines[i];
      assert(
        ap.id === proof.applicationId &&
          ap.combo_id === h.comboId &&
          ap.price === proof.comboPrice &&
          ap.raw_data.definitionRevision === i + 1
      );
      assert(
        l.id === proof.lineId &&
          l.combo_application_id === ap.id &&
          l.inventory_item_id === proof.itemId &&
          l.quantity === proof.includedQuantity &&
          l.unit_price === 0
      );
    }
    const b = ctx.b;
    const chip = (p) =>
      p.locator(".sale-tab-list-section button.tab-chip").filter({ has: p.getByText(fixture, { exact: true }) });
    await Promise.all(
      [a, b].map(async (p) => {
        await p.getByRole("button", { name: "Consumables Tab", exact: true }).click();
        await chip(p).waitFor();
      })
    );
    await chip(b).evaluate((el) => el.click());
    await chip(b)
      .getByText(/₹60\.00/)
      .waitFor();
    const ep = db + "/rest/v1/rpc/commit_customer_tab_rejection",
      reason = "F07 combo history completed " + run + " " + h.trial;
    for (const rpc of ["reject_customer_tab", "reject_customer_tab_v2"])
      await b.route(db + "/rest/v1/rpc/" + rpc, (r) => r.abort());
    await b.route(ep, (r) => {
      if (r.request().method() !== "POST") return r.continue();
      const c = r.request().postDataJSON().payload;
      if (
        c.organization_id !== org ||
        c.entity_type !== "customer_tab" ||
        c.entity_id !== tab.id ||
        c.mutation_kind !== "rejectCustomerTab" ||
        c.payload.reason !== reason ||
        c.payload.expected_revision !== tab.updated_at
      )
        return r.abort();
      report.rejectionRevision = c.payload.expected_revision;
      return r.continue();
    });
    b.once("dialog", (d) =>
      d.type() === "prompt" && /reason.*reject/i.test(d.message()) ? d.accept(reason) : d.dismiss()
    );
    const [res] = await Promise.all([
      b.waitForResponse((r) => r.url() === ep && r.request().method() === "POST"),
      b.getByRole("button", { name: "Reject Tab", exact: true }).click()
    ]);
    const ack = await res.json();
    assert(res.ok() && ack.entity_id === tab.id && ack.event_id, JSON.stringify(ack));
    await Promise.all([a, b].map((p) => chip(p).waitFor({ state: "detached", timeout: 60000 })));
    assert.deepEqual(await getApps(), apps);
    assert.deepEqual(await getLines(), lines);
    report.rejectedHistoryTab = { id: tab.id, eventId: ack.event_id, historicalRowsUnchanged: true };
    flush();
  }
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
        user_id: first.subject,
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

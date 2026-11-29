const assert = require("node:assert/strict");
const { openStagingCustomerTab } = require("./staging-customer-tab-rejection.cjs");

module.exports = async function openComboHistory({
  a,
  b,
  db,
  org,
  rows,
  report,
  flush,
  run,
  trial,
  name,
  comboId,
  skus,
  first,
  second
}) {
  const fixture = "F07 Combo Tab " + run + " " + trial;
  const readTab = () =>
    rows("customer_tabs", {
      customer_name: "eq." + fixture,
      select: "id,status,close_disposition,close_reason,closed_bill_id"
    });
  const record = (s) => {
    (report.tabSteps ||= []).push(s);
    flush();
  };
  const tab = await openStagingCustomerTab({ a: b, b: a, db, rows: readTab, fixture, report, record });
  const rpc = db + "/rest/v1/rpc/apply_customer_tab_combo";
  const appRows = () =>
    rows("customer_tab_combo_applications", {
      customer_tab_id: "eq." + tab.id,
      select: "id,combo_id,combo_name,price,fixed_items,choices,raw_data",
      order: "applied_at.asc,id.asc"
    });
  const lineRows = () =>
    rows("customer_tab_items", {
      customer_tab_id: "eq." + tab.id,
      select:
        "id,inventory_item_id,name,quantity,unit_price,stock_units_per_sale,combo_application_id,combo_id,raw_data",
      order: "added_at.asc,id.asc"
    });
  const stock = async () =>
    Promise.all(
      skus.map(async (s) => {
        const [i] = await rows("inventory_items", { id: "eq." + s.id, select: "name,stock_qty,price" });
        assert.deepEqual(i, { name: s.name, stock_qty: 2, price: 20 });
        assert.deepEqual(await rows("stock_movements", { item_id: "eq." + s.id, select: "id" }), []);
        return i;
      })
    );
  assert.deepEqual(await appRows(), []);
  assert.deepEqual(await lineRows(), []);
  await stock();
  const applications = [],
    lines = [];
  const card = b.locator(".combo-sale-card").filter({ has: b.getByText(name, { exact: true }) });
  const visibleDefinition = async (edit) => {
    const sku = skus[edit ? 1 : 0],
      price = edit ? 35 : 25,
      qty = edit ? 2 : 1;
    await Promise.all([
      card.getByText("₹" + price.toFixed(2), { exact: true }).waitFor({ timeout: 60000 }),
      card.getByText("Includes " + qty + " x " + sku.name, { exact: true }).waitFor({ timeout: 60000 })
    ]);
  };
  const apply = async (edit) => {
    const sku = skus[edit ? 1 : 0],
      price = edit ? 35 : 25,
      qty = edit ? 2 : 1;
    await visibleDefinition(edit);
    // Capture existing snapshots before the second click, including their immutable raw payloads.
    assert.deepEqual(await appRows(), applications);
    assert.deepEqual(await lineRows(), lines);
    let appId,
      lineId,
      mid,
      sent = false,
      guardError;
    const guard = async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      try {
        assert(!sent);
        const c = r.request().postDataJSON().payload,
          p = c.payload;
        assert(
          c.organization_id === org &&
            c.mutation_kind === "applyCustomerTabCombo" &&
            c.entity_type === "customer_tab" &&
            c.entity_id === tab.id
        );
        assert.equal(p.customerTabId, tab.id);
        const app = p.comboApplication;
        assert(
          app.comboId === comboId &&
            app.comboName === name &&
            app.price === price &&
            /^combo-app-[a-z0-9-]+$/.test(app.id)
        );
        assert.equal(app.definitionRevision, edit ? 2 : 1);
        assert.equal(app.fixedItems.length, 1);
        assert.deepEqual(app.choices, []);
        const fixed = app.fixedItems[0];
        assert.equal(fixed.inventoryItemId, sku.id);
        assert.equal(fixed.quantity, qty);
        assert.equal(fixed.name, sku.name);
        assert.equal(fixed.unitPrice, 20);
        assert.equal(fixed.stockUnitsPerSale, 1);
        assert.equal(p.items.length, 1);
        const line = p.items[0];
        assert(
          line.comboApplicationId === app.id &&
            line.comboId === comboId &&
            line.inventoryItemId === sku.id &&
            line.quantity === qty &&
            line.unitPrice === 0
        );
        assert(
          /^customer-tab-item-[a-z0-9-]+$/.test(line.id) && line.name === sku.name && line.stockUnitsPerSale === 1
        );
        assert.equal(p.auditLog.entityId, tab.id);
        assert.equal(p.auditLog.userId, second.subject);
        assert.equal(p.auditLog.action, "customer_tab_combo_applied");
        mid = c.mutation_id;
        appId = app.id;
        lineId = line.id;
        sent = true;
      } catch (e) {
        guardError = e.message;
        report.tabGuardError = e.message;
        flush();
        return r.abort();
      }
      return r.continue();
    };
    await b.route(rpc, guard);
    const [response] = await Promise.all([
      b.waitForResponse((r) => r.url() === rpc && r.request().method() === "POST"),
      card.getByRole("button", { name: "Apply", exact: true }).click()
    ]);
    const ack = await response.json();
    assert(response.ok() && ack.event_id && ack.mutation_id === mid, JSON.stringify(ack));
    assert(!guardError, guardError);
    await b.unroute(rpc, guard);
    const shown = b.locator(".combo-package-row").filter({ has: b.getByText(name, { exact: true }) });
    await shown.getByText("₹" + price.toFixed(2), { exact: true }).waitFor();
    const nextApps = await appRows(),
      nextLines = await lineRows();
    assert.deepEqual(nextApps.slice(0, -1), applications);
    assert.deepEqual(nextLines.slice(0, -1), lines);
    const added = nextApps.at(-1),
      line = nextLines.at(-1);
    assert(added.id === appId && added.price === price && added.combo_id === comboId && added.fixed_items.length === 1);
    assert.equal(added.raw_data.definitionRevision, edit ? 2 : 1);
    assert.equal(added.fixed_items[0].inventoryItemId, sku.id);
    assert.equal(added.fixed_items[0].quantity, qty);
    assert(
      line.id === lineId &&
        line.inventory_item_id === sku.id &&
        line.quantity === qty &&
        line.unit_price === 0 &&
        line.combo_application_id === appId
    );
    assert.deepEqual(
      await rows("operational_events", { id: "eq." + ack.event_id, select: "event_type,entity_id,created_by" }),
      [{ event_type: "apply_customer_tab_combo", entity_id: tab.id, created_by: second.subject }]
    );
    applications.push(added);
    lines.push(line);
    report.applications = applications.map((v, i) => ({
      applicationId: v.id,
      comboPrice: v.price,
      itemId: lines[i].inventory_item_id,
      includedQuantity: lines[i].quantity,
      includedUnitPrice: lines[i].unit_price,
      lineId: lines[i].id
    }));
    (report.tabApplyEvents ||= []).push(ack.event_id);
    if (edit) {
      await shown.getByText("₹25.00", { exact: true }).waitFor();
      await tab
        .chip(b)
        .getByText(/₹60\.00/)
        .waitFor();
      assert.equal(
        applications.reduce((sum, app) => sum + app.price, 0),
        60
      );
    }
    await stock();
    flush();
  };
  const close = async () => {
    await tab.openPanel(a);
    const reason = "F07 combo history completed " + run + " " + trial,
      ep = db + "/rest/v1/rpc/commit_customer_tab_rejection";
    for (const n of ["reject_customer_tab", "reject_customer_tab_v2"])
      await b.route(db + "/rest/v1/rpc/" + n, (r) => r.abort());
    await b.route(ep, (r) => {
      if (r.request().method() !== "POST") return r.continue();
      const cmd = r.request().postDataJSON().payload;
      return cmd.organization_id === org &&
        cmd.mutation_kind === "rejectCustomerTab" &&
        cmd.entity_type === "customer_tab" &&
        cmd.entity_id === tab.id &&
        cmd.payload.reason === reason
        ? r.continue()
        : r.abort();
    });
    b.once("dialog", (d) =>
      d.type() === "prompt" && /reason.*reject/i.test(d.message()) ? d.accept(reason) : d.dismiss()
    );
    const [res] = await Promise.all([
      b.waitForResponse((r) => r.url() === ep && r.request().method() === "POST"),
      b.getByRole("button", { name: "Reject Tab", exact: true }).click()
    ]);
    assert(res.ok(), JSON.stringify(await res.json()));
    await Promise.all([
      tab.chip(b).waitFor({ state: "detached", timeout: 60000 }),
      tab.chip(a).waitFor({ state: "detached", timeout: 60000 })
    ]);
    assert.deepEqual(await readTab(), [
      { id: tab.id, status: "closed", close_disposition: "rejected", close_reason: reason, closed_bill_id: null }
    ]);
    assert.deepEqual(await appRows(), applications);
    assert.deepEqual(await lineRows(), lines);
    await stock();
    report.closedWithoutBill = true;
    report.historicalRowsVerifiedAfterRejection = true;
    flush();
  };
  return { apply, visibleDefinition, close };
};

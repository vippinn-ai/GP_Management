const assert = require("node:assert/strict");
const timingItem = { id: "inventory-6212b171-4db2-4b9d-88b9-4ec5a0533f99", name: "COCONUT WATER" };
async function openStagingCustomerTab({ a, b, db, rows, fixture, report, record }) {
  const openPanel = async (p) => {
    await p.getByRole("button", { name: "Consumables Tab", exact: true }).click();
    await p.getByRole("heading", { name: "Consumables Catalog", exact: true }).waitFor();
  };
  const chip = (p) =>
    p.locator(".sale-tab-list-section button.tab-chip").filter({ has: p.getByText(fixture, { exact: true }) });
  assert.equal((await rows()).length, 0);
  await Promise.all([openPanel(a), openPanel(b)]);
  const openEndpoint = db + "/rest/v1/rpc/open_customer_tab";
  let openedId;
  await a.route(openEndpoint, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const cmd = route.request().postDataJSON()?.payload;
    if (
      cmd?.organization_id !== "org-primary" ||
      openedId ||
      cmd?.mutation_kind !== "openCustomerTab" ||
      cmd?.entity_type !== "customer_tab" ||
      !cmd.entity_id ||
      cmd.payload?.tab?.id !== cmd.entity_id ||
      cmd.payload?.auditLog?.entityId !== cmd.entity_id ||
      cmd.payload?.customer?.name !== fixture ||
      cmd.payload?.tab?.status !== "open" ||
      (cmd.payload?.tab?.continuedFromSessionIds?.length || 0) !== 0 ||
      cmd?.payload?.tab?.customerName !== fixture
    )
      return route.abort();
    openedId = cmd.entity_id;
    return route.continue();
  });
  await a.getByLabel("Customer Name", { exact: true }).fill(fixture);
  const [opened] = await Promise.all([
    a.waitForResponse((r) => r.url() === openEndpoint && r.request().method() === "POST"),
    a.getByRole("button", { name: "Open / Find Tab", exact: true }).click()
  ]);
  assert(opened.ok(), "could not open exact staging tab");
  record("exact fixture open");
  await Promise.all([chip(a).waitFor(), chip(b).waitFor()]);
  await chip(a).evaluate((el) => el.click());
  record("selected fixture");
  const initial = await rows();
  assert.equal(initial.length, 1);
  assert.equal(initial[0].status, "open");
  assert.equal(initial[0].id, openedId);
  report.tabId = initial[0].id;
  return { id: openedId, openPanel, chip };
}

async function prepareCustomerTab({ a, b, db, read, rows, fixture, report, record, item = timingItem, existingTab }) {
  const itemId = item.id;
  const inventory = async () => {
    const [stock, movements] = await Promise.all([
      read("inventory_items", { organization_id: "eq.org-primary", id: "eq." + itemId, select: "id,name,stock_qty" }),
      read("stock_movements", { organization_id: "eq.org-primary", item_id: "eq." + itemId, select: "id" })
    ]);
    assert.equal(stock.length, 1);
    assert.equal(stock[0].name, item.name);
    return { physical: stock[0].stock_qty, movements: movements.length };
  };
  const stockBefore = await inventory();
  assert(stockBefore.physical > 0);
  const { id, openPanel, chip } =
    existingTab || (await openStagingCustomerTab({ a, b, db, rows, fixture, report, record }));
  if (existingTab) {
    assert.equal(report.tabId, id);
    await Promise.all([openPanel(a), openPanel(b)]);
    const current = await rows();
    assert.equal(current.length, 1);
    assert.equal(current[0].id, id);
    assert.equal(current[0].status, "open");
    if (!(await chip(a).evaluate((el) => el.classList.contains("is-active")))) {
      await chip(a).evaluate((el) => el.click());
    }
    assert(await chip(a).evaluate((el) => el.classList.contains("is-active")));
  }
  const addEndpoint = db + "/rest/v1/rpc/add_customer_tab_item";
  let addedLineId;
  await a.route(addEndpoint, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const cmd = route.request().postDataJSON()?.payload;
    if (
      cmd?.organization_id !== "org-primary" ||
      addedLineId ||
      cmd?.entity_type !== "customer_tab" ||
      cmd?.entity_id !== report.tabId ||
      !cmd.payload?.line?.id ||
      cmd.payload?.auditLog?.entityId !== report.tabId ||
      cmd.payload?.quantityDelta !== 1 ||
      cmd?.mutation_kind !== "addCustomerTabItem" ||
      cmd?.payload?.customerTabId !== report.tabId ||
      cmd?.payload?.line?.inventoryItemId !== itemId ||
      cmd?.payload?.line?.quantity !== 1
    )
      return route.abort();
    addedLineId = cmd.payload.line.id;
    return route.continue();
  });
  assert.equal(
    (
      await read("customer_tab_items", {
        organization_id: "eq.org-primary",
        customer_tab_id: "eq." + report.tabId,
        select: "id"
      })
    ).length,
    0
  );
  const [added] = await Promise.all([
    a.waitForResponse((r) => r.url() === addEndpoint && r.request().method() === "POST"),
    a
      .locator("button.catalog-card")
      .filter({ has: a.getByText(item.name, { exact: true }) })
      .evaluate((el) => el.click())
  ]);
  assert(added.ok(), "could not reserve staging item");
  await Promise.all(
    [a, b].map((p) =>
      chip(p)
        .filter({ hasText: /1 item/ })
        .waitFor()
    )
  );
  const lines = () =>
    read("customer_tab_items", {
      organization_id: "eq.org-primary",
      customer_tab_id: "eq." + report.tabId,
      select: "id,inventory_item_id,quantity,stock_units_per_sale"
    });
  const reserved = await lines();
  assert.equal(reserved.length, 1);
  assert.equal(reserved[0].id, addedLineId);
  assert.equal(reserved[0].inventory_item_id, itemId);
  assert.equal(Number(reserved[0].quantity), 1);
  await a
    .locator(".sync-detail-card")
    .getByText(/^Synced/)
    .waitFor();
  record("both terminals saw one reserved item on the exact synthetic tab");
  const waitClosed = async (p) => {
    await p.getByRole("heading", { name: "Consumables Catalog", exact: true }).waitFor();
    await chip(p).waitFor({ state: "detached", timeout: 60000 });
  };

  return {
    id: report.tabId,
    rejectButton: a.getByRole("button", { name: "Reject Tab", exact: true }),
    isPresent: () => chip(b).isVisible(),
    openPanel,
    waitClosed,
    verifyEffects: async () => {
      assert.deepEqual(await lines(), reserved);
      const stockAfter = await inventory();
      assert.deepEqual(stockAfter, stockBefore);
      report.stockBefore = stockBefore;
      report.stockAfter = stockAfter;
    }
  };
}
module.exports = { openStagingCustomerTab, prepareCustomerTab };

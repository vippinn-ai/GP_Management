// Shared entry point verifies the stage ref, run-owned manifest, served SHA and two different Admin subjects.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const retryPinnedCommand = require("./retry-f07-staging-command.cjs");
const { openStagingCustomerTab, prepareCustomerTab } = require("./staging-customer-tab-rejection.cjs");

function messageFields(data) {
  try {
    const p = JSON.parse(String(data));
    return Array.isArray(p) ? { ref: p[1], topic: p[2], event: p[3], payload: p[4] } : p;
  } catch {
    return {};
  }
}

async function holdCatalogJoin({ page, db, name, report, flush, inventoryPanel }) {
  const topic = "realtime:operational-events-sync";
  let held,
    released = false,
    joined = false;
  const pendingSnapshots = [];
  report.suppressedCreationEvents = 0;
  const fullCatalog = (url) =>
    url.pathname === "/rest/v1/inventory_items" &&
    url.searchParams.get("select")?.includes("sale_variants(") &&
    url.searchParams.get("id")?.startsWith("gt.");
  page.on("response", (response) => {
    const u = new URL(response.url());
    if (released || u.origin !== db || !response.ok() || !fullCatalog(u)) return;
    pendingSnapshots.push(
      response.json().then((data) => {
        assert(Array.isArray(data) && !data.some((i) => i.name === name));
        if (data.length < Number(u.searchParams.get("limit")))
          report.initialCatalogCompleteAt = new Date().toISOString();
      })
    );
  });
  await page.context().routeWebSocket(db.replace("https:", "wss:") + "/**", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const frame = messageFields(message);
      if (frame.topic === topic && frame.event === "phx_join" && !released) {
        held = { send: () => server.send(message), ref: frame.ref };
        report.joinHeldAt = new Date().toISOString();
      } else server.send(message);
    });
    server.onMessage((message) => {
      const frame = messageFields(message);
      if (
        frame.topic === topic &&
        frame.event === "phx_reply" &&
        frame.ref === held?.ref &&
        frame.payload?.status === "ok"
      ) {
        joined = true;
        report.subscribedAt = new Date().toISOString();
      }
      const record = frame.payload?.data?.record ?? frame.payload?.record;
      if (frame.topic === topic && frame.event === "postgres_changes" && record?.event_type === "inventory_item_created" &&
          report.itemId && record.entity_id === report.itemId) {
        report.suppressedCreationEvents++;
        return;
      }
      socket.send(message);
    });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await inventoryPanel(page);
  const until = Date.now() + 30000;
  while (Date.now() < until && (!held || !report.initialCatalogCompleteAt)) {
    await Promise.all(pendingSnapshots);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(
    held && !joined && report.initialCatalogCompleteAt,
    "Could not hold the actual operational-events subscription after the initial catalog read"
  );
  flush();
  return {
    release() {
      assert(held && !released && !joined);
      released = true;
      report.joinReleasedAt = new Date().toISOString();
      held.send();
    },
    joined: () => joined
  };
}

module.exports = async function verifyCreation({
  phase,
  trial,
  run,
  name,
  report,
  manifestFile,
  a,
  b,
  org,
  first,
  second,
  host,
  db,
  entry,
  read,
  byName,
  version,
  flush,
  inventoryPanel,
  STAGING_PROJECT_REF,
  PRODUCTION_PROJECT_REF
}) {
  const recovery = phase === "creation-recovery",
    gap = phase === "creation-gap";
  const rows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  const byUi = (p) =>
    p.locator(".inventory-table-wrap tbody tr").filter({ has: p.getByRole("cell", { name, exact: true }) });
  const endpoint = db + "/rest/v1/rpc/commit_inventory_item_creation",
    legacy = db + "/rest/v1/rpc/commit_admin_data_change";
  const fixture = "F07 Create Tab " + run + " " + trial;
  const tabRows = () =>
    rows("customer_tabs", {
      customer_name: "eq." + fixture,
      select: "id,status,close_disposition,close_reason,closed_bill_id"
    });
  report.createActorId = first.subject;
  report.observerId = second.subject;
  let tab, gate;
  const record = (step) => {
    (report.tabSteps ||= []).push(step);
    flush();
  };
  if (gap) {
    // Open the actual bill source before the item exists. It stays open across the second operator's reconnect.
    report.versionBeforeTabOpen = await version();
    tab = await openStagingCustomerTab({ a: b, b: a, db, rows: tabRows, fixture, report, record });
    report.versionAfterTabOpen = await version();
    await inventoryPanel(a);
    gate = await holdCatalogJoin({ page: b, db, name, report, flush, inventoryPanel });
  }
  assert.equal(await byUi(a).count(), 0);
  assert.equal(await byUi(b).count(), 0);
  const form = a.getByRole("button", { name: "Create Item", exact: true }).locator("xpath=ancestor::form");
  await form.getByLabel("Item Name", { exact: true }).fill(name);
  await form.locator("select").first().selectOption({ label: "Beverages" });
  await form.getByLabel("Price", { exact: true }).fill("20");
  await form.getByLabel("Opening Stock", { exact: true }).fill("2");
  await form.getByLabel("Low Stock Threshold", { exact: true }).fill("0");
  const submit = form.getByRole("button", { name: "Create Item", exact: true });
  let receipt,
    original,
    sends = 0,
    start;
  const accept = (cmd) => {
    assert.equal(cmd.organization_id, org);
    assert.equal(cmd.mutation_kind, "createInventoryItem");
    assert.equal(cmd.entity_type, "inventory_item");
    assert(/^inventory-[a-z0-9-]+$/i.test(cmd.entity_id) && cmd.mutation_id);
    const payload = cmd.payload;
    assert(/^audit-[a-z0-9-]+$/i.test(payload.audit_log_id));
    assert.deepEqual(payload, {
      item: {
        name,
        category: "Beverages",
        price: 20,
        stockQty: 2,
        lowStockThreshold: 0,
        unit: "piece",
        isReusable: false,
        sellBaseItem: true,
        saleVariants: []
      },
      audit_log_id: payload.audit_log_id
    });
    if (original) {
      assert(recovery && sends === 1 && receipt);
      assert.deepEqual(original, cmd);
    } else {
      fs.writeFileSync(manifestFile, JSON.stringify({ run, name, id: cmd.entity_id }), { flag: "wx" });
      original = cmd;
    }
    Object.assign(report, { itemId: cmd.entity_id, mutationId: cmd.mutation_id, auditId: payload.audit_log_id });
    flush();
  };
  await a.route(legacy, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
  await a.route(endpoint, async (r) => {
    if (r.request().method() !== "POST") return r.continue();
    try {
      const cmd = r.request().postDataJSON().payload;
      accept(cmd);
      sends++;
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
  report.versionBefore = await version();
  start = performance.now();
  if (recovery) {
    await Promise.all([
      a.waitForEvent("requestfailed", { predicate: (r) => r.url() === endpoint && r.method() === "POST" }),
      submit.click()
    ]);
    assert(receipt && !report.guardError, report.guardError);
    const key = "game-parlour-management-system/pending-operations/v1";
    await a.waitForFunction(
      ({ key, id }) => JSON.parse(localStorage.getItem(key) || "[]").some((x) => x.id === id && x.status === "failed"),
      { key, id: report.mutationId }
    );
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
    await inventoryPanel(a);
    await Promise.all([byUi(a).waitFor(), byUi(b).waitFor()]);
    report.replayConfirmedAndQueueEmpty = true;
  } else {
    const ack = a
      .waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST")
      .then(async (r) => {
        report.httpMs = Math.round(performance.now() - start);
        const val = await r.json();
        assert(r.ok() && val.event_id && val.mutation_id === report.mutationId, JSON.stringify(val));
        report.eventId = val.event_id;
        report.serverMs = val.server_duration_ms;
        if (gap) {
          assert(!gate.joined());
          assert.equal(await byUi(b).count(), 0);
          report.commitAcknowledgedAt = new Date().toISOString();
          gate.release();
        }
      });
    // A delayed WAL frame must never satisfy this assertion. Capture the
    // post-subscription revision scan itself, followed by the scoped item read.
    const revisionScan = gap ? b.waitForResponse(async (response) => {
      const u = new URL(response.url());
      if (!gate.joined() || !response.ok() || u.origin !== db || u.pathname !== "/rest/v1/inventory_items" ||
          u.searchParams.get("select") !== "id,catalog_row_version") return false;
      return (await response.json()).some((row) => row.id === report.itemId && row.catalog_row_version === 1);
    }).then(() => { report.revisionScanFoundItem = true; }) : undefined;
    let targetedRead;
    if (gap)
      targetedRead = b
        .waitForResponse((r) => {
          const url = new URL(r.url());
          return (
            r.ok() &&
            url.origin === db &&
            url.pathname === "/rest/v1/inventory_items" &&
            url.searchParams.get("id")?.startsWith("in.(") &&
            url.searchParams.get("id").includes(report.itemId)
          );
        })
        .then(async (r) => {
          assert((await r.json()).some((x) => x.id === report.itemId && x.name === name));
          report.recoveredViaScopedRead = true;
        });
    await Promise.all([
      ack,
      revisionScan,
      targetedRead,
      byUi(a)
        .waitFor()
        .then(() => (report.actorMs = Math.round(performance.now() - start))),
      byUi(b)
        .waitFor({ timeout: 60000 })
        .then(() => (report.observerMs = Math.round(performance.now() - start))),
      submit.click()
    ]);
    if (gap) assert(gate.joined() && report.revisionScanFoundItem && report.recoveredViaScopedRead);
  }
  assert.equal(sends, recovery ? 2 : 1);
  report.sends = sends;
  const created = await byName();
  assert.equal(created.length, 1);
  assert.equal(created[0].id, report.itemId);
  assert.equal(created[0].active, true);
  assert.equal(Number(created[0].stock_qty), 2);
  assert.equal(Number(created[0].price), 20);
  assert.deepEqual(await rows("audit_logs", { id: "eq." + report.auditId, select: "action,entity_id,user_id" }), [
    { action: "inventory_created", entity_id: report.itemId, user_id: first.subject }
  ]);
  assert.deepEqual(
    await rows("operational_events", {
      id: "eq." + report.eventId,
      "metadata->>mutation_id": "eq." + report.mutationId,
      select: "event_type,entity_id,created_by"
    }),
    [{ event_type: "inventory_item_created", entity_id: report.itemId, created_by: first.subject }]
  );
  assert.deepEqual(await rows("stock_movements", { item_id: "eq." + report.itemId, select: "id" }), []);
  report.versionAfter = await version();
  assert.equal(report.versionAfter, report.versionBefore);
  if (gap) {
    const flow = await prepareCustomerTab({
      a: b,
      b: a,
      db,
      read,
      rows: tabRows,
      fixture,
      report,
      record,
      item: { id: report.itemId, name },
      existingTab: tab
    });
    report.versionAfterTabAdd = await version();
    const additions = await rows("operational_events", {
      entity_id: "eq." + flow.id,
      event_type: "eq.add_customer_tab_item",
      select: "id,created_by"
    });
    assert.equal(additions.length, 1);
    assert.equal(additions[0].created_by, second.subject);
    report.tabAddEvent = additions[0].id;
    const reject = db + "/rest/v1/rpc/commit_customer_tab_rejection",
      reason = "F07 create gap cleanup " + run + " " + trial;
    for (const rpc of ["reject_customer_tab", "reject_customer_tab_v2"])
      await b.route(db + "/rest/v1/rpc/" + rpc, (r) => r.abort());
    await b.route(reject, (r) => {
      if (r.request().method() !== "POST") return r.continue();
      const cmd = r.request().postDataJSON().payload;
      return cmd.organization_id === org &&
        cmd.mutation_kind === "rejectCustomerTab" &&
        cmd.entity_type === "customer_tab" &&
        cmd.entity_id === flow.id &&
        cmd.payload.reason === reason
        ? r.continue()
        : r.abort();
    });
    b.once("dialog", (dlg) =>
      dlg.type() === "prompt" && /reason.*reject/i.test(dlg.message()) ? dlg.accept(reason) : dlg.dismiss()
    );
    const [res] = await Promise.all([
      b.waitForResponse((r) => r.url() === reject && r.request().method() === "POST"),
      flow.rejectButton.click()
    ]);
    assert(res.ok());
    await Promise.all([flow.waitClosed(b), flow.waitClosed(a)]);
    await flow.verifyEffects();
    assert.deepEqual(await tabRows(), [
      { id: flow.id, status: "closed", close_disposition: "rejected", close_reason: reason, closed_bill_id: null }
    ]);
    report.versionAfterTabReject = await version();
    report.tabRejectedWithoutBill = true;
  }
};

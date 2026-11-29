const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openStagingCustomerTab } = require("./staging-customer-tab-rejection.cjs");

module.exports = async function verifyTabRevision(ctx) {
  const { a, b, db, org, phase, dir, run, trial, first, second, read, version, flush, report, tabWire } = ctx;
  const legacy = phase === "tab-revision-baseline",
    peer = phase === "tab-revision-peer",
    lost = phase === "tab-revision-recovery",
    peerFirst = phase === "tab-revision-peer-before",
    repeat = phase === "tab-revision-repeat";
  const file = (name) => JSON.parse(fs.readFileSync(path.join(dir, name)));
  const combo = file("owned-combo-combo-fixture-seed.json"),
    sku = file("owned-item-sku-a.json");
  assert.equal(combo.run, run);
  assert.equal(sku.run, run);
  assert.equal(combo.name, "F07 Combo " + run + " combo-fixture seed");
  assert.equal(sku.name, "F07 Catalog " + run + " sku-a");
  const rows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  const stock = async () => {
    assert.deepEqual(await rows("inventory_items", { id: "eq." + sku.id, select: "name,active,stock_qty" }), [
      { name: sku.name, active: true, stock_qty: 2 }
    ]);
    assert.deepEqual(await rows("stock_movements", { item_id: "eq." + sku.id, select: "id" }), []);
  };
  const [definition] = await rows("combos", { id: "eq." + combo.id, select: "name,active,price,definition_revision" });
  assert(definition && definition.name === combo.name && definition.active && definition.price === 25);
  assert.deepEqual(
    await rows("combo_fixed_items", { combo_id: "eq." + combo.id, select: "id,sellable_option_id,quantity" }),
    [{ id: combo.fixedId, sellable_option_id: sku.id, quantity: 1 }]
  );
  await stock();
  if (phase === "tab-revision-cleanup") {
    return require("./verify-f07-combo-availability-staging.cjs")({ ...ctx, phase: "combo-availability-cleanup" });
  }
  const resume = process.env.F07_RESUME_EMPTY_TAB_FROM;
  assert(!resume || /^[a-z0-9-]{1,20}$/.test(resume));
  const suffix =
    legacy || phase === "tab-revision-reviewed-close" ? trial : phase.slice("tab-revision-".length) + "-" + trial;
  const fixture = "F07 Combo Tab " + run + " " + (resume || suffix),
    reason = "F07 tab revision " + run + " " + trial;
  const getTab = () =>
    rows("customer_tabs", {
      customer_name: "eq." + fixture,
      select: "id,status,closed_bill_id,close_disposition,close_reason,updated_at"
    });
  let tab;
  if (phase === "tab-revision-reviewed-close") {
    const prev = file("tab-revision-baseline-" + process.env.F07_BASELINE_TRIAL + ".json");
    assert(prev.run === run && prev.conflictPreservedTab && prev.tabId && prev.applyCommands.length === 1);
    const [state] = await getTab();
    assert.equal(state.id, prev.tabId);
    assert.equal(state.status, "open");
    assert.equal(state.closed_bill_id, null);
    const o = prev.applyCommands[0];
    const applications = () =>
      rows("customer_tab_combo_applications", { customer_tab_id: "eq." + state.id, select: "*" });
    const included = () => rows("customer_tab_items", { customer_tab_id: "eq." + state.id, select: "*" });
    const [apps, lines] = await Promise.all([applications(), included()]);
    assert.equal(apps.length, 1);
    assert.equal(lines.length, 1);
    assert(apps[0].id === o.applicationId && apps[0].price === 25 && apps[0].combo_id === combo.id);
    assert(
      lines[0].id === o.lineId &&
        lines[0].combo_application_id === apps[0].id &&
        lines[0].quantity === 1 &&
        lines[0].unit_price === 0 &&
        lines[0].inventory_item_id === sku.id
    );
    await a.getByRole("button", { name: "Consumables Tab", exact: true }).click();
    const chip = a
      .locator(".sale-tab-list-section button.tab-chip")
      .filter({ has: a.getByText(fixture, { exact: true }) });
    await chip.evaluate((el) => el.click());
    await chip.getByText(/₹25\.00/).waitFor();
    const ep = db + "/rest/v1/rpc/commit_customer_tab_rejection";
    for (const old of ["reject_customer_tab", "reject_customer_tab_v2"])
      await a.route(db + "/rest/v1/rpc/" + old, (r) => r.abort());
    await a.route(ep, (r) => {
      if (r.request().method() !== "POST") return r.continue();
      const c = r.request().postDataJSON().payload;
      Object.assign(report, {
        tabId: state.id,
        expected: c.payload.expected_revision,
        server: state.updated_at,
        mutationId: c.mutation_id
      });
      flush();
      return c.organization_id === org &&
        c.entity_type === "customer_tab" &&
        c.entity_id === state.id &&
        c.mutation_kind === "rejectCustomerTab" &&
        c.payload.reason === reason &&
        c.payload.expected_revision === state.updated_at
        ? r.continue()
        : r.abort();
    });
    a.once("dialog", (d) =>
      d.type() === "prompt" && /reason.*reject/i.test(d.message()) ? d.accept(reason) : d.dismiss()
    );
    const [res] = await Promise.all([
      a.waitForResponse((r) => r.url() === ep && r.request().method() === "POST"),
      a.getByRole("button", { name: "Reject Tab", exact: true }).click()
    ]);
    const ack = await res.json();
    assert(res.ok() && ack.mutation_id === report.mutationId && ack.event_id, JSON.stringify(ack));
    report.eventId = ack.event_id;
    await chip.waitFor({ state: "detached" });
    const [closed] = await getTab();
    assert(closed.status === "closed" && closed.close_disposition === "rejected" && closed.closed_bill_id === null);
    assert.deepEqual(await applications(), apps);
    assert.deepEqual(await included(), lines);
    await stock();
    report.historyRows = 1;
    report.closedWithoutBill = true;
    report.versionAfter = await version();
    return;
  }
  if (resume) {
    const previous = file(phase + "-" + resume + ".json");
    assert(
      previous.result === "failed" &&
        previous.run === run &&
        previous.tabId &&
        previous.actorId === second.subject &&
        !previous.applyCommands?.length
    );
    const [state] = await getTab();
    assert(state.id === previous.tabId && state.status === "open" && state.closed_bill_id === null);
    assert.deepEqual(
      await rows("operational_events", {
        entity_id: "eq." + state.id,
        event_type: "eq.open_customer_tab",
        select: "created_by"
      }),
      [{ created_by: second.subject }]
    );
    tab = {
      id: state.id,
      openPanel: async (p) => {
        await p.getByRole("button", { name: "Consumables Tab", exact: true }).click();
        await p.getByRole("heading", { name: "Consumables Catalog", exact: true }).waitFor();
      },
      chip: (p) =>
        p.locator(".sale-tab-list-section button.tab-chip").filter({ has: p.getByText(fixture, { exact: true }) })
    };
    report.tabId = tab.id;
    report.resumedEmptyTabFrom = resume;
  } else tab = await openStagingCustomerTab({ a: b, b: a, db, rows: getTab, fixture, report, record: () => flush() });
  const rpc = (name) => db + "/rest/v1/rpc/" + name,
    apply = rpc("apply_customer_tab_combo"),
    reject = rpc("commit_customer_tab_rejection");
  const apps = () =>
    rows("customer_tab_combo_applications", { customer_tab_id: "eq." + tab.id, select: "*", order: "applied_at,id" });
  const lines = () =>
    rows("customer_tab_items", { customer_tab_id: "eq." + tab.id, select: "*", order: "added_at,id" });
  const current = async () => {
    const [t] = await getTab();
    assert.equal(t.id, tab.id);
    return t;
  };
  const queueKey = "game-parlour-management-system/pending-operations/v1";
  Object.assign(report, {
    comboId: combo.id,
    skuId: sku.id,
    actorId: second.subject,
    observerId: first.subject,
    versionBefore: await version(),
    dialogs: [],
    rejectAttempts: [],
    applyCommands: []
  });
  // A fresh tab load gives both clients the same authoritative opening revision.
  await Promise.all(
    [a, b].map(async (p) => {
      await p.reload({ waitUntil: "domcontentloaded" });
      await tab.openPanel(p);
      await tab.chip(p).evaluate((el) => el.click());
      await p
        .locator(".sync-detail-card")
        .getByText(/^Synced/)
        .waitFor();
    })
  );
  const opened = await current();
  assert(opened.status === "open" && !opened.closed_bill_id);
  assert.deepEqual(await apps(), []);
  assert.deepEqual(await lines(), []);
  const seen = (p, cost) =>
    tab
      .chip(p)
      .getByText(new RegExp("₹" + cost + "\\.00"))
      .waitFor({ timeout: 60000 });
  const btn = (p) => p.getByRole("button", { name: "Reject Tab", exact: true });
  let allowPrompt = false,
    reviewed = new Set([opened.updated_at]),
    applyFinished = false,
    ticket;
  b.on("dialog", async (d) => {
    report.dialogs.push({ type: d.type(), message: d.message() });
    flush();
    if (d.type() === "prompt")
      return allowPrompt && /reason.*reject/i.test(d.message()) ? d.accept(reason) : d.dismiss();
    return d.accept();
  });
  for (const old of ["reject_customer_tab", "reject_customer_tab_v2"]) await b.route(rpc(old), (r) => r.abort());
  await b.route(reject, async (r) => {
    if (r.request().method() !== "POST") return r.continue();
    try {
      const c = r.request().postDataJSON().payload;
      assert(allowPrompt && applyFinished && ticket && !ticket.sent);
      assert.equal(c.organization_id, org);
      assert.equal(c.entity_type, "customer_tab");
      assert.equal(c.entity_id, tab.id);
      assert.equal(c.mutation_kind, "rejectCustomerTab");
      assert.equal(c.payload.reason, reason);
      const t = await current();
      assert.equal(t.status, "open");
      Object.assign(ticket, { proposedRevision: c.payload.expected_revision, server: t.updated_at });
      flush();
      assert(reviewed.has(c.payload.expected_revision), "client attempted an unreviewed tab revision");
      Object.assign(ticket, {
        sent: true,
        expected: c.payload.expected_revision,
        server: t.updated_at,
        mutationId: c.mutation_id
      });
      flush();
      return r.continue();
    } catch (e) {
      report.guardError = e.message;
      flush();
      return r.abort();
    }
  });
  const allCommands = [];
  async function applyOne(p, identity, firstApply) {
    const before = await current();
    const item = p.locator(".combo-sale-card").filter({ has: p.getByText(combo.name, { exact: true }) });
    const ob = { actorId: identity, serverBefore: before.updated_at, sends: 0 };
    report.applyCommands.push(ob);
    flush();
    let original, receipt, started;
    const guard = async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      try {
        const c = r.request().postDataJSON().payload,
          pl = c.payload,
          ap = pl.comboApplication,
          l = pl.items[0];
        assert.equal(c.organization_id, org);
        assert.equal(c.mutation_kind, "applyCustomerTabCombo");
        assert.equal(c.entity_type, "customer_tab");
        assert.equal(c.entity_id, tab.id);
        assert.equal(pl.customerTabId, tab.id);
        assert(
          ap.id.startsWith("combo-app-") &&
            ap.comboId === combo.id &&
            ap.comboName === combo.name &&
            ap.price === 25 &&
            ap.definitionRevision === definition.definition_revision
        );
        assert.deepEqual(ap.choices, []);
        assert.equal(ap.fixedItems.length, 1);
        const f = ap.fixedItems[0];
        assert(
          f.inventoryItemId === sku.id &&
            f.name === sku.name &&
            f.quantity === 1 &&
            f.unitPrice === 20 &&
            f.stockUnitsPerSale === 1
        );
        assert.equal(pl.items.length, 1);
        assert(
          l.id.startsWith("customer-tab-item-") &&
            l.comboApplicationId === ap.id &&
            l.comboId === combo.id &&
            l.inventoryItemId === sku.id &&
            l.name === sku.name &&
            l.quantity === 1 &&
            l.unitPrice === 0 &&
            l.stockUnitsPerSale === 1
        );
        assert.equal(pl.auditLog.entityId, tab.id);
        assert.equal(pl.auditLog.userId, identity);
        assert.equal(pl.auditLog.action, "customer_tab_combo_applied");
        if (original) {
          assert(lost && firstApply && ob.sends === 1);
          assert.deepEqual(c, original);
        } else original = c;
        Object.assign(ob, {
          mutationId: c.mutation_id,
          applicationId: ap.id,
          lineId: l.id,
          auditId: pl.auditLog.id,
          sends: ob.sends + 1
        });
        flush();
        const resp = await r.fetch({ maxRetries: 0 }),
          ack = await resp.json();
        assert(resp.ok() && ack.event_id && ack.mutation_id === ob.mutationId, JSON.stringify(ack));
        if (ob.sends === 1) {
          ob.eventId = ack.event_id;
          ob.serverAfter = (await current()).updated_at;
          assert.notEqual(ob.serverBefore, ob.serverAfter);
          ob.receiptBefore = ack.tab_revision_before ?? null;
          ob.receiptAfter = ack.tab_revision_after ?? null;
          if (!legacy) {
            assert.equal(ack.tab_revision_before, ob.serverBefore);
            assert.equal(ack.tab_revision_after, ob.serverAfter);
            assert.equal(ack.actor_id, identity);
            assert.equal(ack.combo_application_id, ap.id);
          }
          receipt = ack;
          flush();
          if (firstApply) {
            const count = report.rejectAttempts.length;
            const prompts = report.dialogs.filter((d) => d.type === "prompt").length;
            ob.beforeReplyRejectMs = Math.round(performance.now() - started);
            await btn(b).click();
            await b.waitForTimeout(100);
            assert.equal(report.rejectAttempts.length, count);
            assert.equal(report.dialogs.filter((d) => d.type === "prompt").length, prompts);
            assert(
              report.dialogs.some((d) => d.type === "alert" && /pending sync/i.test(d.message)),
              "expected pending Apply message"
            );
            if (lost) return r.abort("failed");
          }
        } else {
          const { server_time: originalTime, ...originalResult } = receipt;
          const { server_time: replayTime, ...replayResult } = ack;
          assert(replayTime && originalTime);
          assert.deepEqual(replayResult, { ...originalResult, idempotent: true });
          ob.replayedOriginalRevisionAndEvent = true;
        }
        return r.fulfill({ response: resp });
      } catch (e) {
        report.guardError = e.message;
        flush();
        return r.abort();
      }
    };
    await p.route(apply, guard);
    started = performance.now();
    const commit = p.waitForResponse((r) => r.url() === apply && r.request().method() === "POST");
    if (lost && firstApply) {
      await Promise.all([
        p.waitForEvent("requestfailed", { predicate: (r) => r.url() === apply }),
        item.getByRole("button", { name: "Apply", exact: true }).click()
      ]);
      assert(!report.guardError, report.guardError);
      await p.waitForFunction(
        ({ k, id }) => JSON.parse(localStorage.getItem(k) || "[]").some((v) => v.id === id && v.status === "failed"),
        { k: queueKey, id: ob.mutationId }
      );
      const pending = await p.evaluate(
        (k) => JSON.parse(localStorage.getItem(k) || "[]").map((v) => ({ id: v.id, status: v.status })),
        queueKey
      );
      assert.deepEqual(pending, [{ id: ob.mutationId, status: "failed" }]);
      ob.pendingBeforeRetry = pending;
      await btn(b).click();
      assert.equal(report.rejectAttempts.length, 0);
      await p.locator(".sync-detail-card").getByRole("button", { name: "Retry", exact: true }).click();
    } else await item.getByRole("button", { name: "Apply", exact: true }).click();
    const response = await commit;
    assert(response.ok());
    await p
      .locator(".sync-detail-card")
      .getByText(/^Synced/)
      .waitFor();
    await p.waitForFunction((k) => JSON.parse(localStorage.getItem(k) || "[]").length === 0, queueKey);
    ob.ackVisibleMs = Math.round(performance.now() - started);
    ob.pendingAfter = [];
    await p.unroute(apply, guard);
    allCommands.push(ob);
    flush();
    return ob;
  }
  function releaseWire() {
    tabWire.paused = false;
    for (const forward of tabWire.held.splice(0)) forward();
  }
  const rejectOnce = async (label) => {
    ticket = { label };
    report.rejectAttempts.push(ticket);
    allowPrompt = true;
    flush();
    const start = performance.now();
    const [res] = await Promise.all([
      b.waitForResponse((v) => v.url() === reject && v.request().method() === "POST"),
      btn(b).click()
    ]);
    const ack = await res.json();
    Object.assign(ticket, {
      httpMs: Math.round(performance.now() - start),
      status: res.status(),
      eventId: ack.event_id ?? null,
      error: res.ok() ? null : ack.message
    });
    flush();
    allowPrompt = false;
    return { res, ack };
  };
  tabWire.paused = true;
  report.openingRevision = opened.updated_at;
  flush();
  if (peerFirst) {
    await applyOne(a, first.subject, false);
    await seen(a, 25);
    assert.equal(
      await tab
        .chip(b)
        .getByText(/₹25\.00/)
        .count(),
      0
    );
  }
  const visibleStart = performance.now();
  const shown = Promise.all([
    seen(b, 25).then(() => (report.actorVisibleMs = Math.round(performance.now() - visibleStart))),
    seen(a, peerFirst ? 50 : 25).then(() => (report.observerVisibleMs = Math.round(performance.now() - visibleStart)))
  ]);
  let own = await applyOne(b, second.subject, true);
  applyFinished = true;
  if (!peerFirst) reviewed.add(own.serverAfter);
  await shown;
  if (repeat) {
    const next = await applyOne(b, second.subject, false);
    assert.equal(next.serverBefore, own.serverAfter);
    own = next;
    await Promise.all([seen(b, 50), seen(a, 50)]);
    reviewed.add(own.serverAfter);
  }
  if (peer) {
    const other = await applyOne(a, first.subject, false);
    assert.equal(other.serverBefore, own.serverAfter);
    await seen(a, 50);
    await seen(b, 25);
  }
  let res, ack;
  if (peerFirst) {
    // A peer revision inside the actor's own receipt invalidates the unreviewed tab.
    // Confirming the normal reason must leave the server tab open until the full contents are shown.
    await seen(b, 25);
    allowPrompt = true;
    ticket = { label: "without-refresh" };
    report.rejectAttempts.push(ticket);
    const start = performance.now(),
      priorAlerts = report.dialogs.length;
    await btn(b).click();
    await b.waitForTimeout(150);
    assert(!ticket.sent && !report.guardError);
    assert(report.dialogs.slice(priorAlerts).some((d) => d.type === "alert" && /refresh|review/i.test(d.message)));
    ticket.clientRefusedMs = Math.round(performance.now() - start);
    allowPrompt = false;
  } else ({ res, ack } = await rejectOnce("without-refresh"));
  const expectedConflict = legacy || peer || peerFirst;
  const history = await apps(),
    included = await lines();
  assert.equal(history.length, allCommands.length);
  assert.equal(included.length, allCommands.length);
  for (const o of allCommands) {
    assert(history.some((v) => v.id === o.applicationId && v.price === 25 && v.combo_id === combo.id));
    assert(
      included.some(
        (v) =>
          v.id === o.lineId &&
          v.quantity === 1 &&
          v.unit_price === 0 &&
          v.inventory_item_id === sku.id &&
          v.combo_application_id === o.applicationId
      )
    );
  }
  if (expectedConflict) {
    if (!peerFirst) assert(!res.ok() && JSON.stringify(ack).includes("customer_tab_changed"), JSON.stringify(ack));
    const c = await current();
    assert.equal(c.status, "open");
    assert.equal(c.closed_bill_id, null);
    if (!peerFirst) {
      assert.notEqual(ticket.expected, ticket.server);
      assert.equal(ticket.expected, legacy || peerFirst ? opened.updated_at : own.serverAfter);
      report.conflictPreservedTab = true;
      await b.waitForFunction(
        ({ k, id }) => JSON.parse(localStorage.getItem(k) || "[]").some((v) => v.id === id && v.status === "conflict"),
        { k: queueKey, id: ticket.mutationId }
      );
      const clear = b.locator(".sync-detail-card").getByRole("button", { name: "Clear", exact: true });
      await clear.click();
      await b.waitForFunction((k) => JSON.parse(localStorage.getItem(k) || "[]").length === 0, queueKey);
    } else report.conflictPreservedTab = true;
    releaseWire();
    // The user now deliberately reads the full, up-to-date tab before submitting a new command.
    await b.reload({ waitUntil: "domcontentloaded" });
    await tab.openPanel(b);
    await tab.chip(b).evaluate((el) => el.click());
    await b
      .locator(".sync-detail-card")
      .getByText(/^Synced|conflict/i)
      .waitFor();
    await seen(b, allCommands.length * 25);
    reviewed = new Set([(await current()).updated_at]);
    const cleared = b.locator(".sync-detail-card").getByRole("button", { name: "Clear", exact: true });
    if (await cleared.isVisible()) await cleared.click();
    const verified = await rejectOnce("after-review");
    assert(verified.res.ok() && verified.ack.event_id, JSON.stringify(verified.ack));
  } else {
    assert(res.ok() && ack.event_id, JSON.stringify(ack));
    assert.equal(ticket.expected, own.serverAfter);
    releaseWire();
  }
  report.heldRealtimeFrames = tabWire.count;
  assert(tabWire.count > 0);
  await Promise.all([a, b].map((p) => tab.chip(p).waitFor({ state: "detached", timeout: 60000 })));
  const closed = await current();
  assert(
    closed.status === "closed" &&
      closed.close_disposition === "rejected" &&
      closed.close_reason === reason &&
      closed.closed_bill_id === null
  );
  assert.deepEqual(await apps(), history);
  assert.deepEqual(await lines(), included);
  await stock();
  report.historyRows = history.length;
  report.includedRows = included.length;
  report.closedWithoutBill = true;
  report.versionAfter = await version();
  assert.equal(report.versionAfter, report.versionBefore);
  flush();
};

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const retryPinnedCommand = require("./retry-f07-staging-command.cjs");

module.exports = async function verifyCombo(ctx) {
  const { phase, trial, run, dir, org, db, a, b, first, second, report, read, version, flush, inventoryPanel } = ctx;
  const legacy = phase === "combo-baseline",
    recovery = phase === "combo-recovery",
    history = phase === "combo-history";
  const name = "F07 Combo " + run + " " + phase + " " + trial;
  report.name = name;
  report.actorId = first.subject;
  report.observerId = second.subject;
  const rows = (table, params) => read(table, { organization_id: "eq." + org, ...params });
  if (phase === "combo-cleanup") return require("./cleanup-f07-combo-staging.cjs")(ctx);
  const skus = [];
  for (const suffix of phase === "combo-fixture" ? ["sku-a"] : ["sku-a", "sku-b"]) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, "owned-item-" + suffix + ".json")));
    assert.equal(m.run, run);
    assert.equal(m.name, "F07 Catalog " + run + " " + suffix);
    const [s] = await rows("inventory_items", { id: "eq." + m.id, select: "name,stock_qty,price,active" });
    assert(s.active && s.stock_qty === 2 && s.price === 20 && s.name === m.name);
    skus.push(m);
  }
  const oldUrl = db + "/rest/v1/rpc/commit_admin_data_change";
  const newUrl = db + "/rest/v1/rpc/commit_combo_definition";
  const end = legacy ? oldUrl : newUrl;
  const comboList = (p) =>
    p.getByRole("tablist", { name: "Inventory section" }).getByRole("button", { name: "Combos", exact: true }).click();
  const row = (p) => p.locator(".combo-list-row").filter({ has: p.getByText(name, { exact: true }) });
  const byName = () => rows("combos", { name: "eq." + name, select: "*" });
  const manifest = path.join(dir, "owned-combo-" + phase + "-" + trial + ".json");
  assert.deepEqual(await byName(), []);
  assert(!fs.existsSync(manifest));
  await Promise.all([comboList(a), comboList(b)]);
  await a.route(legacy ? newUrl : oldUrl, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
  let comboId, fixedId, tab;
  report.actions = [];
  async function save(edit) {
    const action = edit ? "edit" : "create",
      auditAction = edit ? "combo_updated" : "combo_created",
      sku = skus[edit ? 1 : 0],
      price = edit ? 35 : 25,
      quantity = edit ? 2 : 1;
    const prior = (await byName())[0];
    if (edit) {
      assert.equal(prior.id, comboId);
      assert.equal(prior.price, 25);
      await row(a).getByRole("button", { name: "Edit", exact: true }).click();
    } else assert(!prior);
    const buttonName = edit ? "Update Combo" : "Create Combo";
    const submit = a.getByRole("button", { name: buttonName, exact: true });
    const form = submit.locator("xpath=ancestor::form");
    await form.getByLabel("Combo Name", { exact: true }).fill(name);
    await form.getByLabel("Combo Price", { exact: true }).fill(String(price));
    if (!edit) {
      await form.locator("select").first().selectOption("consumables");
      await form.getByRole("button", { name: "Add Fixed Item", exact: true }).click();
    }
    const fixed = form.locator(".combo-config-row");
    assert.equal(await fixed.count(), 1);
    await fixed.locator("select").selectOption(sku.id);
    await fixed.getByLabel("Qty", { exact: true }).fill(String(quantity));
    const observation = { action, price, quantity, inventoryItemId: sku.id, versionBefore: await version() };
    report.actions.push(observation);
    flush();
    let original,
      receipt,
      sends = 0,
      start;
    const verify = (cmd) => {
      assert.equal(cmd.organization_id, org);
      assert.equal(cmd.user_id, first.subject);
      assert(cmd.mutation_id);
      let definition, auditId, id;
      if (legacy) {
        assert.equal(cmd.entity_type, "admin_data");
        assert.equal(cmd.entity_id, edit ? "Updating combo..." : "Creating combo...");
        assert.equal(cmd.mutation_kind, "commitAdminDataChange");
        const p = cmd.payload;
        for (const [key, v] of Object.entries(p))
          if (!["combos", "auditLogs"].includes(key)) assert(Array.isArray(v) && !v.length, key);
        assert.equal(p.combos.length, 1);
        assert.equal(p.auditLogs.length, 1);
        definition = p.combos[0];
        id = definition.id;
        const log = p.auditLogs[0];
        assert.equal(log.entityId, id);
        assert.equal(log.entityType, "combo");
        assert.equal(log.action, auditAction);
        assert.equal(log.userId, first.subject);
        auditId = log.id;
      } else {
        assert.equal(cmd.entity_type, "combo");
        assert.equal(cmd.user_id, first.subject);
        assert.equal(cmd.mutation_kind, "saveComboDefinition");
        id = cmd.entity_id;
        const p = cmd.payload;
        definition = p.combo;
        auditId = p.audit_log_id;
        assert.equal(p.action, action);
        if (edit) assert.equal(p.expected_revision, prior.definition_revision);
      }
      assert(/^combo-[a-z0-9-]+$/i.test(id) && /^audit-[a-z0-9-]+$/i.test(auditId));
      if (!legacy)
        assert.deepEqual(cmd.payload, {
          action,
          audit_log_id: auditId,
          ...(edit ? { expected_revision: prior.definition_revision } : {}),
          combo: {
            name,
            type: "consumables",
            active: true,
            price,
            includedMinutes: 0,
            stationIds: [],
            fixedItems: definition.fixedItems,
            choiceGroups: []
          }
        });
      if (edit || original) assert.equal(id, comboId);
      assert.equal(definition.name, name);
      assert.equal(definition.type, "consumables");
      assert.equal(definition.price, price);
      assert.equal(definition.active, true);
      assert.equal(definition.includedMinutes, 0);
      assert.deepEqual(definition.stationIds, []);
      assert.deepEqual(definition.choiceGroups, []);
      assert.equal(definition.fixedItems.length, 1);
      const f = definition.fixedItems[0];
      assert.equal(f.sellableOptionId, sku.id);
      assert.equal(f.quantity, quantity);
      assert(/^combo-fixed-[a-z0-9-]+$/i.test(f.id));
      if (edit) assert.equal(f.id, fixedId);
      if (!edit && !original) {
        comboId = id;
        fixedId = f.id;
        fs.writeFileSync(manifest, JSON.stringify({ run, name, id, fixedId }), { flag: "wx" });
      }
      if (original) {
        assert(recovery && sends === 1 && receipt);
        assert.deepEqual(cmd, original);
      }
      original = cmd;
      Object.assign(observation, { mutationId: cmd.mutation_id, auditId });
      report.comboId = comboId;
      flush();
    };
    const guard = async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      try {
        verify(r.request().postDataJSON().payload);
        sends++;
        if (sends === 1) observation.requestMs = Math.round(performance.now() - start);
        if (recovery && sends === 1) {
          const result = await r.fetch({ maxRetries: 0 });
          receipt = await result.json();
          assert(
            result.ok() && receipt.event_id && !receipt.idempotent && receipt.mutation_id === observation.mutationId
          );
          Object.assign(observation, { eventId: receipt.event_id, serverMs: receipt.server_duration_ms });
          flush();
          return r.abort("failed");
        }
        return r.continue();
      } catch (e) {
        observation.guardError = e.message;
        flush();
        return r.abort();
      }
    };
    await a.route(end, guard);
    const visible = (p) =>
      history && edit && p === b
        ? tab.visibleDefinition(true)
        : row(p)
            .getByText("Consumables - ₹" + price.toFixed(2) + " - Sale tab", { exact: true })
            .waitFor({ timeout: 60000 });
    start = performance.now();
    if (recovery) {
      await Promise.all([
        a.waitForEvent("requestfailed", { predicate: (r) => r.url() === end && r.method() === "POST" }),
        submit.click()
      ]);
      assert(receipt && !observation.guardError, observation.guardError);
      await a.waitForFunction(
        (id) =>
          JSON.parse(localStorage.getItem("game-parlour-management-system/pending-operations/v1") || "[]").some(
            (x) => x.id === id && x.status === "failed"
          ),
        observation.mutationId
      );
      await retryPinnedCommand({ ...ctx, report: observation, endpoint: end, receipt });
      await inventoryPanel(a);
      await comboList(a);
      await Promise.all([visible(a), visible(b)]);
    } else {
      const reply = a
        .waitForResponse((r) => r.url() === end && r.request().method() === "POST")
        .then(async (r) => {
          observation.httpMs = Math.round(performance.now() - start);
          const result = await r.json();
          assert(r.ok() && result.mutation_id === observation.mutationId && result.event_id, JSON.stringify(result));
          Object.assign(observation, { eventId: result.event_id, serverMs: result.server_duration_ms });
        });
      await Promise.all([
        reply,
        visible(a).then(() => (observation.actorMs = Math.round(performance.now() - start))),
        visible(b).then(() => (observation.observerMs = Math.round(performance.now() - start))),
        submit.click()
      ]);
    }
    await a.unroute(end, guard);
    assert.equal(sends, recovery ? 2 : 1);
    observation.sends = sends;
    const result = await byName();
    assert.equal(result.length, 1);
    assert.equal(result[0].id, comboId);
    assert.equal(result[0].price, price);
    assert.equal(result[0].active, true);
    assert.deepEqual(
      await rows("combo_fixed_items", { combo_id: "eq." + comboId, select: "id,sellable_option_id,quantity" }),
      [{ id: fixedId, sellable_option_id: sku.id, quantity }]
    );
    assert.deepEqual(
      await rows("audit_logs", { id: "eq." + observation.auditId, select: "action,entity_id,user_id" }),
      [{ action: auditAction, entity_id: comboId, user_id: first.subject }]
    );
    if (!legacy) {
      assert.equal(result[0].definition_revision, edit ? 2 : 1);
      observation.definitionRevision = result[0].definition_revision;
      assert.deepEqual(
        await rows("operational_events", {
          id: "eq." + observation.eventId,
          "metadata->>mutation_id": "eq." + observation.mutationId,
          select: "event_type,entity_id,created_by"
        }),
        [{ event_type: "combo_definition_saved", entity_id: comboId, created_by: first.subject }]
      );
    }
    observation.versionAfter = await version();
    assert.equal(observation.versionAfter, observation.versionBefore + (legacy ? 1 : 0));
    observation.result = "passed";
    flush();
  }
  await save(false);
  if (phase === "combo-fixture") return;
  if (history) {
    tab = await require("./staging-combo-tab-history.cjs")({ ...ctx, rows, name, comboId, skus });
    await tab.apply(false);
    await inventoryPanel(a);
    await comboList(a);
  }
  if (recovery) {
    await a.unroute(ctx.host + "/**");
    await a.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await a.locator("script[type=module][src]").first().getAttribute("src"), ctx.entry);
    await inventoryPanel(a);
    await comboList(a);
  }
  await save(true);
  if (history) {
    await tab.apply(true);
    await tab.close();
  }
};

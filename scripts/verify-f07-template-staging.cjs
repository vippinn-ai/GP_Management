const assert = require("node:assert/strict");
const { expect } = require("@playwright/test");
const fs = require("node:fs");
const retryPinnedCommand = require("./retry-f07-staging-command.cjs");
const path = require("node:path");

const ready = (p) => p.getByText("Report range is loaded from backend report data.").waitFor({ timeout: 60000 });
async function totals(p) {
  return p.evaluate(() => {
    const cards = document.querySelectorAll(".report-kpi-card");
    if (!cards.length) return null;
    const money = (s) => Math.round(Number(s.replace(/[^\d.\-]/g, "")) * 100);
    const mix = document.querySelector(".expense-breakdown-card .small-text")?.innerText.match(/₹[\d,.]+/g);
    if (mix?.length !== 3) return null;
    return {
      ...Object.fromEntries(
        Array.from(cards, (x) => [x.querySelector("span").textContent, money(x.querySelector("strong").textContent)])
      ),
      expenseCash: money(mix[0]),
      expenseUpi: money(mix[1]),
      expenseUnknown: money(mix[2])
    };
  });
}
function expected(base, delta) {
  return {
    ...base,
    "Monthly Expenses (Pro-rated)": base["Monthly Expenses (Pro-rated)"] + delta * 100,
    "Net Profit (Normalized)": base["Net Profit (Normalized)"] - delta * 100
  };
}
module.exports = async function verifyTemplate(ctx) {
  const { a, b, first, second, org, db, phase, trial, run, read, version, report, flush, dir } = ctx;
  const baseMode = phase === "template-baseline",
    cleanup = phase === "template-cleanup";
  const recovery = phase === "template-recovery";
  const source = cleanup ? JSON.parse(fs.readFileSync(path.join(dir, process.env.F07_TEMPLATE_SOURCE), "utf8")) : null;
  if (source) assert(source.run === run && source.stageRef === ctx.STAGING_PROJECT_REF);
  const title = source?.name ?? "F07 Template " + run + " " + phase + " " + trial;
  Object.assign(report, { name: title, actions: [], actor: second.subject, observer: first.subject });
  let id = source?.templateId,
    revision;
  if (cleanup) assert(id && title.startsWith("F07 Template " + run + " "));
  const lookup = () =>
    read("expense_templates", {
      organization_id: "eq." + org,
      title: "eq." + title,
      select: "id,title,amount,category,start_month,active,created_by_user_id,updated_at"
    });
  const rows = await lookup();
  if (cleanup)
    assert.deepEqual(
      rows.map((r) => r.id),
      [id]
    );
  else assert.deepEqual(rows, []);
  const row = (p) => p.locator(".expense-template-row").filter({ has: p.getByText(title, { exact: true }) });
  async function open(p) {
    await p.getByRole("button", { name: "Analytics", exact: true }).click();
    await ready(p);
  }
  await Promise.all([open(a), open(b)]);
  if (process.env.F07_TEMPLATE_VERIFY_ABSENT_SOURCE) {
    const previous = JSON.parse(fs.readFileSync(path.join(dir, process.env.F07_TEMPLATE_VERIFY_ABSENT_SOURCE), "utf8"));
    assert.equal(previous.run, run);
    assert.equal(previous.stageRef, ctx.STAGING_PROJECT_REF);
    assert(previous.name.startsWith("F07 Template " + run + " "));
    assert(previous.templateId.startsWith("expense-template-"));
    for (const page of [a, b]) {
      await expect(
        page.locator(".expense-template-row").filter({ has: page.getByText(previous.name, { exact: true }) })
      ).toHaveCount(0);
    }
    assert.deepEqual(
      await read("expense_templates", { organization_id: "eq." + org, id: "eq." + previous.templateId, select: "id" }),
      []
    );
    report.freshSessionsConfirmedAbsent = previous.templateId;
    flush();
  }
  const year = await b.evaluate(() => String(new Date().getFullYear()));
  const month = await b.evaluate(() => String(new Date().getMonth() + 1).padStart(2, "0"));
  assert.notEqual(month, "01");
  const start = year + "-" + month,
    jan = year + "-01";
  const daysInMonth = new Date(Number(year), Number(month), 0).getDate();
  const monthly = recovery ? 31 * daysInMonth : 310;
  report.startMonth = start;
  report.januaryMonth = jan;
  async function range(p, actor) {
    const filter = p.locator(".report-filter-inline");
    await filter.locator("select").selectOption(actor ? (recovery ? "today" : "this_month") : "custom");
    if (!actor) {
      await filter.getByLabel("From", { exact: true }).fill(jan + "-01");
      await filter.getByLabel("To", { exact: true }).fill(jan + "-15");
    }
    await ready(p);
    if (!actor) await expect(p.locator(".report-range-chip")).toContainText(jan + "-01 to " + jan + "-15");
    await expect.poll(() => totals(p), { timeout: 60000 }).not.toBeNull();
    return totals(p);
  }
  // Keep the primary timing ranges fixed. Inspect these additional report ranges
  // before the fixture and after the timed Edit, on the observing terminal.
  const extraRanges =
    phase === "template-candidate"
      ? [
          { from: Number(year) - 1 + "-12-31", to: jan + "-15", delta: 300 },
          { from: year + "-12-01", to: year + "-12-31", delta: 777 }
        ]
      : [];
  const selectExtra = async ({ from, to }) => {
    const filter = a.locator(".report-filter-inline");
    await filter.locator("select").selectOption("custom");
    await filter.getByLabel("From", { exact: true }).fill(from);
    await filter.getByLabel("To", { exact: true }).fill(to);
    await expect(a.locator(".report-range-chip")).toContainText(from + " to " + to);
    await ready(a);
    await expect.poll(() => totals(a)).not.toBeNull();
  };
  for (const period of extraRanges) {
    await selectExtra(period);
    period.baseline = await totals(a);
  }
  const [actorBase, peerBase] = await Promise.all([range(b, true), range(a, false)]);
  Object.assign(report, { actorBase, peerBase });
  flush();
  const form = b.locator("form").filter({ has: b.getByRole("button", { name: /^(Create|Update) Monthly Template$/ }) });
  const queueKey = "game-parlour-management-system/pending-operations/v1";
  const queue = () => b.evaluate((k) => JSON.parse(localStorage.getItem(k) || "[]"), queueKey);
  const overrides = () =>
    read("expense_template_overrides", { organization_id: "eq." + org, template_id: "eq." + id, select: "*" });
  let originalOverrides = source?.originalOverrides ?? [];
  async function seedOverride() {
    const item = row(a),
      cell = item.locator(".month-cell").nth(11);
    assert.deepEqual(await overrides(), []);
    await item.getByRole("button", { name: "View Months" }).click();
    await cell.getByRole("button", { name: "Edit", exact: true }).click();
    const modal = a.locator(".modal-box").filter({ has: a.getByRole("heading", { name: "Edit Month Amount" }) });
    await modal.getByLabel("Amount").fill("777");
    let guardError;
    const versionBefore = await version();
    await a.route(admin, async (route) => {
      try {
        const c = route.request().postDataJSON().payload,
          p = c.payload;
        assert.equal(c.organization_id, org);
        assert.equal(c.user_id, first.subject);
        assert.equal(c.mutation_kind, "commitAdminDataChange");
        assert.deepEqual(
          Object.entries(p).filter(
            ([k, v]) => !["expenseTemplateOverrides", "auditLogs"].includes(k) && (!Array.isArray(v) || v.length)
          ),
          []
        );
        assert.equal(p.expenseTemplateOverrides.length, 1);
        const [o] = p.expenseTemplateOverrides;
        assert(o.id.startsWith("expense-override-"));
        assert.equal(o.templateId, id);
        assert.equal(o.monthKey, year + "-12");
        assert.equal(o.amount, 777);
        assert.equal(o.createdByUserId, first.subject);
        assert.equal(p.auditLogs.length, 1);
        assert.equal(p.auditLogs[0].entityId, id);
        assert.equal(p.auditLogs[0].userId, first.subject);
        report.overrideFixture = { id: o.id, versionBefore };
        flush();
        return route.continue();
      } catch (e) {
        guardError = e.message;
        return route.abort();
      }
    });
    await modal.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(
        async () => {
          assert(!guardError, guardError);
          return (await overrides()).length;
        },
        { timeout: 60000 }
      )
      .toEqual(1);
    await a.unroute(admin);
    originalOverrides = await overrides();
    assert.equal(originalOverrides[0].id, report.overrideFixture.id);
    report.originalOverrides = originalOverrides;
    report.overrideFixture.versionAfter = await version();
    assert.equal(report.overrideFixture.versionAfter, versionBefore + 1);
    flush();
  }
  const admin = db + "/rest/v1/rpc/commit_admin_data_change",
    api = db + "/rest/v1/rpc/commit_recurring_expense_template";
  let stage = null;
  for (const endpoint of [admin, api]) {
    await b.route(endpoint, async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      try {
        assert(stage);
        const { action, s } = stage,
          legacy = baseMode || action === "cleanup";
        assert.equal(endpoint, legacy ? admin : api);
        const c = r.request().postDataJSON().payload,
          p = c.payload;
        assert.equal(c.organization_id, org);
        assert.equal(c.user_id, second.subject);
        assert(s.sends < (recovery && !legacy ? 2 : 1));
        const amount = action === "edit" ? 2 * monthly : monthly,
          ym = action === "create" ? start : jan;
        if (legacy) {
          assert.equal(c.base_app_state_version, s.versionBefore);
          assert.equal(c.mutation_kind, "commitAdminDataChange");
          assert.deepEqual(
            Object.entries(p).filter(
              ([k, v]) =>
                ![
                  "expenseTemplates",
                  "expenseTemplateIdsToDelete",
                  "expenseTemplateOverrideIdsToDelete",
                  "auditLogs"
                ].includes(k) &&
                (!Array.isArray(v) || v.length)
            ),
            []
          );
          assert.deepEqual(
            p.expenseTemplateOverrideIdsToDelete,
            action === "cleanup" ? originalOverrides.map((x) => x.id) : []
          );
          if (action === "cleanup") {
            assert.deepEqual(p.expenseTemplateIdsToDelete, [id]);
            assert.equal(p.expenseTemplates.length, 0);
          } else {
            assert.equal(p.expenseTemplates.length, 1);
            assert.deepEqual(p.expenseTemplateIdsToDelete, []);
            const e = p.expenseTemplates[0];
            assert.equal(e.title, title);
            assert.equal(e.amount, amount);
            assert.equal(e.startMonth, ym);
            assert(e.active && e.frequency === "monthly" && e.category === "Rent");
            if (action === "create") {
              assert(e.id.startsWith("expense-template-"));
              id = e.id;
            }
            assert.equal(e.id, id);
          }
          if (action === "backfill") {
            assert.equal(p.auditLogs.length, 0);
          } else {
            assert.equal(p.auditLogs.length, 1);
            assert.equal(p.auditLogs[0].entityId, id);
            assert.equal(p.auditLogs[0].userId, second.subject);
            s.auditId = p.auditLogs[0].id;
          }
        } else {
          assert.equal(c.entity_type, "expense_template");
          assert.equal(
            c.mutation_kind,
            { create: "createExpenseTemplate", edit: "editExpenseTemplate", backfill: "backfillExpenseTemplate" }[
              action
            ]
          );
          if (action === "create") {
            assert(c.entity_id.startsWith("expense-template-"));
            id = c.entity_id;
          }
          assert.equal(c.entity_id, id);
          assert(p.audit_log_id.startsWith("audit-"));
          s.auditId = p.audit_log_id;
          if (action !== "create") assert.equal(p.expected_revision, stage.priorRevision);
          if (action !== "backfill") {
            assert.equal(p.template.title, title);
            assert.equal(p.template.startMonth, ym);
            assert.equal(p.template.amount, amount);
            assert.equal(p.template.frequency, "monthly");
          } else assert.equal(p.january_month, jan);
        }
        if (stage.command) assert.deepEqual(stage.command, c);
        else stage.command = c;
        Object.assign(s, { id, mutationId: c.mutation_id, sends: s.sends + 1 });
        report.templateId = id;
        flush();
        const res = await r.fetch({ maxRetries: 0 });
        const ack = await res.json();
        assert(res.ok(), JSON.stringify(ack));
        assert(ack.event_id && ack.mutation_id === c.mutation_id);
        if (s.sends === 1)
          Object.assign(s, {
            eventId: ack.event_id,
            serverMs: ack.server_duration_ms,
            httpMs: Math.round(performance.now() - stage.started)
          });
        if (!legacy) {
          assert.equal(ack.template.id, id);
          assert.equal(ack.actor_id, second.subject);
          assert.equal(ack.template.startMonth, ym);
          assert.equal(ack.template.amount, amount);
          assert.equal(ack.audit_log.id, s.auditId);
          assert.deepEqual(ack.changed_rows.expense_templates, [id]);
          assert.deepEqual(ack.changed_rows.audit_logs, [s.auditId]);
          assert.deepEqual(ack.changed_rows.operational_events, [ack.event_id]);
          assert(ack.template.remoteRevision);
          if (stage.receipt) {
            assert.deepEqual(ack, { ...stage.receipt, idempotent: true });
            s.originalReceiptReplayed = true;
          } else {
            assert.equal(ack.idempotent, false);
            stage.receipt = ack;
          }
          if (recovery && s.sends === 1) {
            s.lostAfterCommit = true;
            flush();
            return r.abort("failed");
          }
        }
        flush();
        return r.fulfill({ response: res });
      } catch (e) {
        if (stage) stage.s.guardError = e.message;
        flush();
        return r.abort();
      }
    });
  }
  const actions = cleanup
    ? ["cleanup"]
    : phase === "template-keep"
      ? ["create", "cleanup"]
      : ["create", "backfill", "edit", "cleanup"];
  for (const action of actions) {
    if (action === "backfill" && phase === "template-candidate") await seedOverride();
    let trigger;
    if (action === "create") {
      await form.getByLabel("Title").fill(title);
      await form.getByLabel("Monthly Amount").fill(String(monthly));
      await form.locator('input[type="month"]').fill(start);
      trigger = form.getByRole("button", { name: "Create Monthly Template" });
    } else if (action === "backfill") {
      trigger = b.getByRole("button", { name: "From January " + year, exact: true });
    } else if (action === "edit") {
      await row(b).getByRole("button", { name: "Edit", exact: true }).click();
      await form.getByLabel("Monthly Amount").fill(String(2 * monthly));
      trigger = form.getByRole("button", { name: "Update Monthly Template" });
    } else trigger = row(b).getByRole("button", { name: "Delete", exact: true });
    if (phase === "template-gap" && action === "cleanup") {
      report.gap.documentOrigin = await a.evaluate(() => performance.timeOrigin);
      assert(await a.evaluate(() => document.visibilityState === "visible" && navigator.onLine));
    }
    const s = { action, sends: 0, versionBefore: await version(), clickAt: Date.now() };
    report.actions.push(s);
    stage = { s, action, priorRevision: revision, started: performance.now() };
    flush();
    const watch = async (p, who) => {
      if (action === "cleanup") await row(p).waitFor({ state: "detached", timeout: 65000 });
      else {
        await expect(row(p)).toContainText("₹" + ((action === "edit" ? 2 : 1) * monthly).toLocaleString("en-IN"), {
          timeout: 65000
        });
        if (action === "backfill") await expect(row(p)).toContainText(new RegExp("from Jan"), { timeout: 65000 });
      }
      s[who + "RowMs"] = Math.round(performance.now() - stage.started);
      if (!cleanup) {
        const amount = (action === "edit" ? 2 : 1) * monthly;
        const periodAmount =
          who === "actor" ? (recovery ? amount / daysInMonth : amount) : action === "create" ? 0 : (amount * 15) / 31;
        const delta = action === "cleanup" ? 0 : periodAmount;
        await expect
          .poll(() => totals(p), { timeout: 60000, intervals: [100, 200, 300] })
          .toEqual(expected(who === "actor" ? actorBase : peerBase, delta));
        s[who + "TotalsMs"] = Math.round(performance.now() - stage.started);
        s[who + "Totals"] = expected(who === "actor" ? actorBase : peerBase, delta);
      }
    };
    await trigger.click();
    async function recover() {
      if (!recovery || action === "cleanup") return;
      const retry = b.locator(".sync-detail-card").getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor({ timeout: 45000 });
      assert(s.lostAfterCommit && s.sends === 1 && !s.guardError, s.guardError);
      const q = await queue();
      assert.equal(q.length, 1);
      assert.equal(q[0].id, s.mutationId);
      assert.equal(q[0].status, "failed");
      s.pendingBeforeRetry = [{ id: q[0].id, status: q[0].status }];
      flush();
      if (process.env.F07_ROLLBACK_DIST) {
        await retryPinnedCommand({ ...ctx, a: b, report: s, endpoint: api, receipt: stage.receipt });
        await b.unroute(ctx.host + "/**");
        await b.reload({ waitUntil: "domcontentloaded" });
      } else {
        await b.reload({ waitUntil: "domcontentloaded" });
        await retry.click();
      }
      assert.equal(await b.locator("script[type=module][src]").first().getAttribute("src"), ctx.entry);
      await open(b);
      await expect(b.locator(".report-filter-inline select")).toHaveValue("today");
      await expect.poll(queue, { timeout: 45000 }).toEqual([]);
      assert(s.originalReceiptReplayed);
      s.pendingAfterRetry = [];
      flush();
    }
    await Promise.all([recover().then(() => watch(b, "actor")), watch(a, "observer")]);
    assert(!s.guardError, s.guardError);
    await expect.poll(() => s.eventId, { timeout: 60000 }).toBeTruthy();
    const actual = await lookup();
    if (action === "cleanup") assert.deepEqual(actual, []);
    else {
      assert.equal(actual.length, 1);
      assert.equal(actual[0].id, id);
      assert.equal(Number(actual[0].amount), action === "edit" ? 2 * monthly : monthly);
      assert.equal(actual[0].start_month, action === "create" ? start : jan);
      revision = actual[0].updated_at;
    }
    s.versionAfter = await version();
    assert.equal(s.versionAfter, s.versionBefore + (baseMode || action === "cleanup" ? 1 : 0));
    if (!baseMode) assert.deepEqual(await overrides(), action === "cleanup" ? [] : originalOverrides);
    if (phase === "template-gap" && action === "cleanup") {
      assert(s.observerTotalsMs <= 45000, "Observer must recover within 45 seconds");
      const convergedAt = s.clickAt + s.observerTotalsMs;
      assert.deepEqual(
        report.gap.otherOperationalEvents.filter((e) => e.at <= convergedAt),
        []
      );
      assert.equal(await a.evaluate(() => performance.timeOrigin), report.gap.documentOrigin);
      assert(await a.evaluate(() => document.visibilityState === "visible" && navigator.onLine));
      await expect.poll(() => report.gap.suppressed.length, { timeout: 45000 }).toBeGreaterThan(0);
      assert(report.gap.suppressed.every((e) => e.id === s.eventId));
      report.gap.convergedWithoutReloadAt = convergedAt;
      const diagnostic = report.browserDiagnostics.observer;
      const waitFrom = Date.now();
      const quietReads = () =>
        diagnostic.reads.filter(
          (e) => e.at >= waitFrom && e.select === "id,updated_at" && Number.isInteger(e.bodyBytes) && e.status === 200
        );
      await expect.poll(() => new Set(quietReads().map((e) => e.table)).size, { timeout: 36000 }).toBe(2);
      report.gap.quietReads = quietReads();
      assert(report.gap.quietReads.every((e) => e.contentRange));
    }
    if (action === "edit" && extraRanges.length) {
      for (const period of extraRanges) {
        await selectExtra(period);
        await expect.poll(() => totals(a), { timeout: 60000 }).toEqual(expected(period.baseline, period.delta));
        period.checked = true;
      }
      report.extraRanges = extraRanges;
      await range(a, false);
    }
    if (phase === "template-keep" && action === "create") {
      const persisted = await lookup(),
        versionBefore = await version();
      const events = () =>
        read("operational_events", { organization_id: "eq." + org, entity_id: "eq." + id, select: "id,event_type" });
      assert.deepEqual(await events(), [{ id: s.eventId, event_type: "create_expense_template" }]);
      const choice = b.locator(".modal-box").getByRole("button", { name: /^From (?!January)/ });
      await choice.click();
      await choice.waitFor({ state: "detached" });
      await b.reload({ waitUntil: "domcontentloaded" });
      await open(b);
      await range(b, true);
      assert.equal(await b.getByRole("button", { name: "From January " + year, exact: true }).count(), 0);
      assert.deepEqual(await lookup(), persisted);
      assert.equal(await version(), versionBefore);
      assert.deepEqual(await events(), [{ id: s.eventId, event_type: "create_expense_template" }]);
      assert.deepEqual(await totals(a), peerBase);
      report.keptStartAfterReload = start;
      flush();
    }
    stage = null;
    flush();
  }
};

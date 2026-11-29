const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { expect } = require("@playwright/test");
const retryPinnedCommand = require("./retry-f07-staging-command.cjs");

async function totals(page) {
  return page.evaluate(() => {
    if (!document.querySelector(".report-kpi-card")) return null;
    const values = {};
    const money = (value) => Math.round(Number(value.replace(/[^0-9.-]/g, "")) * 100);
    for (const card of document.querySelectorAll(".report-kpi-card"))
      values[card.querySelector("span").innerText] = money(card.querySelector("strong").innerText);
    const split = document.querySelector(".expense-breakdown-card .small-text")?.innerText.match(/₹[\d,.]+/g);
    if (split?.length !== 3) return null;
    [values.cash, values.upi, values.unknown] = split.map(money);
    return values;
  });
}

module.exports = async function verifyExpense(ctx) {
  const { a, b, first, second, report, flush, db, org, phase, run, trial, read, version } = ctx;
  const baseline = phase === "expense-baseline",
    recovery = phase === "expense-recovery",
    race = phase === "expense-race";
  const queueKey = "game-parlour-management-system/pending-operations/v1";
  const title = "F07 Expense " + run + " " + phase + " " + trial;
  report.name = title;
  const mode = process.env.F07_EXPENSE_MODE || "split";
  assert(["split", "cash", "upi"].includes(mode));
  const cash = mode === "upi" ? 0 : mode === "cash" ? 23 : 11;
  const upi = 23 - cash;
  Object.assign(report, { mode, cash, upi, actor: second.subject, observer: first.subject, actions: [] });
  const lookup = () =>
    read("expenses", {
      organization_id: "eq." + org,
      title: "eq." + title,
      select: "id,title,category,amount,payment_mode,cash_amount,upi_amount,spent_at,created_by_user_id,updated_at"
    });
  assert.deepEqual(await lookup(), []);
  const row = (p) => p.locator(".line-item-row").filter({ has: p.getByText(title, { exact: true }) });
  const waitForReport = async (page) => {
    const ready = page.getByText("Report range is loaded from backend report data.");
    const error = page.getByText(/Report data is temporarily unavailable/i);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await ready.waitFor({ timeout: 20000 });
        return;
      } catch (err) {
        const available = await error.isVisible();
        const message = available ? await error.innerText() : await page.locator(".read-only-banner").allTextContents();
        (report.reportReadErrors ??= []).push({ operator: page === b ? "actor" : "observer", message });
        flush();
        if (attempt || !available) throw err;
        await page
          .locator(".read-only-banner")
          .getByRole("button", { name: /^(Retry|Refresh)$/ })
          .first()
          .click();
      }
    }
  };
  await Promise.all(
    [a, b].map(async (p) => {
      p.on("response", (response) => {
        const pathname = new URL(response.url()).pathname;
        if (response.status() >= 400 && (pathname.startsWith("/rest/v1/") || pathname.startsWith("/functions/v1/"))) {
          (report.httpErrors ??= []).push({
            operator: p === b ? "actor" : "observer",
            path: pathname,
            status: response.status()
          });
          flush();
        }
      });
      await p.getByRole("button", { name: "Analytics", exact: true }).click();
      await waitForReport(p);
      await p.getByRole("button", { name: "Add One-Time Expense" }).waitFor();
      await expect(p.locator(".report-filter-inline select").first()).toHaveValue("today");
    })
  );
  await expect.poll(() => totals(a)).not.toBeNull();
  const base = await totals(a);
  await expect.poll(() => totals(b)).toEqual(base);
  assert(Object.hasOwn(base, "One-Time Expenses") && Object.hasOwn(base, "Net Earnings"));
  const plus = {
    ...base,
    cash: base.cash + cash * 100,
    upi: base.upi + upi * 100,
    "One-Time Expenses": base["One-Time Expenses"] + 2300,
    "Net Earnings": base["Net Earnings"] - 2300
  };
  report.totalsBeforePaise = base;
  const form = b.locator("form").filter({ has: b.getByRole("button", { name: "Add One-Time Expense" }) });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Paid By").selectOption(mode);
  if (mode === "split") {
    await form.getByLabel("Cash Amount").fill(String(cash));
    await form.getByLabel("UPI Amount").fill(String(upi));
  } else await form.getByLabel("Amount", { exact: true }).fill("23");
  const day = await form.getByLabel("Date", { exact: true }).inputValue();
  report.day = day;
  const endpoint = db + "/rest/v1/rpc/" + (baseline ? "commit_admin_data_change" : "commit_one_off_expense");
  for (const p of [a, b]) {
    await p.route(db + "/rest/v1/rpc/" + (baseline ? "commit_one_off_expense" : "commit_admin_data_change"), (r) =>
      r.abort()
    );
  }
  let id, revision;
  const observerReceipts = [];
  const waitQueue = (count) =>
    b.waitForFunction(({ k, count }) => JSON.parse(localStorage.getItem(k) || "[]").length === count, {
      k: queueKey,
      count
    });
  const third = phase === "expense-candidate" && mode === "split" ? await ctx.loginReceptionist() : null;
  b.on("dialog", async (dialog) => {
    report.dialogs ??= [];
    report.dialogs.push(dialog.message());
    await dialog.dismiss();
  });

  for (const action of ["add", "delete"]) {
    const add = action === "add";
    const s = { action, versionBefore: await version(), sends: 0 };
    report.actions.push(s);
    const expected = add ? plus : base;
    let started, originalCommand, originalReceipt;
    const guard = async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      try {
        const c = r.request().postDataJSON().payload,
          p = c.payload;
        assert.equal(c.organization_id, org);
        if (baseline) {
          assert.equal(c.user_id, second.subject);
          assert.equal(c.base_app_state_version, s.versionBefore);
          assert.equal(c.entity_id, add ? "Saving expense..." : "Deleting expense...");
          assert.deepEqual(
            Object.entries(p).filter(
              ([k, v]) =>
                !["auditLogs", "expenses", "expenseIdsToDelete"].includes(k) && (!Array.isArray(v) || v.length)
            ),
            []
          );
          assert.equal(p.auditLogs.length, 1);
          const e = p.expenses[0];
          if (add) {
            assert.equal(p.expenses.length, 1);
            assert.deepEqual(p.expenseIdsToDelete, []);
            assert.equal(e.title, title);
            assert.equal(e.amount, 23);
            assert.equal(e.cashAmount, cash);
            assert.equal(e.upiAmount, upi);
            assert.equal(e.paymentMode, mode);
            assert.equal(e.createdByUserId, second.subject);
            assert.equal(e.category, "Utilities");
            assert(e.spentAt.startsWith(day));
            assert(e.id.startsWith("expense-"));
            id = e.id;
          } else {
            assert.deepEqual(p.expenses, []);
            assert.deepEqual(p.expenseIdsToDelete, [id]);
          }
          assert.equal(p.auditLogs[0].entityId, id);
          assert.equal(p.auditLogs[0].userId, second.subject);
          assert.equal(p.auditLogs[0].action, add ? "expense_created" : "expense_deleted");
          s.auditId = p.auditLogs[0].id;
        } else {
          assert.equal(c.entity_type, "expense");
          assert.equal(c.user_id, second.subject);
          assert.equal(c.mutation_kind, add ? "createExpense" : "deleteExpense");
          assert(c.mutation_id.startsWith("op-"));
          assert.deepEqual(Object.keys(p).sort(), ["audit_log_id", add ? "expense" : "expected_revision"].sort());
          assert(p.audit_log_id.startsWith("audit-"));
          if (add) {
            assert(c.entity_id.startsWith("expense-"));
            id = c.entity_id;
            const e = p.expense;
            assert.deepEqual(
              { ...e, spentAt: undefined },
              {
                title,
                category: "Utilities",
                amount: 23,
                paymentMode: mode,
                cashAmount: cash,
                upiAmount: upi,
                spentAt: undefined
              }
            );
            assert(e.spentAt.startsWith(day));
          } else {
            assert.equal(c.entity_id, id);
            assert(revision);
            assert.equal(p.expected_revision, revision);
          }
          s.auditId = p.audit_log_id;
          if (originalCommand) assert.deepEqual(c, originalCommand);
          else originalCommand = c;
        }
        Object.assign(s, { id, mutationId: c.mutation_id, sends: s.sends + 1 });
        assert(s.sends <= (recovery ? 2 : 1));
        flush();
        const server = await r.fetch({ maxRetries: 0 }),
          ack = await server.json();
        assert(server.ok(), JSON.stringify(ack));
        assert.equal(ack.mutation_id, c.mutation_id);
        assert(ack.event_id);
        if (!baseline) {
          assert.equal(ack.actor_id, second.subject);
          assert.equal(ack.entity_id, id);
          assert.equal(ack.mutation_kind, c.mutation_kind);
          assert.equal(ack.audit_log.id, s.auditId);
          assert.deepEqual(ack.changed_rows.expenses, [id]);
          assert.deepEqual(ack.changed_rows.audit_logs, [s.auditId]);
          assert.deepEqual(ack.changed_rows.operational_events, [ack.event_id]);
          if (add) {
            assert.equal(ack.expense.title, title);
            assert(ack.expense.remoteRevision);
          } else assert.equal(ack.expense, null);
          if (originalReceipt) {
            assert.deepEqual(ack, { ...originalReceipt, idempotent: true });
            s.originalReceiptReplayed = true;
          } else {
            assert.equal(ack.idempotent, false);
            originalReceipt = ack;
          }
        }
        if (s.sends === 1)
          Object.assign(s, {
            eventId: ack.event_id,
            serverMs: ack.server_duration_ms,
            httpMs: Math.round(performance.now() - started)
          });
        if (recovery && s.sends === 1) {
          s.lostAfterCommit = true;
          flush();
          return r.abort("failed");
        }
        flush();
        return r.fulfill({ response: server });
      } catch (err) {
        s.guardError = err.message;
        flush();
        return r.abort();
      }
    };
    await b.route(endpoint, guard);
    const submit = add
      ? form.getByRole("button", { name: "Add One-Time Expense" })
      : row(b).getByRole("button", { name: "Delete", exact: true });
    started = performance.now();
    const observe = async (p, key) => {
      if (add) await row(p).waitFor({ state: "visible", timeout: 60000 });
      else
        await p.waitForFunction(
          (title) => {
            const panel = Array.from(document.querySelectorAll(".section-block")).find(
              (section) => section.querySelector("h2")?.textContent === "One-Time Expense"
            );
            return (
              panel &&
              !Array.from(panel.querySelectorAll(".line-item-row strong")).some((label) => label.textContent === title)
            );
          },
          title,
          { timeout: 60000 }
        );
      s[key + "RowMs"] = Math.round(performance.now() - started);
      await expect.poll(() => totals(p), { timeout: 60000, intervals: [100, 200, 300] }).toEqual(expected);
      s[key + "TotalsMs"] = Math.round(performance.now() - started);
      flush();
    };
    const submitAndRecover = async () => {
      await submit.click();
      if (!recovery) return;
      const pending = b.locator(".sync-detail-card").getByRole("button", { name: "Retry", exact: true });
      await pending.waitFor();
      assert(s.lostAfterCommit && s.sends === 1 && !s.guardError);
      await waitQueue(1);
      const commands = await b.evaluate((k) => JSON.parse(localStorage.getItem(k)), queueKey);
      assert.equal(commands[0].id, s.mutationId);
      assert.equal(commands[0].status, "failed");
      s.pendingBeforeRetry = [{ id: s.mutationId, status: "failed" }];
      flush();
      if (process.env.F07_ROLLBACK_DIST) {
        await retryPinnedCommand({ ...ctx, a: b, report: s, endpoint, receipt: originalReceipt });
        await b.unroute(ctx.host + "/**");
        await b.reload({ waitUntil: "domcontentloaded" });
        assert.equal(await b.locator("script[type=module][src]").first().getAttribute("src"), ctx.entry);
      } else {
        await b.reload({ waitUntil: "domcontentloaded" });
        assert.equal(await b.locator("script[type=module][src]").first().getAttribute("src"), ctx.entry);
        await pending.click();
      }
      await waitQueue(0);
      await b.getByRole("button", { name: "Analytics", exact: true }).click();
      await waitForReport(b);
      s.pendingAfterRetry = [];
    };
    if (race && !add) {
      const gate = Promise.withResolvers(),
        release = Promise.withResolvers(),
        finished = Promise.withResolvers();
      await a.route(endpoint, async (r) => {
        if (r.request().method() !== "POST") return r.continue();
        try {
          const c = r.request().postDataJSON().payload;
          assert.equal(c.user_id, first.subject);
          assert.equal(c.organization_id, org);
          assert.equal(c.mutation_kind, "deleteExpense");
          assert.equal(c.entity_type, "expense");
          assert.equal(c.entity_id, id);
          assert(c.mutation_id.startsWith("op-") && c.payload.audit_log_id.startsWith("audit-"));
          assert.equal(c.payload.expected_revision, revision);
          report.competitor = {
            mutationId: c.mutation_id,
            auditId: c.payload.audit_log_id,
            expectedRevision: revision
          };
          gate.resolve();
          await release.promise;
          const resp = await r.fetch({ maxRetries: 0 }),
            body = await resp.json();
          assert(!resp.ok() && JSON.stringify(body).includes("expense_changed"), JSON.stringify(body));
          Object.assign(report.competitor, { status: resp.status(), serverCode: "expense_changed" });
          await r.fulfill({ response: resp });
          finished.resolve();
        } catch (err) {
          gate.reject(err);
          finished.reject(err);
          await r.abort();
        }
      });
      await row(a).getByRole("button", { name: "Delete", exact: true }).click();
      await gate.promise;
      await submitAndRecover();
      await observe(b, "actor");
      release.resolve();
      await finished.promise;
      await observe(a, "observer");
      const card = a.locator(".sync-detail-card");
      await card.getByRole("button", { name: "Clear", exact: true }).click();
      await a.waitForFunction((k) => JSON.parse(localStorage.getItem(k) || "[]").length === 0, queueKey);
      assert.deepEqual(
        await read("audit_logs", { organization_id: "eq." + org, id: "eq." + report.competitor.auditId, select: "id" }),
        []
      );
      assert.deepEqual(
        await read("operational_events", {
          organization_id: "eq." + org,
          "metadata->>mutation_id": "eq." + report.competitor.mutationId,
          select: "id"
        }),
        []
      );
      report.competitor.cleared = true;
      flush();
    } else if (recovery) {
      await Promise.all([submitAndRecover(), observe(a, "observer")]);
      await observe(b, "actor");
    } else await Promise.all([submitAndRecover(), observe(b, "actor"), observe(a, "observer")]);
    assert(!s.guardError, s.guardError);
    assert.equal(s.sends, recovery ? 2 : 1);
    const rows = await lookup();
    if (add) {
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, id);
      assert.equal(rows[0].amount, 23);
      assert.equal(rows[0].cash_amount, cash);
      assert.equal(rows[0].upi_amount, upi);
      revision = rows[0].updated_at;
      if (!baseline) assert.equal(revision, originalReceipt.expense.remoteRevision);
      if (third) {
        for (const kind of ["createExpense", "deleteExpense"]) {
          const cmd = {
            ...originalCommand,
            user_id: third.subject,
            mutation_kind: kind,
            mutation_id: "op-" + randomUUID(),
            entity_id: kind === "deleteExpense" ? id : "expense-" + randomUUID()
          };
          const audit = "audit-" + randomUUID();
          cmd.payload =
            kind === "deleteExpense"
              ? { audit_log_id: audit, expected_revision: revision }
              : { audit_log_id: audit, expense: { ...originalCommand.payload.expense, title: title + " DENIED" } };
          const response = await third.page.request.post(endpoint, { headers: third.headers, data: { payload: cmd } });
          const body = await response.json();
          assert(!response.ok() && JSON.stringify(body).includes("organization_access_denied"), JSON.stringify(body));
          const filter = { organization_id: "eq." + org };
          assert.deepEqual(await read("audit_logs", { ...filter, id: "eq." + audit, select: "id" }), []);
          assert.deepEqual(
            await read("operational_events", {
              ...filter,
              "metadata->>mutation_id": "eq." + cmd.mutation_id,
              select: "id"
            }),
            []
          );
          observerReceipts.push({ kind, status: response.status(), mutationId: cmd.mutation_id, auditId: audit });
        }
        report.receptionistDenied = observerReceipts;
        assert.equal((await lookup()).length, 1);
      }
    } else assert.deepEqual(rows, []);
    assert.deepEqual(
      await read("audit_logs", { organization_id: "eq." + org, id: "eq." + s.auditId, select: "id,entity_id,action" }),
      [{ id: s.auditId, entity_id: id, action: add ? "expense_created" : "expense_deleted" }]
    );
    if (!baseline) {
      assert.deepEqual(
        await read("operational_events", {
          organization_id: "eq." + org,
          "metadata->>mutation_id": "eq." + s.mutationId,
          select: "id"
        }),
        [{ id: s.eventId }]
      );
      await waitQueue(0);
    }
    s.versionAfter = await version();
    assert.equal(s.versionAfter, s.versionBefore + (baseline ? 1 : 0));
    s.totalsAfterPaise = await totals(a);
    await b.unroute(endpoint, guard);
    flush();
  }
};

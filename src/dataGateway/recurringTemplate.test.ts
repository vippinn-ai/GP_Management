import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { savePendingOperationalMutations, canRetryFromSyncPanel, canViewPendingMutation, type OperationalMutation, type TemplatePayload } from "../operationalSync";
import type { ExpenseTemplateOverride } from "../types";
import { reconcileLegacyRecurringPatch, canBackfillReviewedStart, dismissBackfillOffer, offeredJanuary, readBackfillOffers, rememberBackfillOffer } from "../recurringTemplate";
import { loadRecurringExpenseData } from "./normalizedReads";
import { invokeOperationalMutationRpc } from "./rpcClient";

const revision = "2026-11-29T12:00:00.123456+00:00";
const fields = { title: "Rent", category: "Premises", amount: 110.1, startMonth: "2026-11", frequency: "monthly" as const, active: true };
const create: OperationalMutation = { id: "command", kind: "createExpenseTemplate", userId: "admin", organizationId: "venue",
  entityType: "expense_template", entityId: "template", baseVersion: 101, createdAt: revision, label: "Creating template",
  status: "failed", optimistic: false, retryPolicy: "manual", templateOfferMonth: "2026-11",
  payload: { template: fields, audit_log_id: "audit" } };
const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
function rpc(mutation: OperationalMutation, changes = {}) {
  const command = mutation.payload as TemplatePayload;
  return createClient("https://example.invalid", "anon", { global: { fetch: async (input, init) => {
    expect(new URL(String(input)).pathname).toBe("/rest/v1/rpc/commit_recurring_expense_template");
    const envelope = { organization_id: "venue", user_id: "admin", mutation_id: mutation.id, mutation_kind: mutation.kind,
      entity_type: "expense_template", entity_id: "template", payload: command };
    expect(JSON.parse(String(init?.body))).toEqual({ payload: envelope });
    const action = mutation.kind === "createExpenseTemplate" ? "created" : mutation.kind === "editExpenseTemplate" ? "updated" : "backfilled";
    return reply({ ...envelope, actor_id: "admin", event_id: "event",
      changed_rows: { expense_templates: ["template"], audit_logs: ["audit"], operational_events: ["event"] },
      template: { ...fields, startMonth: "january_month" in command ? command.january_month : fields.startMonth,
        id: "template", createdByUserId: "admin", remoteOrganizationId: "venue", remoteRevision: revision },
      audit_log: { id: "audit", entityId: "template", entityType: "expense_template", userId: "admin", action: "expense_template_" + action },
      ...changes });
  } } });
}

describe("recurring expense commands", () => {
  it("retries all three original envelopes in their actor and venue", async () => {
    const edit = { ...create, kind: "editExpenseTemplate", payload: { ...create.payload, expected_revision: revision } } as OperationalMutation;
    const backfill: OperationalMutation = { ...create, kind: "backfillExpenseTemplate",
      payload: { audit_log_id: "audit", expected_revision: revision, january_month: "2026-01" } };
    for (const command of [create, edit, backfill]) {
      expect(canViewPendingMutation(command, { organizationId: "venue", userId: "peer" })).toBe(false);
      expect(canViewPendingMutation(command, { organizationId: "elsewhere", userId: "admin" })).toBe(false);
      expect(canRetryFromSyncPanel(command)).toBe(true);
      const receipt = await invokeOperationalMutationRpc(command, { client: rpc(command), organizationId: "venue" });
      expect(receipt.confirmedTemplate?.remoteRevision).toBe(revision);
    }
  });
  it("rejects contradictory receipt identity, content, audit and changes", async () => {
    for (const override of [{ actor_id: "other" }, { template: { ...fields, amount: 0 } },
      { audit_log: { action: "expense_created" } }, { changed_rows: { expense_templates: ["different"] } }]) {
      await expect(invokeOperationalMutationRpc(create, { organizationId: "venue", client: rpc(create, override) })).rejects.toThrow("verified");
    }
  });
  it("loads every template and override despite a server cap below the requested page size", async () => {
    const client = createClient("https://example.invalid", "anon", { global: { fetch: async input => {
      const url = new URL(String(input));
      expect(url.searchParams.get("organization_id")).toBe("eq.venue");
      const index = Number(url.searchParams.get("id")?.slice(3) ?? 0);
      if (index === 3) return reply([]);
      const id = String(index + 1);
      if (url.pathname.endsWith("/expense_templates")) return reply([{ id, title: "T" + id, updated_at: revision,
        organization_id: "venue", amount: 300, start_month: "2026-01", active: true }]);
      expect(url.pathname).toBe("/rest/v1/expense_template_overrides");
      return reply([{ id, template_id: id, month_key: "2026-03", amount: 0 }]);
    } } });
    const data = await loadRecurringExpenseData("venue", client);
    expect(data.expenseTemplates.map(row => row.id)).toEqual(["1", "2", "3"]);
    expect(data.expenseTemplates[2].remoteRevision).toBe(revision);
    expect(data.expenseTemplateOverrides.map(row => row.templateId)).toEqual(["1", "2", "3"]);
  });
});

describe("January choice", () => {
  beforeEach(() => localStorage.clear());
  it("extends only a valid later start and pins the submission year's January", () => {
    expect(offeredJanuary("2026-12", "2027-02")).toBe("2026-01");
    for (const start of ["2026-01", "2025-12", ""]) expect(offeredJanuary("2026-12", start)).toBeNull();
    expect(offeredJanuary("2027-01", "2027-02")).toBeNull();
  });
  it("retains a peer backfill that arrives before the generic override acknowledgment", () => {
    const original = { ...fields, id: "t", createdByUserId: "admin", remoteRevision: revision };
    const base = { expenseTemplates: [original], expenseTemplateOverrides: [] };
    const latest = { ...original, startMonth: "2026-01", remoteRevision: "2026-11-29T12:01:00Z" };
    const current = { ...base, expenseTemplates: [latest] };
    const override: ExpenseTemplateOverride = { id: "o", templateId: "t", monthKey: "2026-11", amount: null, createdByUserId: "admin", updatedAt: revision };
    const patch = { expenseTemplates: [], expenseTemplateIdsToDelete: [], expenseTemplateOverrides: [override], expenseTemplateOverrideIdsToDelete: [] };
    expect(reconcileLegacyRecurringPatch(base, current, patch)).toEqual({ expenseTemplates: [latest], expenseTemplateOverrides: [override] });
    expect(reconcileLegacyRecurringPatch(base, { ...base, expenseTemplates: [] }, { ...patch, expenseTemplates: [original], expenseTemplateOverrides: [] }).expenseTemplates).toEqual([]);
  });
  it("keeps the reviewed month across rollover and rejects a legacy start changed by a peer", () => {
    expect(canBackfillReviewedStart("2026-11", "2026-11", "2026-01")).toBe(true);
    expect(canBackfillReviewedStart("2025-12", "2026-11", "2026-01")).toBe(false);
    expect(canBackfillReviewedStart("2025-12", "2025-12", "2026-01")).toBe(false);
  });
  it("requires durable storage before admitting a recurring command", () => {
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    try {
      expect(() => savePendingOperationalMutations([create], true)).toThrow("Browser storage is unavailable");
    } finally {
      storage.mockRestore();
    }
  });
  it("recovers only for the owner and preserves Keep when a duplicate Create receipt arrives", () => {
    const offer = { templateId: "id", userId: "admin", organizationId: "venue", revision, january: "2026-01" };
    rememberBackfillOffer(localStorage, offer);
    expect(readBackfillOffers(localStorage, "admin", "venue")).toEqual([offer]);
    expect(readBackfillOffers(localStorage, "peer", "venue")).toEqual([]);
    expect(readBackfillOffers(localStorage, "admin", "other")).toEqual([]);
    dismissBackfillOffer(localStorage, offer);
    rememberBackfillOffer(localStorage, offer);
    expect(readBackfillOffers(localStorage, "admin", "venue")).toEqual([]);
  });
});

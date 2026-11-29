import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import type { AppData, CustomerTab } from "../types";
import { canRetryFromSyncPanel, hasPendingOperationalMutationForEntity, rebasePendingMutations,
  type ApplyCustomerTabComboPayload, type OperationalMutation } from "../operationalSync";
import { applyConfirmedTabCombo, hasObservedTabCombo, readTabComboReceipt, tabRevisionToken } from "./tabComboReceipt";
import { invokeOperationalMutationRpc } from "./rpcClient";

const before = "2026-11-29T06:30:00.123456+00:00";
const after = "2026-11-29T06:30:00.123457+00:00";
const peer = "2026-11-29T06:30:00.123458+00:00";
const applied: ApplyCustomerTabComboPayload = { customerTabId: "tab", comboApplication: { id: "app", comboId: "combo",
  comboName: "Tea", price: 12, includedMinutes: 0, appliedAt: before, fixedItems: [], choices: [] },
  items: [{ id: "line", inventoryItemId: "tea", quantity: 1, unitPrice: 0, name: "Tea", addedAt: before,
    comboId: "combo", comboApplicationId: "app" }], auditLog: { id: "audit", userId: "operator",
    entityId: "tab", entityType: "customer_tab", action: "customer_tab_combo_applied", message: "Tea", createdAt: before } };
const mutation: OperationalMutation = { id: "mutation", kind: "applyCustomerTabCombo", confirmTabCombo: true,
  tabComboBaseRevision: before, entityId: "tab", entityType: "customer_tab", userId: "operator", organizationId: "venue",
  retryPolicy: "manual", label: "Apply", status: "syncing", createdAt: before, baseVersion: 7, payload: applied };
const viewer = { userId: "operator", organizationId: "venue" };
const legacy = { mutation_id: "mutation", organization_id: "venue", entity_id: "tab", entity_type: "customer_tab", event_id: "event" };
const receipt = { ...legacy, tab_revision_before: before, tab_revision_after: after, actor_id: "operator", combo_application_id: "app" };
const changed = { operational_events: ["event"], customer_tabs: ["tab"], customer_tab_combo_applications: ["app"],
  customer_tab_items: ["line"], audit_logs: ["audit"] };
function source(revision: string): AppData {
  const tab: CustomerTab = { id: "tab", customerName: "Test", createdAt: before, status: "open", remoteRevision: revision, items: [] };
  return { customerTabs: [tab], auditLogs: [] } as unknown as AppData;
}

describe("Apply Combo acknowledgement before Reject", () => {
  it("normalizes time zones without collapsing adjacent microseconds", () => {
    expect(tabRevisionToken("2026-11-29T12:00:00.123456+05:30")).toBe(tabRevisionToken(before));
    expect(tabRevisionToken(before)).not.toBe(tabRevisionToken(after));
  });
  it("applies the verified items and original application once and leaves other queued or peer data intact", async () => {
    const client = createClient("https://test.example", "test-key", { auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        expect(new URL(String(input)).pathname).toMatch(/rpc\/apply_customer_tab_combo$/);
        expect(JSON.parse(String(init?.body)).payload).toMatchObject({ mutation_id: "mutation", user_id: "operator", payload: applied });
        return Response.json({ ...receipt, changed_rows: changed });
      } } });
    const result = await invokeOperationalMutationRpc(mutation, { client, organizationId: "venue" });
    const evidence = result.tabComboCommit!;
    const optimistic = rebasePendingMutations(source(before), [mutation], viewer);
    expect(hasPendingOperationalMutationForEntity(optimistic.pendingMutations, "customer_tab", "tab", viewer)).toBe(true);
    const synced = applyConfirmedTabCombo(optimistic.appData, evidence);
    expect(synced.customerTabs[0]).toMatchObject({ remoteRevision: after, items: [applied.items[0]], comboApplications: [applied.comboApplication] });
    expect(synced.auditLogs).toEqual([applied.auditLog]);
    expect(applyConfirmedTabCombo(synced, evidence)).toBe(synced);
    const advanced = source(peer);
    expect(applyConfirmedTabCombo(advanced, evidence)).toBe(advanced);
    const closed = source(before);
    closed.customerTabs[0].status = "closed";
    expect(applyConfirmedTabCombo(closed, evidence)).toBe(closed);
  });
  it("keeps pending Apply recoverable for its owner when another operator or venue has the same tab ID", () => {
    for (const other of [{ ...viewer, userId: "other" }, { ...viewer, organizationId: "other" }, {}, undefined]) {
      const rebased = rebasePendingMutations(source(before), [mutation], other);
      expect(rebased.appData).toEqual(source(before));
      expect(rebased.pendingMutations).toEqual([mutation]);
      expect(hasPendingOperationalMutationForEntity(rebased.pendingMutations, "customer_tab", "tab", other)).toBe(false);
      const owned = rebasePendingMutations(source(before), rebased.pendingMutations, viewer);
      expect(owned.appData.customerTabs[0].items).toEqual(applied.items);
      expect(owned.pendingMutations[0]).toMatchObject({ id: mutation.id, status: "pending" });
    }
  });
  it("requires the application, every line, and an equal or newer parent before retiring receipt protection", () => {
    const proof = readTabComboReceipt(mutation, "venue", receipt, changed)!;
    const tab = applyConfirmedTabCombo(source(before), proof).customerTabs[0];
    expect(hasObservedTabCombo(tab, proof)).toBe(true);
    expect(hasObservedTabCombo({ ...tab, remoteRevision: peer }, proof)).toBe(true);
    expect(hasObservedTabCombo({ ...tab, remoteRevision: "2026-11-29T06:30:00.123455Z" }, proof)).toBe(false);
    expect(hasObservedTabCombo({ ...tab, remoteRevision: undefined }, proof)).toBe(false);
    expect(hasObservedTabCombo({ ...tab, comboApplications: [] }, proof)).toBe(false);
    expect(hasObservedTabCombo({ ...tab, remoteRevision: peer, items: [] }, proof)).toBe(false);
  });
  it("acknowledges a verified historical event without inventing a revision or accepting unseen changes", () => {
    expect(readTabComboReceipt(mutation, "venue", legacy, changed)).toBeUndefined();
    const mismatched = readTabComboReceipt({ ...mutation, tabComboBaseRevision: peer }, "venue", receipt, changed)!;
    expect(mismatched.requiresCoherentRead).toBe(true);
    expect(applyConfirmedTabCombo(source(before), mismatched).customerTabs[0].remoteRevision).toBeUndefined();
    expect(canRetryFromSyncPanel({ ...mutation, status: "failed" })).toBe(true);
  });
  it("holds incomplete, contradictory, application-only, or misbound receipts for same-ID recovery", () => {
    for (const partial of [{ ...legacy, actor_id: "operator" }, { ...legacy, tab_revision_before: before }, { ...receipt, actor_id: "peer" },
      { ...receipt, tab_revision_after: before }, { ...receipt, combo_application_id: "different" }, { ...legacy, event_id: null }]) {
      expect(() => readTabComboReceipt(mutation, "venue", partial, changed)).toThrow("could not be verified");
    }
    expect(() => readTabComboReceipt(mutation, "venue", receipt, { ...changed, customer_tab_items: [] })).toThrow("could not be verified");
  });
});

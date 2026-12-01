import { describe, expect, it } from "vitest";
import { canRetryFromSyncPanel, canViewPendingMutation, rebasePendingMutations, type OperationalMutation, type RepeatSessionComboPayload } from "../operationalSync";
import type { AppData } from "../types";
import { hasObservedSessionCombo, overlaySessionCombo, readSessionComboReceipt } from "./sessionComboReceipt";

const before = "2026-12-01T06:00:00.000001Z";
const after = "2026-12-01T06:00:00.000002Z";
const purchase: RepeatSessionComboPayload = {
  sessionId: "s", expectedRevision: before,
  comboApplication: { id: "a", comboId: "snack", comboName: "Snack", applicationKind: "consumables", price: 35, includedMinutes: 0, appliedAt: before, fixedItems: [], choices: [] },
  items: [{ id: "line", inventoryItemId: "tea", name: "Tea", quantity: 1, unitPrice: 0, comboApplicationId: "a", addedAt: before }],
  stockMovements: [{ id: "movement", itemId: "tea", quantity: -1, type: "session_reservation", createdAt: before, userId: "user", reason: "Reserved tea" }],
  auditLog: { id: "audit", action: "session_consumables_combo_applied", entityType: "session", entityId: "s", userId: "user", createdAt: before, message: "Snack" }
};
const mutation: OperationalMutation = { id: "m", kind: "applySessionConsumablesCombo", organizationId: "org", userId: "user", entityType: "session", entityId: "s", createdAt: before, label: "Apply", status: "failed", retryPolicy: "manual", optimistic: false, baseVersion: 0, payload: purchase };
const row = { mutation_kind: "applySessionConsumablesCombo", mutation_id: "m", organization_id: "org", actor_id: "user", entity_type: "session", entity_id: "s", event_id: "e", session_revision_before: before, session_revision_after: after, combo_application_id: "a" };
const changed = { operational_events: ["e"], sessions: ["s"], session_combo_applications: ["a"], session_items: ["line"], stock_movements: ["movement"], audit_logs: ["audit"] };
function base(revision = before): AppData {
  return { sessions: [{ id: "s", status: "paused", items: [], remoteRevision: revision }], stockMovements: [], auditLogs: [] } as unknown as AppData;
}

describe("session combo confirmation", () => {
  it("requires the intended actor, target, revision and all reserved lines and movements", () => {
    for (const edited of [{ actor_id: "other" }, { entity_id: "other" }, { session_revision_after: before }, { session_revision_before: after }, { combo_application_id: "other" }]) {
      expect(() => readSessionComboReceipt(mutation, "org", { ...row, ...edited }, changed)).toThrow("verify");
    }
    for (const collection of Object.keys(changed)) {
      expect(() => readSessionComboReceipt(mutation, "org", row, { ...changed, [collection]: [] })).toThrow("verify");
    }
  });
  it("applies once to a paused session and compares full revision precision before publishing it", () => {
    const receipt = readSessionComboReceipt(mutation, "org", row, changed);
    const data = overlaySessionCombo(base(), receipt);
    expect(data.sessions[0]).toMatchObject({ remoteRevision: after, status: "paused", comboApplications: [purchase.comboApplication], items: purchase.items });
    expect(hasObservedSessionCombo(data, receipt)).toBe(true);
    expect(overlaySessionCombo(data, receipt)).toEqual(data);
    expect(overlaySessionCombo(base("2026-12-01T06:00:00Z"), receipt).sessions[0].remoteRevision).toBeUndefined();
    data.sessions[0].status = "closed";
    expect(overlaySessionCombo(data, receipt)).toBe(data);
  });
  it("holds a newer parent with incomplete components until coherent recovery", () => {
    const receipt = readSessionComboReceipt(mutation, "org", row, changed);
    const later = base("2026-12-01T06:00:00.000003Z");
    expect(hasObservedSessionCombo(later, receipt)).toBe(false);
    expect(overlaySessionCombo(later, receipt).sessions[0].remoteRevision).toBeUndefined();
  });
  it("keeps failed commands scoped to the original operator and venue without allocating fresh purchase IDs", () => {
    const viewer = { userId: "user", organizationId: "org" };
    expect(canRetryFromSyncPanel(mutation)).toBe(true);
    expect(canViewPendingMutation(mutation, viewer)).toBe(true);
    expect(canViewPendingMutation(mutation, { ...viewer, organizationId: "other" })).toBe(false);
    expect(canViewPendingMutation(mutation, { ...viewer, userId: "other" })).toBe(false);
    const restored = rebasePendingMutations(base(), [mutation], viewer);
    expect(restored.pendingMutations).toEqual([mutation]);
    expect(restored.appData).toEqual(base());
  });
});

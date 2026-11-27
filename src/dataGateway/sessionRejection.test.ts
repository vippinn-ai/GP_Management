import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadAppData } from "../storage";
import { canRetryFromSyncPanel, rebasePendingMutations, type OperationalMutation } from "../operationalSync";
import { invokeOperationalMutationRpc } from "./rpcClient";
import { loadNormalizedAuditLogsByIds, loadNormalizedLiveDataByIds } from "./normalizedReads";

vi.mock("./normalizedReads", () => ({
  loadNormalizedAuditLogsByIds: vi.fn(),
  loadNormalizedLiveDataByIds: vi.fn()
}));

const revision = "2026-11-27T09:00:00.123456+00:00";
const audit = { id: "audit-1", action: "session_rejected", entityType: "session", entityId: "s1", userId: "operator" };
const session = { id: "s1", status: "closed", closeDisposition: "rejected", closeReason: "Duplicate game" };
const mutation = {
  id: "cmd-1", kind: "rejectSession", entityType: "session", entityId: "s1", userId: "operator",
  status: "failed", optimistic: false, retryPolicy: "manual", rejectionRevision: revision,
  payload: { session, auditLog: audit }
} as OperationalMutation;
const receipt = { organization_id: "org", mutation_id: "cmd-1", entity_id: "s1", event_id: "e1" };
const rpc = vi.fn();
const commit = () => invokeOperationalMutationRpc(mutation, { organizationId: "org", client: { rpc } as unknown as SupabaseClient });

describe("server-owned session rejection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    rpc.mockResolvedValue({ data: receipt, error: null });
    vi.mocked(loadNormalizedLiveDataByIds).mockResolvedValue({ sessions: [session], sessionPauseLogs: [] } as never);
    vi.mocked(loadNormalizedAuditLogsByIds).mockResolvedValue([audit] as never);
  });

  it("sends the original revision and reason and reconciles the server rows", async () => {
    const result = await commit();
    expect(rpc).toHaveBeenCalledWith("commit_session_rejection", { payload: {
      organization_id: "org", mutation_id: "cmd-1", mutation_kind: "rejectSession", entity_type: "session",
      entity_id: "s1", payload: { reason: "Duplicate game", expected_revision: revision, audit_log_id: "audit-1" }
    } });
    expect(result.canonicalChange).toEqual({ sessions: [session], sessionPauseLogs: [], auditLogs: [audit] });
    expect(result.appStateVersion).toBeUndefined();
  });

  it("refuses to acknowledge a different actor's audit", async () => {
    vi.mocked(loadNormalizedAuditLogsByIds).mockResolvedValue([{ ...audit, userId: "other" }] as never);
    await expect(commit()).rejects.toThrow(/could not be verified/);
  });

  it("preserves the same command for manual recovery if the read after commit fails", async () => {
    vi.mocked(loadNormalizedLiveDataByIds).mockRejectedValueOnce(new Error("offline"));
    await expect(commit()).rejects.toThrow("offline");
    const data = loadAppData({ useStoredCache: false });
    const rebased = rebasePendingMutations(data, [mutation]);
    expect(rebased.conflicts).toEqual([]);
    expect(rebased.pendingMutations).toEqual([mutation]);
    expect(canRetryFromSyncPanel(rebased.pendingMutations[0])).toBe(true);
    await commit();
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  });
});

describe("server-owned tab rejection", () => {
  const tab = { id: "tab-1", status: "closed", closeDisposition: "rejected", closeReason: "Duplicate tab" };
  const tabAudit = { ...audit, entityId: tab.id, entityType: "customer_tab", action: "customer_tab_rejected" };
  const pending = {
    ...mutation, kind: "rejectCustomerTab", entityType: "customer_tab", entityId: tab.id,
    payload: { tab, auditLog: tabAudit }
  } as OperationalMutation;
  const invoke = (change = pending) => invokeOperationalMutationRpc(change, {
    organizationId: "org", client: { rpc } as unknown as SupabaseClient
  });
  beforeEach(() => {
    vi.resetAllMocks();
    rpc.mockResolvedValue({ data: { ...receipt, entity_type: "customer_tab", entity_id: tab.id }, error: null });
    vi.mocked(loadNormalizedLiveDataByIds).mockResolvedValue({ customerTabs: [tab] } as never);
    vi.mocked(loadNormalizedAuditLogsByIds).mockResolvedValue([tabAudit] as never);
  });

  it("sends a compact command with its original tab revision and verifies normalized rows", async () => {
    expect((await invoke()).canonicalChange).toEqual({ customerTabs: [tab], auditLogs: [tabAudit] });
    expect(rpc).toHaveBeenCalledWith("commit_customer_tab_rejection", { payload: {
      organization_id: "org", mutation_id: "cmd-1", mutation_kind: "rejectCustomerTab",
      entity_type: "customer_tab", entity_id: tab.id,
      payload: { reason: tab.closeReason, audit_log_id: tabAudit.id, expected_revision: revision }
    } });
    expect(loadNormalizedLiveDataByIds).toHaveBeenCalledWith("org", { customerTabIds: [tab.id] }, { rpc });
  });

  it("retains the original route and bytes on recovery and leaves pre-upgrade entries on legacy", async () => {
    vi.mocked(loadNormalizedAuditLogsByIds).mockRejectedValueOnce(new Error("offline"));
    await expect(invoke()).rejects.toThrow("offline");
    const rebased = rebasePendingMutations(loadAppData({ useStoredCache: false }), [pending]);
    expect(rebased.pendingMutations).toEqual([pending]);
    expect(canRetryFromSyncPanel(pending)).toBe(true);
    await invoke(rebased.pendingMutations[0]);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    expect((await invoke({ ...pending, rejectionRevision: undefined })).rpcName).toBe("reject_customer_tab");
  });

  it("keeps a billed or still-linked readback unconfirmed", async () => {
    for (const change of [{ closedBillId: "bill" }, { continuedFromSessionIds: ["prior"] }]) {
      vi.mocked(loadNormalizedLiveDataByIds).mockResolvedValueOnce({ customerTabs: [{ ...tab, ...change }] } as never);
      await expect(invoke()).rejects.toThrow(/inconsistent/);
    }
  });
});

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
    expect(result.canonicalSessionChange).toEqual({ sessions: [session], sessionPauseLogs: [], auditLogs: [audit] });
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

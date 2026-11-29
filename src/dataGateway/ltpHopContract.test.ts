import { describe, expect, it, vi } from "vitest";
import { buildNormalizedLiveData } from "./normalizedReads";
import { invokeOperationalMutationRpc } from "./rpcClient";
import type { OperationalMutation } from "../operationalSync";

describe("LTP normalized authority and pinned request", () => {
  it.each([null, "lost", "won"])("prefers typed outcome %s over conflicting raw state", outcome => {
    const live = buildNormalizedLiveData({
      sessions: [{ id: "s", status: "active", mode: "timed", created_at: "2026-11-29T00:00:00Z",
        play_mode: "solo", ltp_eligible: true, ltp_outcome: outcome, ltp_discount_applied: false,
        raw_data: { playMode: "group", ltpEligible: false, ltpOutcome: outcome === "won" ? "lost" : "won", ltpDiscountApplied: true }
      } as never], sessionPauseLogs: [], sessionItems: [], sessionComboApplications: [], customerTabs: [],
      customerTabItems: [], customerTabComboApplications: []
    });
    expect(live.sessions[0]).toMatchObject({ playMode: "solo", ltpEligible: true, ltpOutcome: outcome ?? undefined, ltpDiscountApplied: false });
  });

  it.each([undefined, "lost", "won"] as const)("preserves the serialized command outcome %s after reload", async outcome => {
    const mutation = JSON.parse(JSON.stringify({ id: "m", kind: "hopSession", entityType: "session", entityId: "s",
      userId: "u", status: "failed", label: "Hop", createdAt: "2026-11-29T00:00:00Z", baseVersion: 1,
      hopRevision: "2026-11-29T00:00:00Z", hopLtpOutcome: outcome,
      payload: { session: { id: "s", endedAt: "2026-11-29T00:10:00Z", ltpOutcome: "won" }, auditLog: { id: "a" } }
    })) as OperationalMutation;
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "Stopped after request capture" } });
    await expect(invokeOperationalMutationRpc(mutation, { organizationId: "org-primary", client: { rpc } as never })).rejects.toThrow("Stopped after request capture");
    const [name, args] = rpc.mock.calls[0];
    expect(name).toBe("commit_game_hop");
    expect(args.payload.payload).toEqual({ effective_ended_at: "2026-11-29T00:10:00Z", audit_log_id: "a", expected_revision: mutation.hopRevision,
      ...(outcome === undefined ? {} : { ltp_outcome: outcome }) });
  });
});

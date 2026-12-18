import { describe, expect, it, vi } from "vitest";
import { resolveBackendFeatureFlags } from "./dataGateway/featureFlags";
import { createNormalizedRemoteDataGateway } from "./dataGateway/normalizedGateway";
import type { OperationalRpcCommitResult } from "./dataGateway/types";
import { canViewPendingMutation, loadPendingOperationalMutations, rebasePendingMutations,
  savePendingOperationalMutations, type OperationalMutation } from "./operationalSync";
import { createRejectionDispatcher, rejectionFor } from "./rejectionDispatch";
import { loadAppData } from "./storage";

const profile = { VITE_BACKEND_TRANSACTION_PROFILE: "f13.1" };
const flags = resolveBackendFeatureFlags({
  normalizedBootstrap: true, normalizedLiveReads: true, normalizedRealtime: true,
  rpcOperationalWrites: true, rpcFinancialWrites: true, financialRpcV2: true,
  normalizedBillHistoryReads: true, normalizedReportReads: true,
  inventoryReportReads: true, normalizedCustomerSearchReads: true
}, profile);
const viewer = { organizationId: "venue", userId: "cashier" };
const game = { ...viewer, kind: "rejectSession", entityType: "session", entityId: "pool",
  id: "cmd-1", rejectionRevision: "rev1", payload: {}, status: "pending", retryPolicy: "manual"
} as OperationalMutation;
const tab = { ...game, id: "cmd-2", kind: "rejectCustomerTab", entityType: "customer_tab" } as OperationalMutation;
const receipt = { mutationId: game.id } as OperationalRpcCommitResult;

describe("F13.1 hosted routes", () => {
  it("requires the normalized dependencies and enables all three routes together", () => {
    expect(() => resolveBackendFeatureFlags({}, profile)).toThrow(/normalized/i);
    expect(() => resolveBackendFeatureFlags({}, { VITE_BACKEND_TRANSACTION_PROFILE: "typo" })).toThrow(/profile/);
    expect(flags).toMatchObject({ normalizedGameHop: true, normalizedSessionRejection: true, normalizedTabRejection: true });
  });
  it.each([game, tab, { ...game, kind: "hopSession" as const }])("blocks legacy $kind before dispatch", async entry => {
    const gateway = createNormalizedRemoteDataGateway(flags);
    await expect(gateway.commitOperationalMutation!({ ...entry, rejectionRevision: " " })).rejects.toThrow(/original revision/);
  });
});

describe("independent rejection confirmation", () => {
  it("allows another game and a tab while a rebased duplicate stays blocked", async () => {
    const run = createRejectionDispatcher();
    let release!: (result: OperationalRpcCommitResult) => void;
    const stalled = new Promise<OperationalRpcCommitResult>(resolve => { release = resolve; });
    const commit = vi.fn().mockReturnValueOnce(stalled).mockResolvedValue(receipt);
    const first = run(game, commit, () => false);
    expect(run({ ...game, id: "other" }, commit, () => false)).toBeUndefined();
    await expect(run(tab, commit, () => false)).resolves.toBe(receipt);
    await expect(run({ ...game, id: "third", entityId: "pool2" }, commit, () => false)).resolves.toBe(receipt);
    expect(commit).toHaveBeenCalledTimes(3);
    release(receipt);
    await expect(first).resolves.toBe(receipt);
  });
  it("reuses the exact original intent once for a lost reply", async () => {
    const commit = vi.fn().mockRejectedValueOnce(new Error("reply lost")).mockResolvedValue(receipt);
    await expect(createRejectionDispatcher()(game, commit, () => true)).resolves.toBe(receipt);
    expect(commit.mock.calls).toEqual([[game], [game]]);
  });
  it("retains the lock on uncertainty and does not repeat a business refusal", async () => {
    const commit = vi.fn().mockRejectedValue(new Error("conflict"));
    await expect(createRejectionDispatcher()(tab, commit, () => false)).rejects.toThrow("conflict");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(rejectionFor([{ ...tab, status: "failed" }], "customer_tab", tab.entityId)).toBeDefined();
    expect(rejectionFor([tab], "session", game.entityId)).toBeUndefined();
  });
  it("restores a syncing command after reload for its original operator and venue", () => {
    try {
      savePendingOperationalMutations([{ ...game, status: "syncing" }], true);
      const [restored] = rebasePendingMutations(loadAppData({ useStoredCache: false }),
        loadPendingOperationalMutations(), viewer).pendingMutations;
      expect(restored).toEqual(game);
      expect(canViewPendingMutation(restored, { ...viewer, userId: "other" })).toBe(false);
      expect(canViewPendingMutation(restored, { ...viewer, organizationId: "other" })).toBe(false);
    } finally {
      savePendingOperationalMutations([]);
    }
  });
});

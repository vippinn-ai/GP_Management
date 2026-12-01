import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useAppSync } from "./hooks/useAppSync";
import { loadAppData } from "./storage";
import { readPeerRegister } from "./dataGateway/peerView";
import App from "./App";

vi.mock("./backend", async (original) => ({
  ...(await original<typeof import("./backend")>()),
  isBackendConfigured: () => true
}));
vi.mock("./dataGateway", async (original) => {
  const module = await original<typeof import("./dataGateway")>();
  return {
    ...module,
    resolveBackendFeatureFlags: () => ({
      ...module.resolveBackendFeatureFlags(),
      normalizedBootstrap: true,
      normalizedBillHistoryReads: true,
      normalizedPeerRecovery: true
    })
  };
});
vi.mock("./hooks/useAppSync", () => ({ useAppSync: vi.fn() }));
vi.mock("./dataGateway/peerView", async (original) => ({
  ...(await original<typeof import("./dataGateway/peerView")>()),
  readPeerRegister: vi.fn()
}));
const bound = () => vi.mocked(useAppSync).mock.lastCall![0];
const owner = { id: "qa-1", name: "QA", username: "qa", active: true, role: "admin" as const };
function snapshot(org = "org-A", user: Omit<typeof owner, "role"> & { role: "admin" | "manager" } = owner) {
  const data = loadAppData({ useStoredCache: false });
  data.users = [user];
  return { organizationId: org, appData: data, version: 1, source: "normalized_bootstrap" as const };
}
async function openRegister() {
  render(<App />);
  await act(async () => {
    bound().setActiveUserId(owner.id);
    bound().applyRemoteSnapshot!(snapshot());
    bound().setRemoteLoading(false);
    bound().setRemoteRestoreState("ready");
    bound().setActiveTab("bills");
  });
  await waitFor(() => expect(vi.mocked(readPeerRegister).mock.calls.length).toBeGreaterThan(0));
}
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("Network disabled")))
  );
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.mocked(readPeerRegister)
    .mockReset()
    .mockImplementation(async (_org, _q, _n, digest) => ({
      digest: "verified",
      page: digest ? null : { bills: [], payments: [], relatedBills: [], hasMore: false }
    }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("retains the verified register digest through unrelated peer hydration", async () => {
  await openRegister();
  const startCount = vi.mocked(readPeerRegister).mock.calls.length;
  const unrelated = snapshot();
  unrelated.appData.businessProfile.name = "Peer changed display name";
  await act(async () => bound().applyRemoteSnapshot!(unrelated));
  const afterCount = vi.mocked(readPeerRegister).mock.calls.length;
  expect(afterCount).toBe(startCount);
  await act(async () => window.dispatchEvent(new CustomEvent("bp-peer-bills", { detail: "org-A" })));
  expect(vi.mocked(readPeerRegister).mock.lastCall?.[3]).toBe("verified");
});
it("restarts under a new venue, actor or role and releases the observer after access is lost", async () => {
  await openRegister();
  const initialCalls = vi.mocked(readPeerRegister).mock.calls.length;
  const manager = { ...owner, role: "manager" as const };
  await act(async () => bound().applyRemoteSnapshot!(snapshot("org-A", manager)));
  expect(vi.mocked(readPeerRegister).mock.calls.length).toBeGreaterThan(initialCalls);
  expect(vi.mocked(readPeerRegister).mock.lastCall?.[3]).toBeNull();
  await act(async () => bound().applyRemoteSnapshot!(snapshot("org-B", manager)));
  expect(vi.mocked(readPeerRegister).mock.lastCall?.[0]).toBe("org-B");
  const replacement = { ...manager, id: "qa-2" };
  const roleCalls = vi.mocked(readPeerRegister).mock.calls.length;
  await act(async () => {
    bound().setActiveUserId(replacement.id);
    bound().applyRemoteSnapshot!(snapshot("org-B", replacement));
  });
  expect(vi.mocked(readPeerRegister).mock.calls.length).toBeGreaterThan(roleCalls);
  const calls = vi.mocked(readPeerRegister).mock.calls.length;
  await act(async () => bound().applyRemoteSnapshot!(snapshot("org-B", { ...replacement, active: false })));
  await act(async () => window.dispatchEvent(new CustomEvent("bp-peer-bills", { detail: "org-B" })));
  expect(vi.mocked(readPeerRegister).mock.calls.length).toBe(calls);
  expect(screen.queryByRole("heading", { name: "Bill Register" })).toBeNull();
});

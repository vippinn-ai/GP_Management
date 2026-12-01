import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { useAppSync } from "./hooks/useAppSync";
import { loadNormalizedPendingBills } from "./dataGateway";
import { loadAppData } from "./storage";
import { readPeerRegister, readPeerBillDetail } from "./dataGateway/peerView";
import App from "./App";

vi.mock("./backend", async (original) => ({
  ...(await original<typeof import("./backend")>()),
  isBackendConfigured: () => true
}));
vi.mock("./dataGateway", async (original) => {
  const module = await original<typeof import("./dataGateway")>();
  return {
    ...module,
    loadNormalizedPendingBills:vi.fn(),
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
  readPeerRegister: vi.fn(), readPeerBillDetail:vi.fn()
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
      page: digest ? null : { summaries: [], paymentDates: [], hasMore: false, nextCursor:undefined }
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

function fixtureBill(id: string, description: string) {
  const stamp = "2026-12-01T10:00:00Z";
  return {
    id,
    billNumber: id,
    status: "pending" as const,
    issuedAt: stamp,
    createdAt: stamp,
    issuedByUserId: owner.id,
    customerName: "QA " + id,
    paymentMode: "deferred" as const,
    amountPaid: 0,
    amountDue: 7,
    subtotal: 7,
    totalDiscountAmount: 0,
    billDiscountAmount: 0,
    roundOffEnabled: false,
    roundOffAmount: 0,
    total: 7,
    receiptType: "digital" as const,
    lineDiscounts: [],
    lines: [
      {
        id: "line-" + id,
        type: "inventory_item" as const,
        description,
        quantity: 1,
        unitPrice: 7,
        subtotal: 7,
        discountAmount: 0,
        total: 7
      }
    ]
  };
}
function stubList(...ids: string[]) {
  const summaries = ids.map((id) => {
    const { lines, lineDiscounts, ...row } = fixtureBill(id, "must never appear from list");
    return row;
  });
  vi.mocked(readPeerRegister).mockImplementation(async (_org, _query, _limit, digest) => ({
    digest: "same-list",
    page: digest ? null : { summaries, paymentDates: [], hasMore: false, nextCursor: undefined }
  }));
}
function full(id: string, description: string) {
  return {
    digest: description,
    page: { bills: [fixtureBill(id, description)], payments: [], relatedBills: [], hasMore: false }
  };
}
function preview() {
  return document.querySelector(".bill-register-receipt iframe, iframe[title]")?.getAttribute("srcdoc") ?? "";
}
it("publishes summaries before details, refreshes child-only changes and discards a superseded receipt", async () => {
  stubList("QA-ONE", "QA-TWO");
  let finish!: (response: Awaited<ReturnType<typeof readPeerBillDetail>>) => void;
  vi.mocked(readPeerBillDetail)
    .mockReset()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce(full("QA-TWO", "original line"))
    .mockResolvedValueOnce(full("QA-TWO", "corrected child line"));
  await openRegister();
  expect(await screen.findByText("QA-ONE", { selector: "td strong" })).toBeTruthy();
  expect(preview()).toBe("");
  await act(async () => screen.getByText("QA-TWO", { selector: "td strong" }).click());
  await waitFor(() => expect(preview()).toContain("original line"));
  await act(async () => finish(full("QA-ONE", "late selection")));
  expect(preview()).not.toContain("late selection");
  await act(async () => window.dispatchEvent(new CustomEvent("bp-peer-bills", { detail: "org-A" })));
  await waitFor(() => expect(preview()).toContain("corrected child line"));
  expect(vi.mocked(readPeerRegister).mock.lastCall?.[3]).toBe("same-list");
  expect(vi.mocked(readPeerBillDetail).mock.lastCall?.slice(0, 3)).toEqual(["org-A", "QA-TWO", "original line"]);
});
it("requires a fresh exact detail before opening a bill action and permits retry after failure", async () => {
  stubList("QA-ONE");
  vi.mocked(readPeerBillDetail)
    .mockReset()
    .mockResolvedValueOnce(full("QA-ONE", "verified"))
    .mockRejectedValueOnce(new Error("read timeout"))
    .mockResolvedValueOnce(full("QA-ONE", "verified"));
  await openRegister();
  await waitFor(() => expect(preview()).toContain("verified"));
  const row = screen.getByText("QA-ONE", { selector: "td strong" }).closest("tr")!;
  await act(async () => within(row).getByRole("button", { name: "Settle" }).click());
  await waitFor(() => expect(screen.getByText(/Could not verify this bill/)).toBeTruthy());
  expect(screen.queryByRole("dialog", { name: /Settle Bill/ })).toBeNull();
  await act(async () => within(row).getByRole("button", { name: "Settle" }).click());
  expect(await screen.findByRole("dialog", { name: /Settle Bill/ })).toBeTruthy();
});

it("refreshes all receivables independently of the list and rechecks selected historical bills before group settlement", async () => {
  stubList("QA-VISIBLE");
  vi.mocked(readPeerBillDetail)
    .mockReset()
    .mockImplementation(async (_org, id) => full(id, "exact line"));
  const historical = ["OLDER-A", "OLDER-B"].map((id) => ({
    ...fixtureBill(id, "outside list"),
    customerName: "Grouped Customer",
    customerId: "group"
  }));
  vi.mocked(loadNormalizedPendingBills)
    .mockReset()
    .mockResolvedValueOnce(historical)
    .mockResolvedValueOnce([historical[1]]);
  await openRegister();
  await act(async () => screen.getByRole("button", { name: /Receivables/ }).click());
  const group = await screen.findByText("Grouped Customer", { selector: "strong" });
  expect(screen.queryByText("OLDER-A", { selector: "td strong" })).toBeNull();
  await act(async () => within(group.closest("tr")!).getByRole("button", { name: "Settle" }).click());
  expect(await screen.findByRole("dialog", { name: /Settle/ })).toBeTruthy();
  expect(vi.mocked(readPeerBillDetail).mock.calls.map((call) => call[1])).toEqual(
    expect.arrayContaining(["OLDER-A", "OLDER-B"])
  );
  // No notification arrives for the settlement of a nonselected historical bill.
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /Settle/ })).toBeNull());
  expect(screen.getByText(/Selected balances changed/)).toBeTruthy();
});
it("clears a missing receipt and never opens its requested action from cached financial data", async () => {
  stubList("QA-ONE");
  vi.mocked(readPeerBillDetail)
    .mockReset()
    .mockResolvedValueOnce(full("QA-ONE", "verified"))
    .mockResolvedValueOnce({ digest: "gone", page: { bills: [], relatedBills: [], payments: [], hasMore: false } });
  await openRegister();
  await waitFor(() => expect(preview()).toContain("verified"));
  const row = screen.getByText("QA-ONE", { selector: "td strong" }).closest("tr")!;
  await act(async () => within(row).getByRole("button", { name: "Settle" }).click());
  await waitFor(() => expect(screen.getByText(/Could not verify this bill/)).toBeTruthy());
  expect(preview()).toBe("");
  expect(screen.queryByRole("dialog", { name: /Settle Bill/ })).toBeNull();
});

it("rechecks a superseded cold receipt immediately and retains the list digest across bootstrap", async () => {
  stubList("QA-ONE");
  let finish!: (result: Awaited<ReturnType<typeof readPeerBillDetail>>) => void;
  vi.mocked(readPeerBillDetail).mockReset()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(full("QA-ONE", "fresh receipt"));
  await openRegister();
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => bound().applyRemoteSnapshot!({ ...snapshot(), refreshedSlices: ["bills"] }));
  await act(async () => finish(full("QA-ONE", "superseded receipt")));
  await waitFor(() => expect(preview()).toContain("fresh receipt"), { timeout: 800 });
  expect(preview()).not.toContain("superseded receipt");
  expect(vi.mocked(readPeerBillDetail).mock.calls.map(call => call[2])).toEqual([null, null]);
  expect(vi.mocked(readPeerRegister).mock.calls.map(call => call[3])).toEqual([null, "same-list"]);
});

it("keeps Settle disabled from the first search keystroke until the server verifies that filter and bill", async () => {
  stubList("QA-ONE");
  const original = vi.mocked(readPeerRegister).getMockImplementation()!;
  let finishSearch!: () => void;
  vi.mocked(readPeerRegister).mockImplementation(async (...args) => {
    if (args[1].search === "QA-ONE") await new Promise<void>(resolve => { finishSearch = resolve; });
    return original(...args);
  });
  vi.mocked(readPeerBillDetail).mockReset().mockImplementation(async () => full("QA-ONE", "verified detail"));
  await openRegister();
  await waitFor(() => expect(preview()).toContain("verified detail"));
  const action = () => screen.queryByRole<HTMLButtonElement>("button", {name: /^Settle$/});
  expect(action()?.disabled).toBe(false);
  fireEvent.change(screen.getByPlaceholderText("Search bill #, customer name or phone..."), {target:{value:"QA-ONE"}});
  expect(action()?.disabled).toBe(true);
  await waitFor(() => expect(finishSearch).toBeDefined());
  expect(action()?.disabled ?? true).toBe(true);
  await act(async () => finishSearch());
  await waitFor(() => expect(action()?.disabled).toBe(false));
  await act(async () => action()!.click());
  expect(await screen.findByRole("dialog",{name:/Settle Bill/})).toBeTruthy();
});

it("does not open an action for a visible cached row omitted from the verified filter", async () => {
  stubList("QA-ONE");
  const original = vi.mocked(readPeerRegister).getMockImplementation()!;
  vi.mocked(readPeerRegister).mockImplementation(async (...args) => args[1].search
    ? { digest: "empty", page: { summaries: [], paymentDates: [], hasMore: false, nextCursor: undefined } }
    : original(...args));
  vi.mocked(readPeerBillDetail).mockReset().mockResolvedValue(full("QA-ONE", "verified receipt"));
  await openRegister();
  await waitFor(() => expect(preview()).toContain("verified receipt"));
  fireEvent.change(screen.getByPlaceholderText("Search bill #, customer name or phone..."), { target: { value: "QA-ONE" } });
  const cachedAction = screen.getByRole<HTMLButtonElement>("button", { name: /^Settle$/ });
  expect(cachedAction.disabled).toBe(true);
  await act(async () => cachedAction.click());
  await waitFor(() => expect(screen.queryByText("QA-ONE", { selector: "td strong" })).toBeNull());
  expect(screen.queryByRole("dialog", { name: /Settle Bill/ })).toBeNull();
});

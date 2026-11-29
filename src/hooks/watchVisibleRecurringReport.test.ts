import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchVisibleRecurringReport } from "./watchVisibleRecurringReport";

describe("visible Analytics recurring reconciliation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it("repairs a silently missed final change with no subsequent event", async () => {
    let remote = ["rent"], displayed = ["rent"];
    const stop = watchVisibleRecurringReport(async () => { displayed = [...remote]; });
    await vi.advanceTimersByTimeAsync(1);
    remote = [];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(displayed).toEqual([]);
    stop();
  });
  it("aborts on hide and teardown, never overlaps and resumes on visibility", async () => {
    const requests: AbortSignal[] = [];
    let complete!: () => void;
    const stop = watchVisibleRecurringReport(signal => {
      requests.push(signal);
      return new Promise(resolve => { complete = resolve; });
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(1);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(requests[0].aborted).toBe(true);
    complete();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(1);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(requests).toHaveLength(2);
    stop();
    expect(requests[1].aborted).toBe(true);
    complete();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(2);
  });
});

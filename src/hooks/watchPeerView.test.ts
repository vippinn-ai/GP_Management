import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchPeerView } from "./watchPeerView";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("repairs a quiet final change and continues polling after a transient failure", async () => {
  let remote = "active", displayed = "";
  const read = vi.fn(async () => { displayed = remote; });
  const failed = vi.fn();
  const stop = watchPeerView(read, failed);
  expect(displayed).toBe("active");
  remote = "closed";
  read.mockRejectedValueOnce(new Error("offline"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(displayed).toBe("active");
  await vi.advanceTimersByTimeAsync(10000);
  expect(displayed).toBe("closed");
  stop();
});

it("coalesces wakeups, schedules a trailing read and aborts on context disposal", async () => {
  const requests: AbortSignal[] = [];
  let release!: () => void;
  const stop = watchPeerView(async signal => {
    requests.push(signal);
    await new Promise<void>(r => { release = r; });
  }, vi.fn());
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("bp-peer-rejoined"));
  await vi.advanceTimersByTimeAsync(30000);
  expect(requests.length).toBe(1);
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(requests.length).toBe(2);
  stop();
  expect(requests[1].aborted).toBe(true);
  release();
  await vi.advanceTimersByTimeAsync(30000);
  expect(requests.length).toBe(2);
});

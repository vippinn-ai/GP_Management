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

it("publishes each committed register snapshot during sustained venue traffic and follows the final hint", async () => {
  let release!: () => void, committed = 0;
  const displayed: number[] = [];
  const read = vi.fn(async () => {
    const observed = committed;
    await new Promise<void>(r => { release = r; });
    displayed.push(observed);
  });
  const stop = watchPeerView(read, vi.fn(), "venue");
  window.dispatchEvent(new CustomEvent("bp-peer-bills",{detail:"other"}));
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(1);
  const write = () => { committed++; window.dispatchEvent(new CustomEvent("bp-peer-bills",{detail:"venue"})); };
  write();
  for (let i = 0; i < 4; i++) {
    write(); write(); write();
    expect(read).toHaveBeenCalledTimes(i+2);
    release();
    await vi.advanceTimersByTimeAsync(1);
  }
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(displayed).toEqual([0,1,4,7,10,13]);
  expect(read).toHaveBeenCalledTimes(6);
  stop();
});

it("bounds consecutive superseded read retries between watchdog checks", async () => {
  const read = vi.fn(async () => "superseded" as const);
  const stop = watchPeerView(read, vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(20);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    stop();
  }
});

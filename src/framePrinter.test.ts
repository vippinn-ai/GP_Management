import { afterEach, describe, expect, it, vi } from "vitest";
import type { Frame } from "./frames";
import { framePrintJob, printFrameJob } from "./framePrinter";

const frame = (id: string, amount: number, removed = false): Frame => ({
  id,
  amount,
  removed,
  loser: id,
  durationMinutes: 10.25,
  measuredMinutes: 10.25,
  hourlyRate: 120,
  startedAt: "2026-12-01T08:00:00Z",
  endedAt: "2026-12-01T08:10:15Z"
});
const response = (body: unknown, ok = true) => ({ ok, json: async () => body });
afterEach(() => vi.unstubAllGlobals());
describe("versioned player settlement printing", () => {
  it("snapshots exact calculated amounts and cumulative whole-rupee allocations", () => {
    const frames = [frame("B", 20.5), frame("removed", 99, true), frame("C", 20.5)];
    const job = framePrintJob(frames, "job");
    expect(job).toEqual({
      id: "job",
      version: 2,
      rows: [
        { loser: "B", minutes: 10.25, amount: 20.5, settleRupees: 21 },
        { loser: "C", minutes: 10.25, amount: 20.5, settleRupees: 20 }
      ]
    });
    frames[0].amount = 100;
    expect(job.rows[0].amount).toBe(20.5);
  });
  it.each([undefined, ["frame-slip-v1"], "frame-slip-v2", ["frame-slip-v2-other"]])(
    "never sends to a helper without an exact v2 capability: %j",
    async (capabilities) => {
      const fetch = vi.fn().mockResolvedValue(response({ ready: true, token: "token", capabilities }));
      vi.stubGlobal("fetch", fetch);
      expect(await printFrameJob(framePrintJob([frame("B", 1)], "job"))).toBe("unsupported");
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  );
  it("sends the versioned dual-amount snapshot and verifies the matching acknowledgement", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        response({ ready: true, token: "token", capabilities: ["frame-slip-v1", "frame-slip-v2"] })
      )
      .mockResolvedValueOnce(response({ accepted: true, version: 2 }));
    vi.stubGlobal("fetch", fetch);
    const job = framePrintJob([frame("B", 20.5)], "job");
    expect(await printFrameJob(job)).toBe("accepted");
    expect(fetch.mock.calls[1][0]).toBe("http://127.0.0.1:18765/frame-slip");
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(job);
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer token");
  });
  it.each([
    { accepted: true },
    { accepted: true, version: 1 },
    { accepted: false, state: "uncertain" },
    { accepted: true, version: 1, state: "unsent" }
  ])("does not fall back or retry after an ambiguous dispatch: %j", async (acknowledgement) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ ready: true, token: "token", capabilities: ["frame-slip-v2"] }))
      .mockResolvedValueOnce(response(acknowledgement));
    vi.stubGlobal("fetch", fetch);
    expect(await printFrameJob(framePrintJob([frame("B", 1)], "job"))).toBe("uncertain");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("keeps an unavailable helper separate from an uncertain POST", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ ready: false, capabilities: ["frame-slip-v2"] }));
    vi.stubGlobal("fetch", fetch);
    expect(await printFrameJob(framePrintJob([frame("B", 1)], "job"))).toBe("unavailable");
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch
      .mockReset()
      .mockResolvedValueOnce(response({ ready: true, token: "token", capabilities: ["frame-slip-v2"] }))
      .mockRejectedValueOnce(Error("Lost response"));
    expect(await printFrameJob(framePrintJob([frame("B", 1)], "job"))).toBe("uncertain");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["unsent", "unavailable"])("permits popup fallback only after a definitive %s result", async (state) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ ready: true, token: "token", capabilities: ["frame-slip-v2"] }))
      .mockResolvedValueOnce(response({ accepted: false, state }, false));
    vi.stubGlobal("fetch", fetch);
    expect(await printFrameJob(framePrintJob([frame("B", 1)], "job"))).toBe(state);
  });
});

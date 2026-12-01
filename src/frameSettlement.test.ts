import { describe, expect, it } from "vitest";
import { frameAmount, type Frame } from "./frames";
import { allocateFrames, settlementChanges } from "./frameSettlement";

const frame = (amount: number, id: string, removed = false): Frame => ({
  amount,
  id,
  removed,
  loser: "Same name",
  measuredMinutes: 1,
  durationMinutes: 1,
  hourlyRate: 60,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: "2026-01-01T00:01:00Z"
});
describe("cumulative player settlements", () => {
  it("matches the server decimal half-paisa boundary in the correction preview", () => {
    expect(frameAmount(2.135, 60)).toBe(2.14);
    expect(frameAmount(2.134999, 60)).toBe(2.13);
    expect(frameAmount(1e-7, 60)).toBe(0);
    expect(frameAmount(1, 0)).toBe(0);
  });
  it.each([
    [
      [34.17, 25],
      [34, 25]
    ],
    [
      [10.49, 10.49],
      [10, 11]
    ],
    [
      [10.5, 10.5],
      [11, 10]
    ],
    [
      [0, 0.49, 0.01],
      [0, 0, 1]
    ],
    [
      [1.6, 1.1, 1.7],
      [2, 1, 1]
    ]
  ])("settles %j", (amounts, expected) => {
    expect(allocateFrames(amounts.map((v, i) => frame(v, String(i)))).map((r) => r.settleRupees)).toEqual(expected);
  });
  it("retains old rows on append, excludes removals, identifies correction impacts even for repeated names", () => {
    const a = frame(10.49, "a"),
      b = frame(10.49, "b");
    const two = allocateFrames([a, b]);
    expect(allocateFrames([a, b, frame(0.75, "c")]).slice(0, 2)).toEqual(two);
    const after = allocateFrames([{ ...a, removed: true }, b]);
    expect(settlementChanges(two, after, "a")).toEqual(["Frame 2 · Same name: ₹11 → ₹10"]);
  });
  it("conserves all paise pairs across the half-rupee boundary", () => {
    for (let a = 0; a < 100; a++)
      for (let b = 0; b < 100; b++) {
        const [first, second] = allocateFrames([frame(a / 100, "a"), frame(b / 100, "b")]);
        if (
          first.settleRupees + second.settleRupees !== Math.floor((a + b + 50) / 100) ||
          Math.abs(second.settleRupees * 100 - b) >= 100
        )
          throw Error("Failed paise pair " + a + "," + b);
      }
  });
});

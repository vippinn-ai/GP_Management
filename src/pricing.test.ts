import { getSessionCheckoutLines, cloneBillLinesForReplacement } from "./utils";
import { sectionCheckout } from "./sectionPricing";
import { applyLtpWinDiscounts } from "./ltp";

import { describe, it, expect } from "vitest";
import { calculateSessionCharge, snapshotSessionRates } from "./pricing";
import type { Session, PricingRule } from "./types";

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "s1",
    stationId: "station-1",
    stationNameSnapshot: "PS5 Station",
    mode: "timed",
    status: "active",
    playMode: "group",
    ltpEligible: false,
    startedAt: "2025-06-15T10:00:00.000Z",
    endedAt: undefined,
    items: [],
    pricingSnapshot: [],
    pauseLogIds: [],
    customerId: undefined,
    customerName: undefined,
    customerPhone: undefined,
    closedBillId: undefined,
    closeDisposition: undefined,
    closeReason: undefined,
    ...overrides
  };
}

const flatRate: PricingRule = {
  id: "rule-flat",
  stationId: "station-1",
  label: "Standard Rate",
  hourlyRate: 120,
  startMinute: 0,
  endMinute: 0
};

const peakRate: PricingRule = {
  id: "rule-peak",
  stationId: "station-1",
  label: "Peak Rate",
  hourlyRate: 180,
  startMinute: 720,
  endMinute: 1200
};

// ─── Basic charge calculation ────────────────────────────────────────────────

describe("calculateSessionCharge — basic", () => {
  it("charges zero for a 0-minute session", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const result = calculateSessionCharge(session, [], "2025-06-15T10:00:00.000Z");
    expect(result.subtotal).toBe(0);
    expect(result.billedMinutes).toBe(0);
  });

  it("charges correctly for a 60-minute session at flat rate", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const result = calculateSessionCharge(session, [], "2025-06-15T11:00:00.000Z");
    expect(result.subtotal).toBeCloseTo(120);
    expect(result.billedMinutes).toBeCloseTo(60);
    expect(result.billedHours).toBeCloseTo(1);
  });

  it("charges correctly for a 30-minute session", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const result = calculateSessionCharge(session, [], "2025-06-15T10:30:00.000Z");
    expect(result.subtotal).toBeCloseTo(60);
    expect(result.billedMinutes).toBeCloseTo(30);
  });

  it("charges zero when no pricing rules are configured", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: []
    });
    const result = calculateSessionCharge(session, [], "2025-06-15T11:00:00.000Z");
    expect(result.subtotal).toBe(0);
    expect(result.segments[0].hourlyRate).toBe(0);
  });

  it("uses effectiveEndAt over session.endedAt", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      endedAt: "2025-06-15T12:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const result = calculateSessionCharge(session, [], "2025-06-15T11:00:00.000Z");
    expect(result.billedMinutes).toBeCloseTo(60);
  });
});

// ─── Pause deductions ────────────────────────────────────────────────────────

describe("calculateSessionCharge — pauses", () => {
  it("deducts a full pause interval from billed time", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const pauseLogs = [
      {
        id: "p1",
        sessionId: "s1",
        pausedAt: "2025-06-15T10:15:00.000Z",
        resumedAt: "2025-06-15T10:30:00.000Z"
      }
    ];
    const result = calculateSessionCharge(session, pauseLogs, "2025-06-15T11:00:00.000Z");
    expect(result.pauseMinutes).toBeCloseTo(15);
    expect(result.billedMinutes).toBeCloseTo(45);
    expect(result.subtotal).toBeCloseTo(90);
  });

  it("handles multiple pauses correctly", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const pauseLogs = [
      { id: "p1", sessionId: "s1", pausedAt: "2025-06-15T10:10:00.000Z", resumedAt: "2025-06-15T10:20:00.000Z" },
      { id: "p2", sessionId: "s1", pausedAt: "2025-06-15T10:40:00.000Z", resumedAt: "2025-06-15T10:50:00.000Z" }
    ];
    const result = calculateSessionCharge(session, pauseLogs, "2025-06-15T11:00:00.000Z");
    expect(result.pauseMinutes).toBeCloseTo(20);
    expect(result.billedMinutes).toBeCloseTo(40);
    expect(result.subtotal).toBeCloseTo(80);
  });

  it("ignores pause logs from other sessions", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const pauseLogs = [
      {
        id: "p1",
        sessionId: "other-session",
        pausedAt: "2025-06-15T10:15:00.000Z",
        resumedAt: "2025-06-15T10:30:00.000Z"
      }
    ];
    const result = calculateSessionCharge(session, pauseLogs, "2025-06-15T11:00:00.000Z");
    expect(result.pauseMinutes).toBe(0);
    expect(result.billedMinutes).toBeCloseTo(60);
  });

  it("handles an unresolved pause (still paused at end time)", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const pauseLogs = [{ id: "p1", sessionId: "s1", pausedAt: "2025-06-15T10:30:00.000Z", resumedAt: undefined }];
    const result = calculateSessionCharge(session, pauseLogs, "2025-06-15T11:00:00.000Z");
    expect(result.pauseMinutes).toBeCloseTo(30);
    expect(result.billedMinutes).toBeCloseTo(30);
  });

  it("clamps a pause that started before the session (overlap at start)", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    // pause started before session — subtractIntervals only clips the payable interval
    const pauseLogs = [
      { id: "p1", sessionId: "s1", pausedAt: "2025-06-15T09:30:00.000Z", resumedAt: "2025-06-15T10:30:00.000Z" }
    ];
    const result = calculateSessionCharge(session, pauseLogs, "2025-06-15T11:00:00.000Z");
    // Only the overlap [10:00–10:30] is within the payable interval, so 30 min paused, 30 min billed
    expect(result.billedMinutes).toBeCloseTo(30);
    expect(result.subtotal).toBeCloseTo(60);
  });

  it("produces zero billed time when the entire session is paused", () => {
    const session = makeSession({
      startedAt: "2025-06-15T10:00:00.000Z",
      pricingSnapshot: [flatRate]
    });
    const pauseLogs = [
      { id: "p1", sessionId: "s1", pausedAt: "2025-06-15T10:00:00.000Z", resumedAt: "2025-06-15T11:00:00.000Z" }
    ];
    const result = calculateSessionCharge(session, pauseLogs, "2025-06-15T11:00:00.000Z");
    expect(result.billedMinutes).toBeCloseTo(0);
    expect(result.subtotal).toBeCloseTo(0);
  });
});

// ─── Pricing rule boundaries ─────────────────────────────────────────────────

describe("calculateSessionCharge — pricing rule boundaries", () => {
  it("bills entire session at the rate active at session start, ignoring later band transitions", () => {
    // peakRate: minute 720 (12:00) to 1200 (20:00). flatRate: always active (start===end===0).
    const start = new Date(2025, 5, 15, 11, 30, 0).toISOString(); // 11:30 local → flatRate active
    const end = new Date(2025, 5, 15, 12, 30, 0).toISOString(); // 12:30 local → peakRate would normally start at 12:00
    const session = makeSession({ startedAt: start, pricingSnapshot: [peakRate, flatRate] });
    // Session starts in flatRate band (11:30) → all 60 min billed at 120/hr = 120
    const result = calculateSessionCharge(session, [], end);
    expect(result.subtotal).toBeCloseTo(120);
    expect(result.billedMinutes).toBeCloseTo(60);
    expect(result.segments.every((s) => s.label === "Standard Rate")).toBe(true);
  });

  it("bills entire session at peak rate when started during peak hours, even after peak ends", () => {
    // Session starts at 14:00 (peakRate active), ends at 21:00 (after peakRate ends at 20:00)
    const start = new Date(2025, 5, 15, 14, 0, 0).toISOString();
    const end = new Date(2025, 5, 15, 21, 0, 0).toISOString();
    const session = makeSession({ startedAt: start, pricingSnapshot: [peakRate, flatRate] });
    // 420 min at 180/hr = 1260
    const result = calculateSessionCharge(session, [], end);
    expect(result.subtotal).toBeCloseTo(1260);
    expect(result.billedMinutes).toBeCloseTo(420);
    expect(result.segments.every((s) => s.label === "Peak Rate")).toBe(true);
  });
});

describe("one-hour minimum on new timed starts", () => {
  const at = (minutes: number) => new Date(Date.parse("2026-12-27T18:25:00Z") + minutes * 60000).toISOString();
  function game(hourlyRate: number, duration: number) {
    const session = makeSession({ id: String(hourlyRate), startedAt: at(0), endedAt: at(duration) });
    session.pricingSnapshot = snapshotSessionRates([{ ...flatRate, hourlyRate }], session);
    return session;
  }
  const lines = (session: Session) => getSessionCheckoutLines(session, calculateSessionCharge(session, []));
  it.each([0, 0.5, 10, 59.999, 60, 60.5, 61, 90, 120])("uses exact active time after 60 at %s minutes", (minutes) => {
    for (const rate of [600, 300]) {
      const s = game(rate, minutes);
      const charge = calculateSessionCharge(s, []);
      expect(charge.activeMinutes).toBeCloseTo(minutes);
      expect(charge.billedMinutes).toBe(Math.max(minutes, 60));
      expect(charge.subtotal).toBeCloseTo((Math.max(minutes, 60) * rate) / 60);
      expect(charge.segments.reduce((n, row) => n + row.subtotal, 0)).toBeCloseTo(charge.subtotal);
      expect(lines(s)[0]).toMatchObject({
        unitPrice: charge.subtotal,
        billedMinutes: charge.billedMinutes,
        hourlyRate: rate
      });
    }
  });
  it("subtracts pauses before a single minimum and respects frozen ends", () => {
    const s = game(600, 95);
    const pauses = [{ id: "p", sessionId: s.id, pausedAt: at(30), resumedAt: at(50) }];
    expect(calculateSessionCharge(s, pauses, at(75))).toMatchObject({ activeMinutes: 55, subtotal: 600 });
    expect(calculateSessionCharge(s, pauses)).toMatchObject({ activeMinutes: 75, subtotal: 750 });
    expect(calculateSessionCharge(s, [{ ...pauses[0], resumedAt: undefined }]).subtotal).toBe(600);
  });
  it("preserves legacy and unit-sale terms", () => {
    const s = game(600, 10);
    s.pricingSnapshot = [flatRate];
    expect(calculateSessionCharge(s, []).subtotal).toBe(20);
    s.mode = "unit_sale";
    expect(snapshotSessionRates([flatRate], s)[0].minimumMinutes).toBeUndefined();
    expect(lines(s)).toEqual([]);
  });
  it("protects food-only add-ons from being treated as gaming packages", () => {
    const s = game(600, 10);
    const combo = {
      id: "a",
      comboId: "c",
      comboName: "Package",
      price: 150,
      appliedAt: at(0),
      fixedItems: [],
      choices: []
    };
    s.comboApplications = [{ ...combo, applicationKind: "consumables", includedMinutes: 0 }];
    expect(lines(s).find((l) => l.type === "session_charge")?.unitPrice).toBe(600);
    s.comboApplications = [{ ...combo, includedMinutes: 30 }];
    expect(lines(s).some((l) => l.type === "session_charge")).toBe(false);
    s.endedAt = at(40);
    expect(lines(s).find((l) => l.type === "session_charge")?.unitPrice).toBe(100);
  });
  it("bills both hop sources, then honors discounts and waives only winning solo gaming", () => {
    const a = game(600, 10),
      b = game(300, 10);
    b.continuedFromSessionIds = [a.id];
    const draft = [...lines(a), ...lines(b)];
    const priced = sectionCheckout(draft, {}, undefined, false, []);
    expect(priced.total).toBe(900);
    expect(sectionCheckout(draft, {}, { type: "percentage", value: 10, reason: "Staff" }, false, []).total).toBe(810);
    const waived = applyLtpWinDiscounts(draft, {}, [{ ...a, playMode: "solo", ltpEligible: true, ltpOutcome: "won" }]);
    expect(sectionCheckout(draft, waived, undefined, false, []).total).toBe(300);
    const replacement = cloneBillLinesForReplacement({
      lines: priced.processedLines,
      sectionPricing: priced.sectionPricing
    } as import("./types").Bill);
    expect(replacement.map((l) => [l.billedMinutes, l.unitPrice])).toEqual([
      [60, 600],
      [60, 300]
    ]);
  });
});

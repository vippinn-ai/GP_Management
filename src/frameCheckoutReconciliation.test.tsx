import { billPriceDisclosure, displayedPaise } from "./billPriceDisclosure";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Frame } from "./frames";
import type { Bill, DraftBillLine, Session } from "./types";
import { sectionCheckout } from "./sectionPricing";
import { reconcileCheckoutFrames } from "./frameCheckoutReconciliation";
import { FrameCheckoutReconciliation } from "./components/FrameCheckoutReconciliation";
import { receiptCopies } from "./exporters";
import { mapNormalizedBill } from "./dataGateway/normalizedBillRegister";
const frame = (id: string, amount: number): Frame => ({
  id,
  amount,
  loser: "Player B",
  durationMinutes: amount / 2,
  measuredMinutes: amount / 2,
  hourlyRate: 120,
  startedAt: "2026-12-01T08:00:00Z",
  endedAt: "2026-12-01T08:10:00Z"
});
const session = (id = "s", amounts = [59.17]) =>
  ({
    id,
    stationNameSnapshot: "Pool",
    frameState: { currentStartedAt: "2026-12-01T08:00:00Z", frames: amounts.map((a, i) => frame(String(i), a)) }
  }) as Session;
const line = (id: string, total: number, sessionId?: string): DraftBillLine => ({
  id,
  type: sessionId ? "session_charge" : "inventory_item",
  description: id,
  quantity: 1,
  unitPrice: total,
  linkedSessionId: sessionId,
  billedMinutes: sessionId ? total / 2 : undefined,
  inventoryItemId: sessionId ? undefined : "food"
});
const price = (lines: DraftBillLine[], round = true) =>
  sectionCheckout(lines, {}, undefined, round, [{ id: "food", category: "Food" }]);
describe("display-only checkout frame reconciliation", () => {
  it("leaves the minimum shortfall in the balance without inventing missing frame time", () => {
    const lines = [{ ...line("game", 120, "s"), activeMinutes: 10 }];
    const result = reconcileCheckoutFrames([session("s", [20])], ["s"], lines, price(lines));
    expect(result.sources[0]).toMatchObject({ uncoveredMinutes: 0, gamingDifferencePaise: 10000 });
    expect(result.remainderPaise).toBe(10000);
  });
  it("reconciles the approved gaming-plus-food example without altering priced state", () => {
    const lines = [line("game", 59.17, "s"), line("food", 40.4)],
      priced = price(lines),
      before = structuredClone(priced);
    const result = reconcileCheckoutFrames([session()], ["s"], lines, priced);
    expect(result).toMatchObject({
      calculatedPaise: 5917,
      settlePaise: 5900,
      gamingPaise: 5917,
      beforeRoundPaise: 9957,
      roundOffPaise: 43,
      totalPaise: 10000,
      otherComponentsPaise: 4040,
      remainderPaise: 4100
    });
    const source = result.sources[0];
    expect(source.gamingDifferencePaise).toBe(0);
    expect(source.playerRoundingPaise).toBe(-17);
    expect(result.remainderPaise).toBe(
      source.gamingDifferencePaise! + result.otherComponentsPaise! + result.roundOffPaise - source.playerRoundingPaise!
    );
    expect(priced).toEqual(before);
  });
  it("retains fractional remainder without round-off and shows over-allocation without a debt", () => {
    const lines = [line("game", 1.005, "s")],
      priced = price(lines, false);
    const result = reconcileCheckoutFrames([session("s", [10.49, 10.49])], ["s"], lines, priced);
    expect(result).toMatchObject({
      calculatedPaise: 2098,
      settlePaise: 2100,
      beforeRoundPaise: 101,
      roundOffPaise: 0,
      totalPaise: 101,
      remainderPaise: -1999
    });
    const html = renderToStaticMarkup(
      <FrameCheckoutReconciliation
        sessions={[session("s", [10.49, 10.49])]}
        sourceSessionIds={["s"]}
        lines={lines}
        priced={priced}
      />
    );
    expect(html).toContain("This is not a refund, debt or negative holder charge");
    expect(html).toContain("Meter precision");
    expect(html).toContain("Per-frame player amounts");
  });
  it("narrows each comparison to linked source and does not blend repeated losers across sessions", () => {
    const lines = [line("a", 10.49, "s"), line("b", 22, "t")],
      result = reconcileCheckoutFrames([session("s", [10.49]), session("t", [10.49])], ["s", "t"], lines, price(lines));
    expect(result.sources.map((s) => s.gamingPaise)).toEqual([1049, 2200]);
    expect(result.settlePaise).toBe(2000);
  });
  it("identifies unavailable game-package and missing-source comparisons without inventing zeros", () => {
    const s = session();
    s.comboApplications = [
      { id: "combo", applicationKind: "game" } as NonNullable<Session["comboApplications"]>[number]
    ];
    const packageLine: DraftBillLine = {
      id: "package",
      type: "combo_package",
      quantity: 1,
      unitPrice: 100,
      description: "Game meal",
      comboApplicationId: "combo",
      linkedSessionId: "s"
    };
    const lines = [packageLine, line("unknown", 20, "unknown")];
    const result = reconcileCheckoutFrames([s], ["s", "unknown"], lines, price(lines));
    expect(result.gamingPaise).toBeUndefined();
    expect(result.sources[0].unavailable).toMatch(/game packages/);
    expect(result.sources[1].calculatedPaise).toBeUndefined();
    expect(result.incomplete).toBe(true);
  });
  it("separates line and shared discounts and covers actual play outside saved frames", () => {
    const lines = [line("game", 60, "s"), line("food", 40)],
      priced = sectionCheckout(
        lines,
        { game: { type: "amount", value: 10, reason: "test" } },
        { type: "amount", value: 5, reason: "test" },
        false,
        [{ id: "food", category: "Food" }]
      );
    const result = reconcileCheckoutFrames([session("s", [10])], ["s"], lines, priced);
    expect(result.sources[0]).toMatchObject({ gamingPaise: 5000, lineDiscountPaise: 1000, uncoveredMinutes: 25 });
    expect(result.sharedDiscountPaise).toBe(500);
    expect(result.otherComponentsPaise).toBe(3500);
    expect(result.totalPaise).toBe(8500);
  });
  it("keeps ordinary checkout renderable when historical frame amounts are unsafe", () => {
    const invalid = session("s", [Number.MAX_VALUE]),
      lines = [line("game", 100, "s")];
    const result = reconcileCheckoutFrames([invalid], ["s"], lines, price(lines));
    expect(result.hasFrameEvidence).toBe(true);
    expect(result.incomplete).toBe(true);
    expect(result.sources[0].unavailable).toMatch(/invalid/);
    expect(() =>
      renderToStaticMarkup(
        <FrameCheckoutReconciliation
          sessions={[invalid]}
          sourceSessionIds={["s"]}
          lines={lines}
          priced={price(lines)}
        />
      )
    ).not.toThrow();
  });
  it("does not add a frame region to legacy bills lacking actual frame evidence", () => {
    const lines = [{ ...line("legacy", 100, "old"), linkedSessionId: undefined }];
    expect(
      renderToStaticMarkup(
        <FrameCheckoutReconciliation sessions={[]} sourceSessionIds={["old"]} lines={lines} priced={price(lines)} />
      )
    ).toBe("");
  });
});

const venue = { name: "Venue", logoText: "", address: "", primaryPhone: "", receiptFooter: "" };
const bill: Bill = {
  id: "bill",
  billNumber: "BILL-TEST",
  status: "pending",
  createdAt: "2026-12-01T08:00:00Z",
  issuedAt: "2026-12-01T08:00:00Z",
  issuedByUserId: "staff",
  paymentMode: "deferred",
  amountPaid: 0,
  amountDue: 90,
  subtotal: 100.4,
  totalDiscountAmount: 10.2,
  billDiscountAmount: 10.2,
  roundOffEnabled: true,
  roundOffAmount: -0.2,
  total: 90,
  lineDiscounts: [],
  lines: [],
  receiptType: "digital"
};
it("discloses net before rounding only on explicitly versioned new receipts and preserves hydration", () => {
  const original = receiptCopies(venue, bill, [], [])[0].html;
  expect(original).not.toContain("Before round-off");
  const next = receiptCopies(venue, { ...bill, receiptPricingDisclosureVersion: 1 }, [], [])[0].html;
  expect(next).toContain("Before round-off");
  expect(next).toContain("90.20");
  // Omitting the optional disclosure leaves every legacy byte unchanged.
  expect(next.replace(/<div class="amount"><span>Before round-off<\/span><span>[^<]+<\/span><\/div>/, "")).toBe(
    original
  );
  const hydrated = mapNormalizedBill(
    { id: bill.id, raw_data: { ...bill, receiptPricingDisclosureVersion: 1 } } as unknown as Parameters<
      typeof mapNormalizedBill
    >[0],
    { lines: [], lineDiscounts: [] }
  );
  expect(hydrated.receiptPricingDisclosureVersion).toBe(1);
});

it("keeps displayed before-round plus round-off equal to final total at half-paise boundaries", () => {
  expect(displayedPaise(10.075)).toBe(1008);
  expect(displayedPaise(-10.075)).toBe(-1008);
  expect(billPriceDisclosure(1, 0.125)).toEqual({ totalPaise: 100, beforeRoundPaise: 88, roundOffPaise: 12 });
  const html = receiptCopies(
    venue,
    { ...bill, total: 1, roundOffAmount: 0.125, amountDue: 1, receiptPricingDisclosureVersion: 1 },
    [],
    []
  )[0].html;
  expect(html).toContain("Rs 0.88");
  expect(html).toContain("Rs 0.12");
});

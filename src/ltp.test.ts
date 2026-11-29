import { describe, expect, it } from "vitest";
import { applyLtpWinDiscounts, isLtpOutcome, requiresLtpResult, LTP_WIN_REASON } from "./ltp";
import { buildBillPreview } from "./utils";
import type { DraftBillLine, Session } from "./types";

const source = (id: string, outcome: Session["ltpOutcome"], playMode: Session["playMode"] = "solo") =>
  ({ id, ltpOutcome: outcome, playMode, ltpEligible: true });
const lines: DraftBillLine[] = [
  { id: "line-session-a", type: "session_charge", description: "First game", quantity: 1, unitPrice: 100 },
  { id: "line-session-b", type: "session_charge", description: "Second game", quantity: 1, unitPrice: 50 },
  { id: "line-item-food", type: "inventory_item", description: "Food", quantity: 2, unitPrice: 30 }
];
describe("explicit LTP result and carried billing", () => {
  it("requires an explicit valid decision only for solo LTP", () => {
    expect(requiresLtpResult(source("a", undefined))).toBe(true);
    expect(requiresLtpResult(source("a", undefined, "group"))).toBe(false);
    expect(requiresLtpResult({ ltpEligible: false, playMode: "solo" })).toBe(false);
    for (const value of [undefined, null, "", "draw", true]) expect(isLtpOutcome(value)).toBe(false);
    expect(isLtpOutcome("won")).toBe(true); expect(isLtpOutcome("lost")).toBe(true);
  });
  it("waives a carried winner while preserving a losing continuation and consumables", () => {
    const discounts = applyLtpWinDiscounts(lines, {}, [source("a", "won"), source("b", "lost")]);
    expect(buildBillPreview(lines, discounts, undefined, false).total).toBe(110);
    expect(discounts).toEqual({ "line-session-a": { type: "amount", value: 100, reason: LTP_WIN_REASON } });
  });
  it("waives each winning source once on a consumables tab, without mutating manual discounts", () => {
    const manual = { "line-item-food": { type: "amount" as const, value: 10, reason: "Offer" } };
    const discounts = applyLtpWinDiscounts(lines, manual, [source("a", "won"), source("b", "won"), source("a", "won")]);
    expect(buildBillPreview(lines, discounts, undefined, false).total).toBe(50);
    expect(manual).toEqual({ "line-item-food": { type: "amount", value: 10, reason: "Offer" } });
  });
  it("never invents a waiver for unresolved, group or unselected sources", () => {
    expect(applyLtpWinDiscounts(lines, {}, [source("a", undefined), source("b", "won", "group")])).toEqual({});
    expect(applyLtpWinDiscounts(lines, {}, [source("not-selected", "won")])).toEqual({});
  });
});

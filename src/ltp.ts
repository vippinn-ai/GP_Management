import type { DraftBillLine, DraftLineDiscountMap, LtpOutcome, Session } from "./types";

export const LTP_WIN_REASON = "LTP win - game charge waived";

export function requiresLtpResult(session: Pick<Session, "ltpEligible" | "playMode">): boolean {
  return session.ltpEligible === true && session.playMode === "solo";
}

export function isLtpOutcome(value: unknown): value is LtpOutcome {
  return value === "won" || value === "lost";
}

/** Apply only each winning source's game waiver; never its consumable lines. */
export function applyLtpWinDiscounts(
  lines: DraftBillLine[],
  discounts: DraftLineDiscountMap,
  sessions: Pick<Session, "id" | "ltpEligible" | "playMode" | "ltpOutcome">[]
): DraftLineDiscountMap {
  const result = { ...discounts };
  for (const session of sessions) {
    if (!requiresLtpResult(session) || session.ltpOutcome !== "won") continue;
    const line = lines.find((entry) => entry.id === `line-session-${session.id}` && entry.type === "session_charge");
    if (line) result[line.id] = { type: "amount", value: line.quantity * line.unitPrice, reason: LTP_WIN_REASON };
  }
  return result;
}

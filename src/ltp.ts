import type { CheckoutState, DraftBillLine, DraftLineDiscountMap, LtpOutcome, Session } from "./types";

export const LTP_WIN_REASON = "LTP win - game charge waived";

export function requiresLtpResult(session: Pick<Session, "ltpEligible" | "playMode">): boolean {
  return session.ltpEligible === true && session.playMode === "solo";
}

export function isLtpOutcome(value: unknown): value is LtpOutcome {
  return value === "won" || value === "lost";
}

// Saved results take precedence over drafts, including after a session refresh.
export function checkoutLtpOutcome(session: Session, checkout: CheckoutState): LtpOutcome | undefined {
  if (!requiresLtpResult(session)) return undefined;
  if (isLtpOutcome(session.ltpOutcome)) return session.ltpOutcome;
  return session.id === checkout.sessionId ? checkout.ltpOutcome : checkout.hoppedLtpOutcomes?.[session.id];
}

// Resolve the same selected games for preview, validation and final billing.
export function checkoutLtpSources(checkout: CheckoutState, sessions: Session[]) {
  const ids = checkout.mode === "session" && checkout.sessionId ? [checkout.sessionId] : [];
  return [...ids, ...(checkout.hoppedSessionIds ?? [])].flatMap(id => {
    const source = sessions.find(session => session.id === id);
    if (!source || !requiresLtpResult(source)) return [];
    return [{ ...source, saved: isLtpOutcome(source.ltpOutcome), ltpOutcome: checkoutLtpOutcome(source, checkout) }];
  });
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

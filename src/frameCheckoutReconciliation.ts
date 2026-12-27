import { billPriceDisclosure, displayedPaise } from "./billPriceDisclosure";
import type { DraftBillLine, Session } from "./types";
import type { sectionCheckout } from "./sectionPricing";
import { allocateFrames, tryAllocateFrames } from "./frameSettlement";

interface SourceComparison {
  id: string;
  label: string;
  unavailable?: string;
  calculatedPaise?: number;
  settlePaise?: number;
  gamingPaise?: number;
  gameTotal?: number;
  gamingDifferencePaise?: number;
  playerRoundingPaise?: number;
  measuredMinutes?: number;
  allocatedMinutes?: number;
  uncoveredMinutes?: number;
  hasFrameEvidence?: boolean;
  lineDiscountPaise?: number;
  pending?: boolean;
  allocations?: ReturnType<typeof allocateFrames>;
}

// Display-only arithmetic. Never pass these allocations into a financial command.
export function reconcileCheckoutFrames(
  sessions: readonly Session[],
  sourceSessionIds: readonly string[],
  lines: readonly DraftBillLine[],
  priced: ReturnType<typeof sectionCheckout>
) {
  const paise = displayedPaise;
  const sourceIds = [
    ...new Set([...sourceSessionIds, ...lines.flatMap((line) => (line.linkedSessionId ? [line.linkedSessionId] : []))])
  ];
  const missingLink = lines.some(
    (line) => (line.type === "session_charge" || line.type === "combo_detail") && !line.linkedSessionId
  );
  const sources = sourceIds.flatMap<SourceComparison>((id) => {
    const session = sessions.find((row) => row.id === id);
    if (!session)
      return [
        {
          id,
          label: id,
          unavailable: "Frame history unavailable for this linked session.",
          calculatedPaise: undefined,
          settlePaise: undefined
        }
      ];
    if (!session.frameState) return [];
    const allocations = tryAllocateFrames(session.frameState.frames);
    if (!allocations)
      return [
        {
          id,
          label: session.stationNameSnapshot,
          hasFrameEvidence: true,
          unavailable:
            "Frame amounts are invalid or exceed safe calculation limits. Player reconciliation is unavailable; the venue bill remains unchanged."
        }
      ];
    const calculatedPaise = allocations.reduce((sum, row) => sum + row.calculatedPaise, 0);
    const settlePaise = allocations.reduce((sum, row) => sum + row.settleRupees * 100, 0);
    const matched = lines.filter((line) => line.linkedSessionId === id);
    const gameLines = matched.filter((line) => line.type === "session_charge");
    // A game package includes time and may include food. Its package price is not
    // an authoritative price for the frame's exact minutes; do not invent a split.
    const packageIds = new Set(
      session.comboApplications?.filter((combo) => combo.applicationKind !== "consumables").map((combo) => combo.id)
    );
    const hasGamePackage = matched.some(
      (line) =>
        (line.type === "combo_package" && packageIds.has(line.comboApplicationId ?? "")) ||
        (line.type === "combo_detail" && (line.billedMinutes ?? 0) > 0)
    );
    const unavailable = hasGamePackage
      ? "Gaming comparison unavailable for game packages; the package charge remains on the venue bill."
      : !gameLines.length
        ? "Gaming comparison unavailable: no corresponding session-linked game charge."
        : undefined;
    const gameTotal = unavailable
      ? undefined
      : gameLines.reduce(
          (sum, line) => sum + (priced.processedLines.find((row) => row.id === line.id)?.total ?? NaN),
          0
        );
    const gamingPaise = gameTotal === undefined || !Number.isFinite(gameTotal) ? undefined : paise(gameTotal);
    const measuredMinutes = allocations.reduce((sum, row) => sum + row.frame.measuredMinutes, 0);
    const allocatedMinutes = allocations.reduce((sum, row) => sum + row.frame.durationMinutes, 0);
    const billedMinutes =
      !hasGamePackage && gameLines.every((line) => line.billedMinutes !== undefined)
        ? gameLines.reduce((sum, line) => sum + (line.activeMinutes ?? line.billedMinutes!), 0)
        : undefined;
    const lineDiscountPaise = paise(
      gameLines.reduce(
        (sum, line) => sum + (priced.processedLines.find((row) => row.id === line.id)?.discountAmount ?? 0),
        0
      )
    );
    return [
      {
        id,
        label: session.stationNameSnapshot + (session.customerName ? " · " + session.customerName : ""),
        calculatedPaise,
        settlePaise,
        gamingPaise,
        gameTotal,
        unavailable,
        allocations,
        gamingDifferencePaise: gamingPaise === undefined ? undefined : gamingPaise - calculatedPaise,
        playerRoundingPaise: settlePaise - calculatedPaise,
        measuredMinutes,
        allocatedMinutes,
        uncoveredMinutes: billedMinutes === undefined ? undefined : Math.max(0, billedMinutes - measuredMinutes),
        lineDiscountPaise,
        pending: !!session.frameState.pending
      }
    ];
  });
  const calculatedPaise = sources.reduce((sum, row) => sum + (row.calculatedPaise ?? 0), 0);
  const settlePaise = sources.reduce((sum, row) => sum + (row.settlePaise ?? 0), 0);
  const { totalPaise, beforeRoundPaise, roundOffPaise } = billPriceDisclosure(priced.total, priced.roundOffAmount);
  const comparisonComplete = !missingLink && sources.every((row) => row.gamingPaise !== undefined);
  const gamingPaise = comparisonComplete ? sources.reduce((sum, row) => sum + (row.gamingPaise ?? 0), 0) : undefined;
  return {
    sources,
    hasFrameEvidence: sources.some((row) => row.hasFrameEvidence || row.allocations !== undefined),
    missingLink,
    calculatedPaise,
    settlePaise,
    beforeRoundPaise,
    totalPaise,
    roundOffPaise,
    sharedDiscountPaise: paise(priced.sectionAmount + priced.wholeAmount),
    gamingPaise,
    otherComponentsPaise: gamingPaise === undefined ? undefined : beforeRoundPaise - gamingPaise,
    remainderPaise: totalPaise - settlePaise,
    incomplete: missingLink || sources.some((row) => row.calculatedPaise === undefined)
  };
}

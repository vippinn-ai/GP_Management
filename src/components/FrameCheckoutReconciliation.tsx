import type { DraftBillLine, Session } from "../types";
import type { sectionCheckout } from "../sectionPricing";
import { reconcileCheckoutFrames } from "../frameCheckoutReconciliation";
import { currency } from "../utils";

const money = (paise: number) => currency(paise / 100);
const signed = (paise: number) => (paise > 0 ? "+" : paise < 0 ? "−" : "") + money(Math.abs(paise));
const minutes = (value: number) => Number(value.toFixed(6));
export function FrameCheckoutReconciliation({
  sessions,
  sourceSessionIds,
  lines,
  priced
}: {
  sessions: readonly Session[];
  sourceSessionIds: readonly string[];
  lines: readonly DraftBillLine[];
  priced: ReturnType<typeof sectionCheckout>;
}) {
  const model = reconcileCheckoutFrames(sessions, sourceSessionIds, lines, priced);
  if (!model.hasFrameEvidence) return null;
  return (
    <section className="panel" aria-label="Frame settlement reconciliation">
      <h3>Frame settlement reconciliation</h3>
      <p>
        Player allocations are informational. The venue bill below is authoritative; this does not record a player
        payment or due.
      </p>
      {model.missingLink && (
        <p role="status">Some gaming lines have no session link. Their frame comparison is unavailable.</p>
      )}
      {model.sources.map((source) => (
        <div key={source.id}>
          <h4>{source.label}</h4>
          {source.calculatedPaise !== undefined && (
            <dl className="checkout-summary">
              <div>
                <dt>Calculated frames</dt>
                <dd>{money(source.calculatedPaise)}</dd>
              </div>
              <div>
                <dt>Players settle</dt>
                <dd>{money(source.settlePaise!)}</dd>
              </div>
              {source.gamingPaise !== undefined && (
                <>
                  <div>
                    <dt>Venue gaming charge</dt>
                    <dd>{money(source.gamingPaise)}</dd>
                  </div>
                  <div>
                    <dt>Gaming minus frames</dt>
                    <dd>{signed(source.gamingDifferencePaise!)}</dd>
                  </div>
                </>
              )}
              {source.playerRoundingPaise !== undefined && (
                <div>
                  <dt>Player rounding</dt>
                  <dd>{signed(source.playerRoundingPaise!)}</dd>
                </div>
              )}
            </dl>
          )}
          {source.allocations && source.allocations.length > 0 && (
            <details>
              <summary>Per-frame player amounts</summary>
              <table>
                <thead>
                  <tr>
                    <th>Player</th>
                    <th>Calculated</th>
                    <th>Settle</th>
                  </tr>
                </thead>
                <tbody>
                  {source.allocations.map((row) => (
                    <tr key={row.frame.id}>
                      <td>{row.frame.loser}</td>
                      <td>{money(row.calculatedPaise)}</td>
                      <td>{money(row.settleRupees * 100)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          {source.unavailable && <p role="status">{source.unavailable}</p>}
          {source.allocatedMinutes !== undefined && (
            <p>
              Saved frame time: {minutes(source.allocatedMinutes!)} min. Measured frame time:{" "}
              {minutes(source.measuredMinutes!)} min.
              {source.uncoveredMinutes !== undefined && (
                <> Play outside saved frames: {minutes(source.uncoveredMinutes)} min.</>
              )}
              {Math.abs(source.allocatedMinutes! - source.measuredMinutes!) > 0.000001 && (
                <> Staff-adjusted frame time differs from measured time.</>
              )}
            </p>
          )}
          {source.lineDiscountPaise !== undefined && source.lineDiscountPaise! > 0 && (
            <p>
              Gaming line discounts: {money(source.lineDiscountPaise!)}. The gaming comparison includes these discounts.
            </p>
          )}
          {source.gameTotal !== undefined &&
            source.gameTotal !== undefined &&
            source.gamingPaise !== undefined &&
            Math.abs(source.gameTotal - source.gamingPaise / 100) > 0.0000001 && (
              <p>
                Meter precision before currency display: ₹{source.gameTotal.toFixed(6)}. Frame amounts were saved to
                paise; bill pricing keeps its existing precision.
              </p>
            )}
          {source.pending && <p role="status">An unfinished frame is excluded from these player allocations.</p>}
        </div>
      ))}
      <dl className="checkout-summary">
        <div>
          <dt>All calculated frames</dt>
          <dd>{money(model.calculatedPaise)}</dd>
        </div>
        <div>
          <dt>All player allocations</dt>
          <dd>{money(model.settlePaise)}</dd>
        </div>
        {model.otherComponentsPaise !== undefined && (
          <div>
            <dt>Other bill components and shared discounts</dt>
            <dd>{signed(model.otherComponentsPaise)}</dd>
          </div>
        )}
        <div>
          <dt>Before bill round-off</dt>
          <dd>{money(model.beforeRoundPaise)}</dd>
        </div>
        <div>
          <dt>Bill round-off</dt>
          <dd>{signed(model.roundOffPaise)}</dd>
        </div>
        <div>
          <dt>Authoritative bill total</dt>
          <dd>{money(model.totalPaise)}</dd>
        </div>
        <div>
          <dt>{model.incomplete ? "Bill minus known player allocations" : "Bill minus player allocations"}</dt>
          <dd>{signed(model.remainderPaise)}</dd>
        </div>
      </dl>
      {model.sharedDiscountPaise > 0 && (
        <p>
          Shared section/bill discounts: {money(model.sharedDiscountPaise)}. The session gaming comparison is before
          these shared discounts; they are included in the remaining bill components.
        </p>
      )}
      {model.incomplete && (
        <p>
          Some frame history is unavailable. Known allocations are shown without assuming missing allocations are zero.
        </p>
      )}
      <p>
        {model.remainderPaise < 0
          ? "Players have allocated more than the venue bill. This is not a refund, debt or negative holder charge."
          : "A positive difference is an arithmetic remainder, not a recorded payment or debt."}{" "}
        Previous dues, tender and change are separate from this bill price.
      </p>
    </section>
  );
}

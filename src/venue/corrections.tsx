import { useState } from "react";
import { money, paise, type State, type Tab } from "./client";

type Run = (action: string, data: Record<string, unknown>) => Promise<boolean>;

export function PriceAdjustment({ tab, run }: { tab: Tab; run: Run }) {
  const adjustment = tab.priceAdjustment;
  const [kind, setKind] = useState(adjustment?.type ?? "amount");
  const [error, setError] = useState("");
  const targets = tab.lines.filter((line) => line.gameSource);
  return (
    <details>
      <summary>Discount and rounding</summary>
      <form
        key={JSON.stringify(adjustment)}
        onSubmit={async (event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          try {
            const value = paise(String(f.get("value")));
            if (kind === "percentage" && value > 10000) throw Error("Percentage must be 100 or less.");
            if (
              await run("discount", {
                tabId: tab.id,
                revision: tab.revision,
                type: kind,
                value,
                targetLine: f.get("target") || null,
                roundOff: f.has("round"),
                reason: f.get("reason")
              })
            )
              setError("");
          } catch (err) {
            setError(String(err));
          }
        }}
      >
        <label>
          Discount method
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="amount">Fixed amount</option>
            <option value="percentage">Percentage</option>
          </select>
        </label>
        <label>
          {kind === "amount" ? "Discount amount (₹)" : "Discount percentage"}
          <input
            name="value"
            type="number"
            min="0"
            max={kind === "percentage" ? 100 : undefined}
            step=".01"
            required
            defaultValue={(adjustment?.value ?? 0) / 100}
          />
        </label>
        <label>
          Apply discount to
          <select name="target" defaultValue={adjustment?.targetLine ?? ""}>
            <option value="">Whole tab</option>
            {targets.map((line) => (
              <option key={line.gameSource} value={line.gameSource}>
                {line.description}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          <input name="round" type="checkbox" defaultChecked={adjustment?.roundOff} />
          Round final total to nearest rupee
        </label>
        <label>
          Price adjustment reason
          <input name="reason" required defaultValue={adjustment?.reason} />
        </label>
        <button>Apply price adjustment</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}

export function BillCorrection({ state, run }: { state: State; run: Run }) {
  const [billId, setBillId] = useState("");
  const [action, setAction] = useState("void_bill");
  const [targetId, setTargetId] = useState("");
  const issued = state.bills.filter((b) => !["replaced", "voided"].includes(b.status));
  const bill = issued.find((b) => b.id === billId);
  const candidates = state.tabs.filter(
    (t) => t.status === "open" && t.customerKey && t.customerKey === bill?.customerKey && t.totalPaise > 0
  );
  const target = candidates.find((t) => t.id === targetId);
  const replacing = action === "replace_bill";
  return (
    <details>
      <summary>Correct an issued bill</summary>
      <form
        key={billId + action}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!bill || (replacing && !target)) return;
          const f = new FormData(e.currentTarget);
          if (
            await run(action, {
              billId,
              reason: f.get("reason"),
              returnStock: f.get("stock") === "return",
              ...(replacing && target ? { tabId: target.id, revision: target.revision } : {})
            })
          ) {
            setBillId("");
            setTargetId("");
          }
        }}
      >
        <label>
          Bill to correct
          <select
            value={billId}
            onChange={(e) => {
              setBillId(e.target.value);
              setTargetId("");
            }}
            required
          >
            <option value="">Choose bill</option>
            {issued.map((b) => (
              <option key={b.id} value={b.id}>
                {b.number} · {b.customer} · {money(b.totalPaise)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Correction type
          <select
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setTargetId("");
            }}
          >
            <option value="void_bill">Void bill</option>
            <option value="replace_bill">Replace with corrected tab</option>
          </select>
        </label>
        {bill && (
          <p>
            Amount paid {money(bill.paidPaise)} · Balance {money(bill.duePaise)}
          </p>
        )}
        {bill && replacing && (
          <>
            <label>
              Replacement tab
              <select required value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                <option value="">Choose corrected open tab</option>
                {candidates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.customer} · {t.table} · {money(t.totalPaise)}
                  </option>
                ))}
              </select>
            </label>
            <p>
              {candidates.length
                ? "Existing payments transfer to the replacement bill."
                : "Prepare an open tab with corrected charges under the same customer account."}
            </p>
          </>
        )}
        {bill && !replacing && bill.paidPaise > 0 && (
          <p>Record and verify the payment reversal before voiding this bill.</p>
        )}
        <label>
          Original goods
          <select name="stock" required defaultValue="">
            <option value="">Choose inventory treatment</option>
            <option value="return">Return all original goods to stock</option>
            <option value="retain">Keep original goods out of stock</option>
          </select>
        </label>
        <label>
          Bill correction reason
          <input name="reason" required />
        </label>
        <button disabled={!bill || (replacing ? !target : bill.paidPaise > 0)}>
          {replacing ? "Replace issued bill" : "Void issued bill"}
        </button>
      </form>
    </details>
  );
}

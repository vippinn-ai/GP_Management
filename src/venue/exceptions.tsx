import { useState } from "react";
import { money, type Payment } from "./client";

type Run = (action: string, payload: Record<string, unknown>) => Promise<boolean>;
const labels = {
  no_capture: "Merchant confirmed no capture",
  returned: "Merchant confirmed money returned",
  matched_payment: "Match an existing venue payment"
};
type Outcome = keyof typeof labels;

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function Case({ item, payments, run }: { item: Record<string, unknown>; payments: Payment[]; run: Run }) {
  const [outcome, setOutcome] = useState<Outcome | "">("");
  const [saving, setSaving] = useState(false);
  const resolution = object(item.resolution);
  const candidates = payments.filter(
    (p) =>
      p.tender === item.tender && p.amountPaise === item.amountPaise && p.reference && p.reference === item.reference
  );
  const fields = [
    ["Merchant", item.merchant],
    [
      "Amount",
      typeof item.amountPaise === "number"
        ? item.currency === "INR"
          ? money(item.amountPaise)
          : String(item.amountPaise) + " minor units " + text(item.currency)
        : ""
    ],
    ["Tender", item.tender],
    ["Provider status", item.providerStatus],
    ["Transaction reference", item.reference],
    ["Request", item.intentId],
    ["Event", item.eventId],
    ["Bill", item.billId],
    ["Tab", item.tabId],
    ["Raised", item.raisedAt]
  ];
  return (
    <details>
      <summary>
        {text(item.reason) || "Payment exception"} · {item.resolution ? "Resolved" : "Open"} · {text(item.caseId)}
      </summary>
      <dl>
        {fields.map(
          ([label, value]) =>
            text(value) && (
              <div key={text(label)}>
                <dt>{text(label)}</dt>
                <dd>{text(value)}</dd>
              </div>
            )
        )}
      </dl>
      {item.resolution ? (
        <p>
          {labels[text(resolution.disposition) as Outcome]} · {text(resolution.actor)} · {text(resolution.till)} ·{" "}
          {text(resolution.at)}
          <br />
          Evidence {text(resolution.evidenceReference)} · {text(resolution.reason)} {text(resolution.paymentId)}
        </p>
      ) : item.eventId && item.caseId ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (saving || !outcome) return;
            const form = new FormData(e.currentTarget);
            setSaving(true);
            try {
              await run("payment_resolve", {
                caseId: item.caseId,
                disposition: outcome,
                evidenceReference: form.get("evidence"),
                reason: form.get("reason"),
                ...(outcome === "matched_payment" ? { paymentId: form.get("payment") } : {})
              });
            } finally {
              setSaving(false);
            }
          }}
        >
          <label>
            Verified outcome
            <select required value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}>
              <option value="">Select outcome</option>
              {Object.entries(labels).map(([key, label]) => (
                <option
                  key={key}
                  value={key}
                  disabled={key === "matched_payment" && (item.providerStatus !== "approved" || !candidates.length)}
                >
                  {label}
                </option>
              ))}
            </select>
          </label>
          {outcome === "matched_payment" && (
            <label>
              Venue payment
              <select name="payment" required defaultValue="">
                <option value="">Select payment</option>
                {candidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} · {money(p.amountPaise)} · {p.createdAt}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Merchant evidence reference
            <input required maxLength={160} name="evidence" />
          </label>
          <label>
            Reconciliation reason
            <input required maxLength={500} name="reason" />
          </label>
          <button disabled={saving}>Record reconciliation</button>
        </form>
      ) : null}
    </details>
  );
}

export function PaymentExceptions({ records, payments, run }: { records: unknown[]; payments: Payment[]; run: Run }) {
  const cases = records.map(object);
  return (
    <details>
      <summary>Payment exceptions ({cases.filter((c) => !c.resolution).length} open)</summary>
      {cases.map((item, i) => (
        <Case key={text(item.caseId) || i} item={item} payments={payments} run={run} />
      ))}
    </details>
  );
}

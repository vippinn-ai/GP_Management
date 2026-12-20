import type { BillPaymentMode, CollectionMode, SettlementDraft } from "../types";
import { useState } from "react";
import { currency } from "../utils";

export function focusPaymentField(id: string) {
  requestAnimationFrame(() => {
    const field = document.getElementById(id);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "center" });
  });
}

export function PaymentMethod({ id, label, value, error, allowDeferred, onChange }: {
  id: string;
  label: string;
  value: BillPaymentMode | "";
  error?: string | null;
  allowDeferred?: boolean;
  onChange: (mode: BillPaymentMode | "") => void;
}) {
  return <div>
    <label htmlFor={id}>{label}</label>
    <select id={id} value={value} aria-required="true" aria-invalid={!!error}
      aria-describedby={error ? id + "-error" : undefined}
      onChange={e => onChange(e.target.value as BillPaymentMode | "")}>
      <option value="">Choose a payment method</option>
      <option value="cash">Cash</option>
      <option value="upi">UPI</option>
      <option value="split">Split (Cash + UPI)</option>
      {allowDeferred && <option value="deferred">Pay Later</option>}
    </select>
    {error && <div className="error-text" role="alert" id={id + "-error"}>{error}</div>}
  </div>;
}

// Preserve malformed pasted input for correction. Never turn a negative amount
// into a positive payment by stripping its sign.
export function PaymentAmount({ id, value, error, onValueChange }: {
  id: string;
  value: number;
  error?: string | null;
  onValueChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  return <>
    <input id={id} type="text" inputMode="decimal" value={editing || !Number.isFinite(value) ? text ?? "" : String(value)}
      aria-invalid={!!error} aria-describedby={error ? id + "-error" : undefined}
      onFocus={() => {
        setEditing(true);
        if (Number.isFinite(value)) setText(value === 0 ? "" : String(value));
      }}
      onBlur={() => setEditing(false)}
      onChange={event => {
        const raw = event.target.value;
        setText(raw);
        const amount = raw.trim().replace(",", ".");
        onValueChange(!amount ? 0 : /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(amount) ? Number(amount) : NaN);
      }} />
    {error && <span className="error-text" role="alert" id={id + "-error"}>{error}</span>}
  </>;
}

export function settlementField(id: string, draft?: SettlementDraft) {
  if (!draft?.paymentMode) return id;
  if (draft.paymentMode === "split") {
    if (!((draft.splitTotal ?? 0) > 0)) return id + "-total";
    return id + (draft.cashAmount > 0 && !(draft.upiAmount > 0) ? "-upi" : "-cash");
  }
  return id + "-" + draft.paymentMode;
}

export function SettlementFields<T extends SettlementDraft>({ id, draft, due, error, onChange, previous = false }: {
  id: string;
  draft: T;
  due: number;
  error?: string | null;
  onChange: (draft: T) => void;
  previous?: boolean;
}) {
  const mode = draft.paymentMode;
  const field = settlementField(id, draft);
  const inputProps = (suffix: string) => ({
    id: id + suffix, error: field === id + suffix ? error : null
  });
  return <>
    <PaymentMethod id={id} label={previous ? "Previous Dues Payment" : "Payment Mode"}
      value={mode} error={field === id ? error : null} onChange={value => onChange({
        ...draft, paymentMode: value as CollectionMode,
        cashAmount: previous && value === "cash" ? due : 0,
        upiAmount: previous && value === "upi" ? due : 0,
        splitTotal: value === "split" ? due : undefined
      })} />
    {mode === "split" && <label><span>Amount to Collect</span>
      <PaymentAmount {...inputProps("-total")} value={draft.splitTotal ?? 0}
        onValueChange={splitTotal => onChange({ ...draft, splitTotal })} />
    </label>}
    {(mode === "cash" || mode === "split") && <label><span>Cash Amount</span>
      <PaymentAmount {...inputProps("-cash")} value={draft.cashAmount}
        onValueChange={cashAmount => onChange({ ...draft, cashAmount })} />
    </label>}
    {(mode === "upi" || mode === "split") && <label><span>UPI Amount</span>
      <PaymentAmount {...inputProps("-upi")} value={draft.upiAmount}
        onValueChange={upiAmount => onChange({ ...draft, upiAmount })} />
    </label>}
    {mode && mode !== "split" && <div className="field-span-full">
      <button className="ghost-button" type="button" onClick={() => onChange({
        ...draft, cashAmount: mode === "cash" ? due : 0, upiAmount: mode === "upi" ? due : 0
      })}>{previous ? "Collect Selected Due" : "Pay Full Amount"} ({currency(due)})</button>
    </div>}
  </>;
}

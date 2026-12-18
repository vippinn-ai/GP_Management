import { useRef, useState } from "react";
import type { ComboPackage, SellableInventoryOption } from "../types";
import { currency, resolveComboChoiceSelections, resolveComboFixedSelections } from "../utils";

interface Props {
  initialCombo?: ComboPackage;
  onDismiss?: () => void;
  combos: ComboPackage[];
  options: SellableInventoryOption[];
  disabled: boolean;
  available: (id: string) => number;
  apply: (combo: ComboPackage, choices: Record<string, string[]>) => Promise<string | undefined>;
}

const identity = (c: ComboPackage) => JSON.stringify([c.id, c.definitionRevision, c.updatedAt]);

export function SessionFoodComboPicker({ combos, options, disabled, available, apply, initialCombo, onDismiss }: Props) {
  const [open, setOpen] = useState(Boolean(initialCombo));
  const [selected, setSelected] = useState(initialCombo ? identity(initialCombo) : "");
  const dismiss = () => {
    setOpen(false);
    onDismiss?.();
  };
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const combo = combos.find(c => identity(c) === selected);
  const fixed = combo && resolveComboFixedSelections(combo, options);
  const groups = combo && resolveComboChoiceSelections(combo, options, choices);
  const needed = new Map<string, number>();
  for (const selection of [...(fixed ?? []), ...(groups ?? []).flatMap(g => g.selections ?? [])]) {
    const id = selection.inventoryItemId;
    needed.set(id, (needed.get(id) ?? 0) + selection.quantity * selection.stockUnitsPerSale);
  }
  const shortage = [...needed].some(([id, count]) => available(id) < count);
  if (!open) return <button type="button" className="secondary-button" disabled={disabled || !combos.length}
    onClick={() => { setOpen(true); setSelected(""); setChoices({}); setError(""); }}>Add food/drink combo</button>;
  return <form className="form-grid" onSubmit={async event => {
    event.preventDefault();
    if (inFlight.current || disabled || !combo || !fixed || !groups || shortage) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const failure = await apply(combo, choices);
      if (failure) setError(failure);
      else dismiss();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to apply combo.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }}>
    <label>Food/drink combo<select disabled={busy} value={combo ? selected : ""} onChange={event => {
      setSelected(event.target.value); setChoices({}); setError("");
    }}>
      <option value="">Choose combo</option>
      {combos.map(c => <option key={c.id} value={identity(c)}>{c.name} · {currency(c.price)}</option>)}
    </select></label>
    {combo?.fixedItems.map(item => <span key={item.sellableOptionId}>
      {item.quantity} × {options.find(option => option.id === item.sellableOptionId)?.name ?? "Unavailable item"}
    </span>)}
    {combo?.choiceGroups.flatMap(group => Array.from({ length: group.requiredQuantity }, (_, i) =>
      <label key={group.id + "/" + i}>{group.label}{group.requiredQuantity > 1 ? " " + (i + 1) : ""}
        <select disabled={busy} value={choices[group.id]?.[i] ?? ""} onChange={event => {
          const next = [...(choices[group.id] ?? [])];
          next[i] = event.target.value;
          setChoices({ ...choices, [group.id]: next }); setError("");
        }}>
          <option value="">Choose option</option>
          {options.filter(option => group.optionIds.includes(option.id)).map(option =>
            <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>))}
    {shortage && <span role="status">Insufficient stock for these selections.</span>}
    {error && <span role="alert">{error}</span>}
    <button type="submit" className="primary-button" disabled={busy || disabled || !groups || !fixed || shortage}>Apply combo</button>
    <button type="button" className="ghost-button" disabled={busy} onClick={dismiss}>Cancel</button>
  </form>;
}

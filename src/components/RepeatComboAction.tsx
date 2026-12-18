import { useState } from "react";
import type { ComboPackage, SellableInventoryOption, SessionComboApplication } from "../types";
import { currency, repeatComboChoices, resolveComboChoiceSelections, resolveComboFixedSelections } from "../utils";

export function RepeatComboAction(props: {
  combo?: ComboPackage;
  previous: SessionComboApplication;
  options: SellableInventoryOption[];
  onRepeat: (choices: Record<string, string[]>) => boolean | Promise<boolean> | undefined;
}) {
  const [choices, setChoices] = useState<Record<string, string[]> | null>(null);
  const { combo, options } = props;
  if (!choices || !combo) {
    return <button className="secondary-button" type="button" onClick={() => {
      const previousChoices = repeatComboChoices(props.previous);
      if (combo && resolveComboFixedSelections(combo, options) && !resolveComboChoiceSelections(combo, options, previousChoices)) {
        const validOptions = new Set(options.map(option => option.id));
        setChoices(Object.fromEntries(combo.choiceGroups.map(group => [group.id,
          (previousChoices[group.id] ?? []).filter(id => group.optionIds.includes(id) && validOptions.has(id)).slice(0, group.requiredQuantity)])));
      } else {
        props.onRepeat(previousChoices);
      }
    }}>Repeat Combo</button>;
  }
  return <div className="field-span-full form-grid" role="group" aria-label="Repeat combo choices">
    <strong className="field-span-full">{combo.name} · {currency(combo.price)} · {combo.includedMinutes} min</strong>
    {combo.choiceGroups.flatMap(group => Array.from({ length: group.requiredQuantity }, (_, index) => (
      <label key={group.id + "-" + index}>
        <span>{group.requiredQuantity > 1 ? group.label + " " + (index + 1) : group.label}</span>
        <select value={choices[group.id]?.[index] ?? ""} onChange={event => {
          const next = [...(choices[group.id] ?? [])];
          next[index] = event.target.value;
          setChoices({ ...choices, [group.id]: next });
        }}>
          <option value="">Select option</option>
          {options.filter(option => group.optionIds.includes(option.id)).map(option =>
            <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>
    )))}
    <div className="button-row field-span-full">
      <button className="secondary-button" type="button" onClick={() => setChoices(null)}>Cancel</button>
      <button className="primary-button" type="button" disabled={!resolveComboChoiceSelections(combo, options, choices)}
        onClick={async () => {
          const result = props.onRepeat(choices);
          const committed = result instanceof Promise ? await result : result;
          if (committed) setChoices(null);
        }}>Confirm Repeat</button>
    </div>
  </div>;
}

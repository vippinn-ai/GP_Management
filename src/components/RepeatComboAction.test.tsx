import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComboPackage, InventoryItem, SessionComboApplication } from "../types";
import { buildComboApplication, getSellableInventoryOptions } from "../utils";
import { RepeatComboAction } from "./RepeatComboAction";

const water: InventoryItem = { id: "water", name: "Water", category: "Drinks", price: 5,
  stockQty: 10, lowStockThreshold: 1, unit: "piece", isReusable: false, active: true };
const options = getSellableInventoryOptions([water, { ...water, id: "tea", name: "Tea" }]);
const first: ComboPackage = { id: "combo", definitionRevision: 1, name: "Game + drink", price: 20,
  type: "game", active: true, stationIds: ["station"], includedMinutes: 30, fixedItems: [],
  choiceGroups: [{ id: "drinks", label: "Drink", optionIds: ["water"], requiredQuantity: 1 }],
  createdAt: "", updatedAt: "" };
const previous = buildComboApplication(first, options, { drinks: ["water"] })!;

describe("repeating a game combo", () => {
  it("submits valid previous choices in one click", () => {
    const repeat = vi.fn(() => true);
    render(<RepeatComboAction combo={first} previous={previous} options={options} onRepeat={repeat} />);
    fireEvent.click(screen.getByRole("button", { name: "Repeat Combo" }));
    expect(repeat).toHaveBeenCalledWith({ drinks: ["water"] });
    expect(screen.queryByRole("group", { name: "Repeat combo choices" })).not.toBeInTheDocument();
  });

  it("retains valid choices, collects new required selections, and snapshots only the repeat at the new terms", () => {
    const current = { ...first, definitionRevision: 2, price: 35, includedMinutes: 45,
      choiceGroups: [{ ...first.choiceGroups[0], optionIds: ["water", "tea"], requiredQuantity: 2 }] };
    const history: SessionComboApplication[] = [previous];
    const original = structuredClone(previous);
    render(<RepeatComboAction combo={current} previous={previous} options={options} onRepeat={choices => {
      history.push(buildComboApplication(current, options, choices)!);
      return true;
    }} />);
    fireEvent.click(screen.getByRole("button", { name: "Repeat Combo" }));
    expect(screen.getByLabelText("Drink 1")).toHaveValue("water");
    const confirm = screen.getByRole("button", { name: "Confirm Repeat" });
    expect(confirm).toBeDisabled();
    expect(history).toEqual([original]);
    fireEvent.change(screen.getByLabelText("Drink 2"), { target: { value: "tea" } });
    fireEvent.click(confirm);
    expect(history[0]).toEqual(original);
    expect(history[1]).toMatchObject({ definitionRevision: 2, price: 35, includedMinutes: 45,
      choices: [{ selections: [{ inventoryItemId: "water" }, { inventoryItemId: "tea" }] }] });
    expect(screen.queryByRole("button", { name: "Confirm Repeat" })).not.toBeInTheDocument();
  });
});

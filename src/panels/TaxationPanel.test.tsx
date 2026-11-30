import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { InventoryItem } from "../types";
import { defaultTaxCatalog } from "../taxCatalog";
import { TaxationPanel } from "./TaxationPanel";

const inventory: InventoryItem[] = [
  { id:"soda", name:"Soda", category:"Beverages", price:30, stockQty:4, lowStockThreshold:0, unit:"piece", active:true, isReusable:false },
  { id:"tea", name:"Tea", category:"Food", price:25, stockQty:4, lowStockThreshold:0, unit:"piece", active:true, isReusable:false }
];
describe("Taxation administration", () => {
  it("reviews an ambiguous beverage and saves its explicit category at the opening revision", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaxationPanel config={defaultTaxCatalog} ready loadError="" inventory={inventory} onSave={onSave} onReload={vi.fn()}/>);
    expect((screen.getByLabelText("Tax category for Soda") as HTMLSelectElement).value).toBe("other");
    expect((screen.getByLabelText("Tax category for Tea") as HTMLSelectElement).value).toBe("food");
    fireEvent.click(screen.getByLabelText("Select Soda"));
    fireEvent.click(screen.getByText("Apply to selected (1)"));
    fireEvent.click(screen.getByRole("button",{name:"Save tax settings"}));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({...defaultTaxCatalog,assignments:{soda:"food"}}));
  });
  it("saves component rates only as drafts while actual sales remain at zero", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<TaxationPanel config={defaultTaxCatalog} ready loadError="" inventory={inventory} onSave={onSave} onReload={vi.fn()}/>);
    const food = within(screen.getByText("Food", {selector:"strong"}).closest("section")!);
    for (const [index, name] of ["CGST","SGST"].entries()) {
      fireEvent.click(food.getByRole("button",{name:"Add component"}));
      fireEvent.change(food.getAllByLabelText("Component name")[index],{target:{value:name}});
      fireEvent.change(food.getAllByLabelText("Draft percentage")[index],{target:{value:"2.5"}});
    }
    expect(food.getByText("Draft rate 5%")).toBeTruthy();
    const rows = food.getByText("Preview draft tax on ₹100").closest("details")!.querySelectorAll("tbody tr");
    expect(Array.from(rows, row => Array.from(row.children, cell => cell.textContent))).toEqual([
      ["SGST", "2.5%", "2.50"], ["CGST", "2.5%", "2.50"]
    ]);
    expect(screen.getByText("Tax collection is off. All sales use 0%.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Save tax settings"}));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].categories[0].components).toEqual([{name:"CGST",percent:2.5},{name:"SGST",percent:2.5}]);
  });
  it("keeps pending changes visible and prevents saving over another till's revision", () => {
    const props={ready:true,loadError:"",inventory,onSave:vi.fn(),onReload:vi.fn()};
    const view=render(<TaxationPanel config={defaultTaxCatalog} {...props}/>);
    fireEvent.change(screen.getByLabelText("Tax category for Soda"),{target:{value:"food"}});
    view.rerender(<TaxationPanel config={{...defaultTaxCatalog,revision:1}} {...props}/>);
    expect(screen.getByRole("alert").textContent).toContain("another till");
    expect((screen.getByRole("button",{name:"Save tax settings"}) as HTMLButtonElement).disabled).toBe(true);
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardPanel } from "./DashboardPanel";

it("keeps Pool 2 usable while a game and a food tab await rejection confirmation", () => {
  const props = {
    stations: [{ id: "one", name: "Pool 1" }, { id: "two", name: "Pool 2" }],
    getActiveSessionForStation: (id: string) => id === "one" ? { id: "game" } : undefined,
    openCustomerTabs: [{ id: "food", customerName: "Lunch" }],
    rejectionStatus: (type: string, id: string) =>
      (type === "session" && id === "game") || (type === "customer_tab" && id === "food")
        ? "Confirming rejection…" : undefined,
    startSessionDraft: { stationId: "", customerName: "", customerPhone: "" },
    dashboardCustomerTabDraft: { customerName: "", customerPhone: "" },
    inventoryItems: [], sellableOptions: [], customers: [], lowStockItems: [],
    occupiedItems: [], outOfStockItems: [], recentActivity: [], sessionPauseLogs: []
  } as unknown as Parameters<typeof DashboardPanel>[0];
  const view = document.createElement("div");
  view.innerHTML = renderToStaticMarkup(<DashboardPanel {...props} />);
  const cards = Array.from(view.querySelectorAll(".station-card"));
  expect(cards).toHaveLength(3);
  for (const name of ["Pool 1", "Lunch"]) {
    const card = cards.find(node => node.querySelector("h3")?.textContent === name)!;
    expect(card.querySelector('[role="status"]')?.textContent).toBe("Confirming rejection…");
    expect(card.querySelector("button")).toBeNull();
  }
  expect(cards.find(node => node.textContent?.includes("Pool 2"))?.querySelector("button")?.textContent).toBe("Start");
  expect(view.querySelector('option[value="one"]')).toBeNull();
  expect(view.querySelector('option[value="two"]')).toBeTruthy();
  view.innerHTML = renderToStaticMarkup(<DashboardPanel {...props} openCustomerTabs={[]} getActiveSessionForStation={() => undefined} />);
  expect(view.querySelector('option[value="one"]')).toBeTruthy();
});

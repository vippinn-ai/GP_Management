import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InventoryPanel } from "./InventoryPanel";

describe("InventoryPanel", () => {
  function panelProps(onRefresh = vi.fn()) {
    return {
      inventoryItems: [],
      stockMovements: [],
      itemForm: { category: "Beverages" },
      editItemForm: null,
      useCustomItemCategory: false,
      customItemCategory: "",
      useCustomEditItemCategory: false,
      customEditItemCategory: "",
      inventoryAction: { itemId: "", quantity: 1, reason: "" },
      inventoryItemSearch: "",
      inventoryArchiveView: "active",
      activeInventoryCount: 0,
      archivedInventoryCount: 0,
      inventoryArchiveDraft: null,
      inventoryReport: {
        summary: {
          added: 0,
          deducted: 987,
          manualAdjustments: 0,
          reversals: 0,
          netChange: -987,
          reserved: 0,
          touchedItems: 1
        },
        rows: [{ itemId: "stale-item", itemName: "STALE STOCK ROW" }],
        details: [],
        detailsTruncated: false
      },
      inventoryReportFilter: { preset: "today" },
      inventoryReportFromDate: "2026-08-20",
      inventoryReportToDate: "2026-08-20",
      inventoryReportRangeLabel: "Today",
      inventoryReportSearch: "",
      inventoryReportBackend: {
        enabled: true,
        ready: true,
        loading: false,
        error: "Backend inventory read failed.",
        onRefresh
      },
      combos: [],
      comboDraft: {
        id: "",
        name: "",
        type: "game",
        active: true,
        stationIds: [],
        price: 0,
        includedMinutes: 60,
        fixedItems: [],
        choiceGroups: [],
        createdAt: "2026-08-20T00:00:00.000Z",
        updatedAt: "2026-08-20T00:00:00.000Z"
      },
      stations: [],
      sellableOptions: [],
      filteredInventoryItems: [],
      inventoryCategoryOptions: [],
      canEditInventory: true,
      isManagerReadOnly: false,
      getInventoryState: vi.fn(),
      getInventoryStateLabel: vi.fn(),
      getAvailableStock: vi.fn(),
      onItemFormChange: vi.fn(),
      onEditItemFormChange: vi.fn(),
      onUseCustomItemCategoryChange: vi.fn(),
      onCustomItemCategoryChange: vi.fn(),
      onUseCustomEditItemCategoryChange: vi.fn(),
      onCustomEditItemCategoryChange: vi.fn(),
      onInventoryActionChange: vi.fn(),
      onInventoryItemSearchChange: vi.fn(),
      onInventoryArchiveViewChange: vi.fn(),
      onInventoryReportFilterChange: vi.fn(),
      onInventoryReportSearchChange: vi.fn(),
      onInventoryPanelViewChange: vi.fn(),
      onComboDraftChange: vi.fn(),
      onSaveCombo: vi.fn(),
      onEditCombo: vi.fn(),
      onSetComboAvailability: vi.fn(),
      onArchiveDraftReasonChange: vi.fn(),
      onUpsertInventoryItem: vi.fn(),
      onSaveEditedInventoryItem: vi.fn(),
      onCloseEditInventoryModal: vi.fn(),
      onBeginEditInventoryItem: vi.fn(),
      onBeginArchiveInventoryItem: vi.fn(),
      onCloseArchiveInventoryModal: vi.fn(),
      onArchiveInventoryItem: vi.fn(),
      onRestoreInventoryItem: vi.fn(),
      onRecordStockMovement: vi.fn()
    } as unknown as Parameters<typeof InventoryPanel>[0];
  }

  it("disables a pending edit and displays the server conflict in the edit dialog", () => {
    const props = panelProps();
    const editItemForm = { ...props.itemForm, id: "item", name: "Tea", price: 10,
      stockQty: 4, lowStockThreshold: 1, active: true, isReusable: false };
    const { rerender } = render(<InventoryPanel {...props} editItemForm={editItemForm} editItemSaving />);
    const dialog = within(screen.getByRole("dialog", { name: "Edit Inventory Item - Tea" }));
    expect(dialog.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(dialog.getByLabelText("Opening Stock")).toBeDisabled();
    rerender(<InventoryPanel {...props} editItemForm={editItemForm} editItemError="This item changed. Reopen it." />);
    expect(dialog.getByRole("alert")).toHaveTextContent("This item changed. Reopen it.");
    expect(dialog.getByRole("button", { name: "Update Item" })).toBeEnabled();
  });

  it("restocks cigarette packs in base units, deducts singles, and blocks repeat clicks while saving", () => {
    const props = panelProps();
    const item = { ...props.itemForm, id: "cigarettes", name: "Test pack", active: true,
      cigarettePack: { size: 10, packPrice: 55 } };
    const movementProps = { ...props, inventoryItems: [item],
      inventoryAction: { itemId: item.id, quantity: 3, reason: "Inventory count" } };
    const { rerender } = render(<InventoryPanel {...movementProps} />);
    expect(screen.getByText("Restock adds 30 individual cigarettes. Deduct removes 3 individual cigarettes.")).toBeVisible();
    const restock = screen.getByRole("button", { name: "Restock" });
    const deduct = screen.getByRole("button", { name: "Deduct / Adjust" });
    fireEvent.click(restock);
    fireEvent.click(deduct);
    expect(props.onRecordStockMovement).toHaveBeenNthCalledWith(1, "restock", 30);
    expect(props.onRecordStockMovement).toHaveBeenNthCalledWith(2, "adjustment");
    rerender(<InventoryPanel {...movementProps} stockMovementSaving />);
    expect(restock).toBeDisabled();
    expect(deduct).toBeDisabled();
    rerender(<InventoryPanel {...movementProps} stockMovementError="Insufficient stock." />);
    expect(screen.getByRole("alert")).toHaveTextContent("Insufficient stock.");
  });

  it("keeps the archive reason visible on conflict and binds restore to the displayed revision", () => {
    const props = panelProps();
    const item = { ...props.itemForm, id: "tea", name: "Tea", price: 12, stockQty: 4,
      unit: "piece", lowStockThreshold: 1, active: true, isReusable: false, catalogRevision: 7 };
    const archiveProps = { ...props, inventoryItems: [item], filteredInventoryItems: [item],
      inventoryArchiveDraft: { itemId: item.id, reason: "Season ended", remainingStock: item.stockQty } };
    const { rerender } = render(<InventoryPanel {...archiveProps} availabilitySavingIds={[item.id]} />);
    const dialog = within(screen.getByRole("dialog", { name: "Archive Inventory Item - Tea" }));
    expect(dialog.getByRole("button", { name: "Archive Item" })).toBeDisabled();
    expect(dialog.getByLabelText("Archive Reason (optional)")).toBeDisabled();
    rerender(<InventoryPanel {...archiveProps} availabilityError={{ itemId: item.id, message: "In use by an open tab." }} />);
    expect(dialog.getByRole("alert")).toHaveTextContent("In use by an open tab.");
    expect(dialog.getByLabelText("Archive Reason (optional)")).toHaveValue("Season ended");
    const archived = { ...item, active: false, catalogRevision: 8 };
    const restoreProps = { ...props, inventoryArchiveView: "archived" as const,
      inventoryItems: [archived], filteredInventoryItems: [archived] };
    rerender(<InventoryPanel {...restoreProps} availabilitySavingIds={[item.id]} />);
    expect(screen.getByRole("button", { name: "Restore" })).toBeDisabled();
    rerender(<InventoryPanel {...restoreProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(props.onRestoreInventoryItem).toHaveBeenCalledWith(archived);
  });

  it("locks the create form during submission and preserves the name on an unconfirmed result", () => {
    const props = panelProps();
    const itemForm = { ...props.itemForm, name: "Tea leaves" };
    const { rerender } = render(<InventoryPanel {...props} itemForm={itemForm} itemCreationSaving />);
    expect(screen.getByRole("button", { name: "Creating…" })).toBeDisabled();
    expect(screen.getByDisplayValue("Tea leaves")).toBeDisabled();
    rerender(<InventoryPanel {...props} itemForm={itemForm} itemCreationError="Recover the original item in Live actions." />);
    expect(screen.getByDisplayValue("Tea leaves")).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Recover the original item");
  });

  it("submits the displayed combo revision and explicit archive or restore intent", () => {
    const props = panelProps();
    const combo = { ...props.comboDraft, id: "combo", name: "Drinks", active: true, definitionRevision: 7 };
    const renderProps = { ...props, combos: [combo] };
    const { rerender } = render(<InventoryPanel {...renderProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Combos" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(props.onSetComboAvailability).toHaveBeenCalledWith(combo, "archive");
    rerender(<InventoryPanel {...renderProps} comboAvailabilitySaving={[combo.id]} />);
    expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();
    const archived = { ...combo, active: false, definitionRevision: 8 };
    rerender(<InventoryPanel {...renderProps} combos={[archived]} comboAvailabilityErrors={{ combo: "Review the conflict." }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Review the conflict.");
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(props.onSetComboAvailability).toHaveBeenCalledWith(archived, "restore");
  });

  it("fails closed and retries without rendering cached stock totals or rows", () => {
    const onRefresh = vi.fn();
    render(<InventoryPanel {...panelProps(onRefresh)} />);
    fireEvent.click(screen.getByRole("button", { name: "Inventory Report" }));

    expect(screen.getByText(/Inventory report data is temporarily unavailable/)).toBeInTheDocument();
    expect(screen.queryByText("Stock Deducted")).not.toBeInTheDocument();
    expect(screen.queryByText("STALE STOCK ROW")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

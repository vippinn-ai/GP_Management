import { type Dispatch, type FormEvent, type SetStateAction } from "react";
import type {
  CheckoutState,
  Customer,
  CustomerTab,
  CustomerTabDraft,
  ComboPackage,
  InventoryItem,
  InventoryState,
  PlayMode,
  SellableInventoryOption,
  Session,
  SessionPauseLog,
  StartSessionDraft,
  Station
} from "../types";
import { currency, formatTime } from "../utils";
import { MetricCard } from "../components/MetricCard";
import { NumericInput } from "../components/NumericInput";
import { CustomerAutocompleteFields, type CustomerAutocompleteSuggestionProps } from "../components/CustomerAutocompleteFields";
import { ActivityEventRow } from "../components/ActivityEventRow";
import type { ActivityEvent } from "../dataGateway/activityFeed";

import { getPauseInfo, usePauseClock } from "./pauseClock";

export function DashboardPanel(props: {
  canEditOrder: (record: Session | CustomerTab) => boolean;
  stations: Station[];
  openCustomerTabs: CustomerTab[];
  recentActivity: ActivityEvent[];
  activityLoading?: boolean;
  activityError?: string;
  onShowAllActivity?: () => void;
  onRefreshActivity?: () => void;
  customers: Customer[];
  customerAutocompleteSuggestions?: CustomerAutocompleteSuggestionProps;
  inventoryItems: InventoryItem[];
  combos: ComboPackage[];
  sellableOptions: SellableInventoryOption[];
  checkoutState: CheckoutState | null;
  startSessionDraft: StartSessionDraft;
  selectedStartStation: Station | null;
  arcadeInventoryItems: InventoryItem[];
  selectedArcadeStartItem: InventoryItem | null;
  dashboardCustomerTabDraft: CustomerTabDraft;
  lowStockItems: InventoryItem[];
  outOfStockItems: InventoryItem[];
  occupiedItems: InventoryItem[];
  pendingBillsCount: number;
  totalAmountDue: number;
  sessionPauseLogs: SessionPauseLog[];
  getActiveSessionForStation: (stationId: string) => Session | undefined;
  getSessionLiveTotal: (session: Session, effectiveEndAt?: string) => number;
  getPreviousHopTotalForSession: (session: Session) => number;
  getPendingDueForSession: (session: Session) => number;
  getPreviousHopTotalForCustomerTab: (tab: CustomerTab) => number;
  getPendingDueForCustomerTab: (tab: CustomerTab) => number;
  getPreviousHopItemCountForCustomerTab: (tab: CustomerTab) => number;
  getFrozenEndAtForSession: (sessionId: string) => string | undefined;
  getCustomerTabTotal: (tab: CustomerTab) => number;
  getInventoryState: (item: InventoryItem) => InventoryState;
  getInventoryStateLabel: (state: InventoryState) => string;
  getInventoryStatusDetail: (item: InventoryItem) => string;
  getAvailableStock: (item: InventoryItem, ignoreSessionId?: string, ignoreCustomerTabId?: string) => number;
  getInventoryPickerDetail: (item: InventoryItem, ignoreSessionId?: string, ignoreCustomerTabId?: string) => string;
  createStartSessionDraft: (station?: Station) => StartSessionDraft;
  onStartSessionDraftChange: Dispatch<SetStateAction<StartSessionDraft>>;
  onDashboardCustomerTabDraftChange: Dispatch<SetStateAction<CustomerTabDraft>>;
  onSetManageSessionId: (sessionId: string) => void;
  onSetShowStartSessionModal: (show: boolean) => void;
  onToggleSessionPause: (sessionId: string, pause: boolean) => void;
  rejectionStatus?: (type: "session" | "customer_tab", id: string) => string | undefined;
  onRejectSession: (sessionId: string) => void;
  onOpenSessionCheckout: (sessionId: string) => void;
  onOpenCustomerTabWorkspace: (tabId: string) => void;
  onBeginCustomerTabCheckoutById: (tabId: string) => void;
  onRejectCustomerTab: (tabId: string) => void;
  onStartSession: (event: FormEvent<HTMLFormElement>) => void;
  onCreateDashboardCustomerTab: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const {
    stations, openCustomerTabs, startSessionDraft, selectedStartStation,
    arcadeInventoryItems, selectedArcadeStartItem, dashboardCustomerTabDraft,
    lowStockItems, outOfStockItems, occupiedItems, checkoutState
  } = props;

  const nowMs = usePauseClock();
  const availableCombos = selectedStartStation
    ? props.combos.filter((combo) => (combo.type ?? "game") === "game" && combo.active && combo.stationIds.includes(selectedStartStation.id))
    : [];
  const selectedCombo = startSessionDraft.comboId
    ? availableCombos.find((combo) => combo.id === startSessionDraft.comboId) ?? null
    : null;
  const sellableOptionById = new Map(props.sellableOptions.map((option) => [option.id, option]));

  return (
    <section className="section-grid dashboard-grid">
      <div className="panel dashboard-column">
        <div className="dashboard-tile">
          <div className="panel-header">
            <div>
              <h2>Live Sessions</h2>
            </div>
          </div>
          <div className="dashboard-tile-body panel-scroll">
            <div className="station-grid">
              {[
                ...stations.filter((s) => props.getActiveSessionForStation(s.id)),
                ...openCustomerTabs,
                ...stations.filter((s) => !props.getActiveSessionForStation(s.id))
              ].map((entry) => {
                if ("customerName" in entry) {
                  const tab = entry;
                  const rejection = tab && props.rejectionStatus?.("customer_tab", tab.id);
                  if (rejection) return (
                    <article key={tab.id} className="station-card is-active customer-tab-live-card">
                      <h3>{tab.customerName}</h3>
                      <p role="status">{rejection}</p>
                    </article>
                  );
                  const readOnly = !props.canEditOrder(tab);
                  const prevHopTotal = props.getPreviousHopTotalForCustomerTab(tab);
                  const pendingDue = props.getPendingDueForCustomerTab(tab);
                  const combinedTotal = props.getCustomerTabTotal(tab) + prevHopTotal + pendingDue;
                  const combinedItems = tab.items.length + props.getPreviousHopItemCountForCustomerTab(tab);
                  const totalLabel = pendingDue > 0 ? "Live bill + dues" : prevHopTotal > 0 ? "Live total" : "Live bill";
                  const totalDetail = [
                    prevHopTotal > 0 ? "prev. sessions" : "",
                    pendingDue > 0 ? "previous dues" : ""
                  ].filter(Boolean).join(" + ");
                  return (
                    <article key={tab.id} className="station-card is-active customer-tab-live-card">
                      <div className="station-card-header">
                        <div>
                          <h3>{tab.customerName}</h3>
                          <p>Consumables tab{readOnly && " · View only"}</p>
                        </div>
                        <button disabled={readOnly} className="ghost-button" type="button" onClick={() => props.onOpenCustomerTabWorkspace(tab.id)}>Manage</button>
                      </div>
                      <div className="station-metrics">
                        <div><span className="muted">Opened</span><strong>{formatTime(tab.createdAt)}</strong></div>
                        <div>
                          <span className="muted">{totalLabel}</span>
                          <strong>{currency(combinedTotal)}</strong>
                          {totalDetail && <div className="muted" style={{ fontSize: "0.7em" }}>incl. {totalDetail}</div>}
                        </div>
                        <div><span className="muted">Items</span><strong>{`${combinedItems}`}</strong></div>
                      </div>
                      <div className="button-row">
                        <button disabled={readOnly} className="secondary-button" type="button" onClick={() => props.onOpenCustomerTabWorkspace(tab.id)}>Manage Items</button>
                        <button disabled={readOnly} className="primary-button" type="button" onClick={() => props.onBeginCustomerTabCheckoutById(tab.id)}>Close Bill</button>
                        <button disabled={readOnly} className="ghost-button danger" type="button" onClick={() => props.onRejectCustomerTab(tab.id)}>Reject</button>
                      </div>
                    </article>
                  );
                }
                const station = entry;
                const session = props.getActiveSessionForStation(station.id);
                const rejection = session && props.rejectionStatus?.("session", session.id);
                if (rejection) return (
                  <article key={station.id} className="station-card is-active ">
                    <h3>{station.name}</h3>
                    <p role="status">{rejection}</p>
                  </article>
                );
                const readOnly = Boolean(session && !props.canEditOrder(session));
                const isBillingFrozen =
                  session &&
                  checkoutState?.mode === "session" &&
                  checkoutState.sessionId === session.id;
                const { isOvertime, elapsedText } = getPauseInfo(session, props.sessionPauseLogs, nowMs);
                const cardClass = `station-card ${session ? `is-${session.status}` : "is-available"}${isOvertime ? " is-paused-overtime" : ""}`;
                return (
                  <article key={station.id} className={cardClass}>
                    <div className="station-card-header">
                      <div>
                        <h3>{station.name}</h3>
                        <p>{session ? (isBillingFrozen ? "Billing" : session.status === "paused" ? "Paused" : "Running") : "Available"}{readOnly && " · View only"}</p>
                        {elapsedText && <p className="pause-elapsed">{elapsedText}{isOvertime ? " — resume now!" : ""}</p>}
                      </div>
                      <button disabled={readOnly}
                        className={session ? "ghost-button" : "station-start-link"}
                        type="button"
                        onClick={() =>
                          session
                            ? props.onSetManageSessionId(session.id)
                            : (() => {
                                props.onStartSessionDraftChange(props.createStartSessionDraft(station));
                                props.onSetShowStartSessionModal(true);
                              })()
                        }
                      >
                        {session ? "Manage" : "Start"}
                      </button>
                    </div>
                    {session ? (
                      <>
                        {(() => {
                          const liveTotal = props.getSessionLiveTotal(session, props.getFrozenEndAtForSession(session.id));
                          const prevHopTotal = props.getPreviousHopTotalForSession(session);
                          const pendingDue = props.getPendingDueForSession(session);
                          const combinedTotal = liveTotal + prevHopTotal + pendingDue;
                          const totalLabel = pendingDue > 0 ? "Live bill + dues" : prevHopTotal > 0 ? "Live total" : "Live bill";
                          const totalDetail = [
                            prevHopTotal > 0 ? "prev. sessions" : "",
                            pendingDue > 0 ? "previous dues" : ""
                          ].filter(Boolean).join(" + ");
                          return (
                            <div className="station-metrics">
                              <div>
                                <span className="muted">Started</span>
                                <strong>{formatTime(session.startedAt)}</strong>
                              </div>
                              <div>
                                <span className="muted">{totalLabel}</span>
                                <strong>{currency(combinedTotal)}</strong>
                                {totalDetail && <div className="muted" style={{ fontSize: "0.7em" }}>incl. {totalDetail}</div>}
                              </div>
                              <div>
                                <span className="muted">Customer</span>
                                <strong>{session.customerName || "Walk-in"}</strong>
                              </div>
                            </div>
                          );
                        })()}
                        <div className="button-row">
                          <button disabled={readOnly}
                            className="secondary-button"
                            type="button"
                            onClick={() => props.onSetManageSessionId(session.id)}
                          >
                            Consumables
                          </button>
                          {session.mode === "timed" &&
                            (session.status === "active" ? (
                              <button disabled={readOnly} type="button" onClick={() => props.onToggleSessionPause(session.id, true)}>
                                Pause
                              </button>
                            ) : (
                              <button disabled={readOnly} type="button" onClick={() => props.onToggleSessionPause(session.id, false)}>
                                Resume
                              </button>
                            ))}
                          <button disabled={readOnly} className="ghost-button danger" type="button" onClick={() => props.onRejectSession(session.id)}>
                            Reject
                          </button>
                          <button disabled={readOnly} className="primary-button" type="button" onClick={() => props.onOpenSessionCheckout(session.id)}>
                            Close Bill
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="empty-card-copy">
                        Click <strong>Start</strong> to open the session form for this station.
                      </div>
                    )}
                  </article>
                );
              })}
              {stations.length === 0 && openCustomerTabs.length === 0 && (
                <div className="empty-state">No live stations or open consumables tabs right now.</div>
              )}
            </div>
          </div>
        </div>

        <div className="dashboard-tile">
          <div className="panel-header">
            <div>
              <h2>Recent Activity</h2>
              <p>Latest recorded business actions with actor and recorded time.</p>
            </div>
            {props.onShowAllActivity && <button className="ghost-button" type="button" onClick={props.onShowAllActivity}>Show All</button>}
          </div>
          <div className="dashboard-tile-body panel-scroll">
            {props.activityError ? (
              <div className="activity-read-error compact" role="alert">
                <span>Recent activity is unavailable.</span>
                {props.onRefreshActivity && <button className="ghost-button" type="button" onClick={props.onRefreshActivity}>Retry</button>}
              </div>
            ) : props.activityLoading ? (
              <div className="empty-state">Loading recent activity...</div>
            ) : props.recentActivity.length === 0 ? (
              <div className="empty-state">No activity has been recorded yet.</div>
            ) : (
              <div className="activity-list activity-timeline is-dashboard-preview">
                {props.recentActivity.map((entry) => <ActivityEventRow key={entry.id} event={entry} compact />)}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="panel dashboard-column">
        <div className="dashboard-tile">
          <div className="panel-header">
            <div>
              <h2>Start New Gaming Session</h2>
              <p>Use the station card Start button for the quickest flow, or start manually here.</p>
            </div>
          </div>
          <div className="dashboard-tile-body panel-scroll">
            <form className="form-grid dashboard-starter-form" onSubmit={props.onStartSession}>
              <label>
                <span>Station</span>
                <select
                  value={startSessionDraft.stationId}
                  onChange={(event) => {
                    const nextStation = props.stations.find((station) => station.id === event.target.value);
                    props.onStartSessionDraftChange((previous) => ({
                      ...previous,
                      stationId: event.target.value,
                      playMode: nextStation?.ltpEnabled ? previous.playMode : "group",
                      arcadeItemId: nextStation?.mode === "unit_sale" ? (props.arcadeInventoryItems[0]?.id ?? "") : "",
                      arcadeQuantity: 1,
                      comboId: "",
                      comboChoices: {}
                    }));
                  }}
                >
                  <option value="">Select station</option>
                  {stations
                    .filter((station) => !props.getActiveSessionForStation(station.id))
                    .map((station) => (
                      <option key={station.id} value={station.id}>
                        {station.name}
                      </option>
                    ))}
                </select>
              </label>
              <CustomerAutocompleteFields
                customers={props.customers}
                customerId={startSessionDraft.customerId}
                customerName={startSessionDraft.customerName}
                customerPhone={startSessionDraft.customerPhone}
                namePlaceholder="Optional"
                phonePlaceholder="Optional"
                {...props.customerAutocompleteSuggestions}
                onChange={(next) => props.onStartSessionDraftChange((previous) => ({ ...previous, ...next }))}
              />
              {selectedStartStation?.mode === "timed" && !startSessionDraft.comboId && (
                <div className="field-span-full muted">One-hour minimum per table. After that, only active play time is charged.</div>
              )}
              {selectedStartStation?.mode === "timed" && availableCombos.length > 0 && (
                <>
                  <label className="field-span-full">
                    <span>Combo</span>
                    <select
                      value={startSessionDraft.comboId ?? ""}
                      onChange={(event) =>
                        props.onStartSessionDraftChange((previous) => ({
                          ...previous,
                          comboId: event.target.value,
                          comboChoices: {}
                        }))
                      }
                    >
                      <option value="">Normal Session</option>
                      {availableCombos.map((combo) => (
                        <option key={combo.id} value={combo.id}>
                          {combo.name} - {currency(combo.price)} - {combo.includedMinutes} min
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedCombo?.choiceGroups.flatMap((group) =>
                    Array.from({ length: Math.max(1, Math.trunc(group.requiredQuantity)) }, (_, index) => (
                      <label key={`${group.id}-${index}`}>
                        <span>{group.requiredQuantity > 1 ? `${group.label} ${index + 1}` : group.label}</span>
                        <select
                          required
                          value={startSessionDraft.comboChoices?.[group.id]?.[index] ?? ""}
                          onChange={(event) =>
                            props.onStartSessionDraftChange((previous) => {
                              const nextChoices = [...(previous.comboChoices?.[group.id] ?? [])];
                              nextChoices[index] = event.target.value;
                              return {
                                ...previous,
                                comboChoices: {
                                  ...(previous.comboChoices ?? {}),
                                  [group.id]: nextChoices
                                }
                              };
                            })
                          }
                        >
                          <option value="">Select option</option>
                          {group.optionIds.map((optionId) => {
                            const option = sellableOptionById.get(optionId);
                            return option ? <option key={optionId} value={optionId}>{option.name}</option> : null;
                          })}
                        </select>
                      </label>
                    ))
                  )}
                </>
              )}
              {selectedStartStation?.ltpEnabled && (
                <label>
                  <span>Play Mode</span>
                  <select
                    value={startSessionDraft.playMode}
                    onChange={(event) =>
                      props.onStartSessionDraftChange((previous) => ({ ...previous, playMode: event.target.value as PlayMode }))
                    }
                  >
                    <option value="solo">Solo (LTP)</option>
                    <option value="group">Group</option>
                  </select>
                </label>
              )}
              {selectedStartStation?.mode === "unit_sale" && (
                <>
                  {arcadeInventoryItems.length === 0 && (
                    <div className="field-span-full error-text">
                      Add an active `Arcade` inventory item first so this station can start with coin packs.
                    </div>
                  )}
                  <label>
                    <span>Coin Pack</span>
                    <select
                      value={startSessionDraft.arcadeItemId}
                      onChange={(event) =>
                        props.onStartSessionDraftChange((previous) => ({ ...previous, arcadeItemId: event.target.value }))
                      }
                    >
                      <option value="">Select coin pack</option>
                      {arcadeInventoryItems.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} · {currency(item.price)} · {props.getInventoryPickerDetail(item)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Upfront Packs</span>
                    <NumericInput
                      min={1}
                      defaultValue={1}
                      value={startSessionDraft.arcadeQuantity}
                      onValueChange={(value) =>
                        props.onStartSessionDraftChange((previous) => ({ ...previous, arcadeQuantity: value }))
                      }
                    />
                  </label>
                  {selectedArcadeStartItem && (
                    <div className="field-span-full helper-text">
                      Default arcade entry: {selectedArcadeStartItem.name} at {currency(selectedArcadeStartItem.price)} each.
                      Increase packs here if the customer wants more coins upfront.
                    </div>
                  )}
                </>
              )}
              <div className="starter-submit-slot">
                <button className="primary-button" type="submit" disabled={selectedStartStation?.mode === "unit_sale" && arcadeInventoryItems.length === 0}>
                  Start Gaming Session
                </button>
              </div>
            </form>
            <div className="section-block section-block-muted dashboard-subsection">
              <div className="section-block-header">
                <h3>Start New Consumables Session</h3>
                <p>Open a food, drink, or sheesha tab directly from the dashboard.</p>
              </div>
              <form className="form-grid dashboard-starter-form" onSubmit={props.onCreateDashboardCustomerTab}>
                <CustomerAutocompleteFields
                  customers={props.customers}
                  customerId={dashboardCustomerTabDraft.customerId}
                  customerName={dashboardCustomerTabDraft.customerName}
                  customerPhone={dashboardCustomerTabDraft.customerPhone}
                  required
                  namePlaceholder="Enter customer name"
                  phonePlaceholder="Optional"
                  {...props.customerAutocompleteSuggestions}
                  onChange={(next) => props.onDashboardCustomerTabDraftChange((previous) => ({ ...previous, ...next }))}
                />
                <div className="starter-submit-slot">
                  <button className="primary-button" type="submit">
                    Start Consumable Session
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>

        <div className="dashboard-tile">
          <div className="panel-header">
            <div>
              <h2>Inventory Alerts</h2>
            </div>
          </div>
          <div className="dashboard-tile-body panel-scroll">
            <div className="metrics-row">
              <MetricCard label="Low Stock" value={`${lowStockItems.length}`} />
              <MetricCard label="Out of Stock" value={`${outOfStockItems.length}`} />
              <MetricCard label="Occupied" value={`${occupiedItems.length}`} />
              {props.pendingBillsCount > 0 && (
                <MetricCard label="Pending Bills" value={`${props.pendingBillsCount}`} sub={`₹${props.totalAmountDue.toFixed(0)} due`} />
              )}
            </div>
            <div className="inventory-alert-list">
              {props.inventoryItems
                .filter((item) => item.active)
                .sort((left, right) => {
                  const priority: Record<InventoryState, number> = {
                    occupied: 0,
                    out: 1,
                    low: 2,
                    available: 3,
                    healthy: 4
                  };
                  const stateDelta = priority[props.getInventoryState(left)] - priority[props.getInventoryState(right)];
                  if (stateDelta !== 0) {
                    return stateDelta;
                  }
                  return props.getAvailableStock(left) - props.getAvailableStock(right);
                })
                .slice(0, 6)
                .map((item) => {
                  const state = props.getInventoryState(item);
                  return (
                    <div key={item.id} className={`inventory-alert-row is-${state}`}>
                      <div>
                        <strong>{item.name}</strong>
                        <div className="muted">
                          {props.getInventoryStatusDetail(item)}
                        </div>
                      </div>
                      <span className={`inventory-badge is-${state}`}>
                        {props.getInventoryStateLabel(state)}
                      </span>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

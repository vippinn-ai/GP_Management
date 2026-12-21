import { useState, type ReactNode } from "react";
import type {
  Bill,
  ComboPackage,
  CustomerTab,
  SellableInventoryOption,
  Session,
  SessionPauseLog,
  Station
} from "../types";
import { getPauseInfo, usePauseClock } from "./pauseClock";
import { currency, formatTime } from "../utils";
import { getCategoryIcon } from "../constants";
import { Modal } from "../components/Modal";
import "./pos.css";

export type PosOrder = Session | CustomerTab;
interface Props {
  stations: Station[];
  sessions: Session[];
  tabs: CustomerTab[];
  order?: PosOrder;
  rejection: (record: PosOrder) => string | undefined;
  canEdit: (record: PosOrder) => boolean;
  owner: (order: PosOrder) => string | undefined;
  ownerName: (order: PosOrder) => string;
  userId: string;
  options: SellableInventoryOption[];
  total: (order: PosOrder) => number;
  available: (option: SellableInventoryOption) => boolean;
  select: (id: string | null) => void;
  start: (station: Station) => void;
  newTab: () => void;
  details: () => void;
  checkout: (hop?: boolean) => void;
  add: (option: SellableInventoryOption, pack?: number) => void;
  gameCharge?: number;
  minutes?: number;
  frameTools: ReactNode;
  remove: (lineId: string) => void;
  changeQuantity: (lineId: string, quantity: number) => void;
  rejectTab: () => void;
  paused: () => void;
  pending: boolean;
  combos: ComboPackage[];
  renderCombo: (combo: ComboPackage, dismiss: () => void) => ReactNode;
  previousBills: Bill[];
  due: number;
  pauseLogs: SessionPauseLog[];
  canEditDetails: boolean;
  dueFor: (record: PosOrder) => number;
  carriedFor: (record: PosOrder) => Session[];
  carried: Session[];
  carriedTotal: (session: Session) => number;
}

function productIcon(option: SellableInventoryOption) {
  if (/fries/i.test(option.name)) return "🍟";
  if (/burger/i.test(option.name)) return "🍔";
  if (/cola|soda|juice/i.test(option.name)) return "🥤";
  return getCategoryIcon(option.category);
}

export function PosPanel(p: Props) {
  const [filter, setFilter] = useState("All");
  const [frames, setFrames] = useState(false);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [combo, setCombo] = useState<ComboPackage>();
  const [pack, setPack] = useState<SellableInventoryOption>();
  const order = p.order;
  const ownerLabel = (record: PosOrder) =>
    p.owner(record) === p.userId
      ? "Your session"
      : p.owner(record)
        ? "Owned by " + p.ownerName(record) + (p.canEdit(record) ? "" : " · View only")
        : p.canEdit(record) ? "Unassigned" : "Owner unverified · View only";
  const now = usePauseClock();
  function status(session: Session) {
    const { elapsedText, isOvertime } = getPauseInfo(session, p.pauseLogs, now);
    const label = elapsedText || (session.status === "paused" ? "Paused" : "Running");
    return (
      <small className={isOvertime ? "pos-warning" : ""}>
        {label}
        {session.frameState?.pending ? " · Pending frame" : isOvertime ? " · Resume now" : ""}
      </small>
    );
  }
  function card(record: PosOrder) {
    const session = "stationId" in record ? record : null;
    const due = p.dueFor(record);
    const carried = p.carriedFor(record);
    const count = record.items.length + carried.reduce((n, prev) => n + prev.items.length, 0);
    return (
      <button
        key={record.id}
        className="pos-card"
        data-owned={p.owner(record) === p.userId}
        onClick={() => p.select(record.id)}
      >
        {p.rejection(record) && <small role="status">{p.rejection(record)}</small>}
        {session ? status(session) : <small>Food tab</small>}
        <strong>{session ? session.stationNameSnapshot : record.customerName}</strong>
        <span>
          {session ? session.customerName || "Walk-in" : count === 1 ? "1 item" : count + " items"} ·{" "}
          {formatTime("stationId" in record ? record.startedAt : record.createdAt)}
        </span>
        <span className="pos-card-meta">
          {ownerLabel(record)} <b>{currency(p.total(record) + due)}</b>
        </span>
        {(due > 0 || carried.length > 0) && (
          <small>
            Includes{" "}
            {[carried.length ? "previous play" : "", due ? currency(due) + " dues" : ""].filter(Boolean).join(" + ")}
          </small>
        )}
      </button>
    );
  }
  if (!order) {
    const tabs = p.tabs.filter((tab) => filter !== "My sessions" || p.owner(tab) === p.userId);
    const cards = p.stations
      .map((station) => {
        const session = p.sessions.find((s) => s.stationId === station.id);
        if (
          (filter === "Available" && session) ||
          (filter === "My sessions" && (!session || p.owner(session) !== p.userId))
        )
          return null;
        return session ? (
          card(session)
        ) : (
          <button key={station.id} className="pos-card pos-free" onClick={() => p.start(station)}>
            <small>Available</small>
            <strong>{station.name}</strong>
            <span>Start game</span>
            <span>{station.mode === "timed" ? "Timed play" : "Arcade"}</span>
          </button>
        );
      })
      .filter(Boolean);
    return (
      <section className="bp-pos pos-floor">
        <div className="pos-heading">
          <h2>Tables &amp; sessions</h2>
          <button className="pos-primary" onClick={p.newTab}>
            ＋ New food tab
          </button>
        </div>
        <div className="pos-actions">
          {["All", "My sessions", "Available"].map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        <div className="pos-grid">{cards.length ? cards : <p>No matching tables.</p>}</div>
        {filter !== "Available" && (
          <>
            <h3>Food tabs</h3>
            <div className="pos-grid">{tabs.length ? tabs.map(card) : <p>No matching food tabs.</p>}</div>
          </>
        )}
      </section>
    );
  }
  const game = "stationId" in order ? order : null;
  const editable = p.canEdit(order) && !p.pending;
  const pendingFrame = game?.frameState?.pending;
  function afterFrame(action: () => void) {
    if (pendingFrame) setFrames(true);
    else action();
  }
  const categories = Array.from(new Set(p.options.map((o) => o.category)));
  const comboOptions =
    !category || category === "Combos"
      ? p.combos.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase()))
      : [];
  const productOptions = p.options.filter(
    (o) =>
      (!category || category === o.category) &&
      [o.name, o.category, o.sourceName, o.barcode, o.sourceBarcode].some((value) =>
        value?.toLowerCase().includes(search.toLowerCase())
      )
  );
  return (
    <section className="bp-pos">
      <div className="pos-heading">
        <button onClick={() => p.select(null)}>← Tables &amp; sessions</button>
        <span>{ownerLabel(order)}</span>
      </div>
      <div className="pos-order">
        <div className="pos-menu">
          <div className="pos-session-banner">
            <div>
              {game ? status(game) : <small>Food tab</small>}
              <h2>
                {game?.stationNameSnapshot || "Food tab"} · {order.customerName || "Walk-in"}
              </h2>
            </div>
            {game?.mode === "timed" && (
              <>
                <strong>{Number((p.minutes ?? 0).toFixed(1))} min</strong>
                <button disabled={!editable} onClick={() => afterFrame(p.paused)}>
                  {game.status === "paused" ? "Resume" : "Pause"}
                </button>
              </>
            )}
          </div>
          <div className="pos-actions">
            {(game || p.canEditDetails) && (
              <button disabled={!editable} onClick={p.details}>
                {game ? "Manage session" : "Edit tab details"}
              </button>
            )}
            {p.frameTools && editable && (
              <button
                className={pendingFrame ? "pos-warning" : ""}
                aria-expanded={frames}
                onClick={() => setFrames(true)}
              >
                {pendingFrame ? "Frames · Finish or discard" : "Frames"}
              </button>
            )}
            {game && (
              <button disabled={!editable} onClick={() => afterFrame(() => p.checkout(true))}>
                Game hop
              </button>
            )}
            {!game && (
              <button disabled={!editable} onClick={() => afterFrame(() => p.checkout())}>
                Close bill
              </button>
            )}
            {editable && (
              <button className="pos-reject" onClick={() => afterFrame(p.rejectTab)}>
                {game ? "Reject session" : "Reject tab"}
              </button>
            )}
          </div>
          {frames && (
            <Modal title="Frame breaks" onClose={() => setFrames(false)}>
              {pendingFrame ? (
                <p className="pos-readonly">Finish or discard the pending break before continuing.</p>
              ) : game?.status === "active" ? (
                <p>Pause play to edit, remove or print saved frames.</p>
              ) : (
                <p>Resume play before starting another frame.</p>
              )}
              {p.frameTools}
            </Modal>
          )}
          {!p.canEdit(order) && !p.rejection(order) && (
            <p className="pos-readonly">
              {p.owner(order)
                ? "Only " + p.ownerName(order) + " can add items to this order."
                : "The opening cashier could not be verified."}
            </p>
          )}
          {p.rejection(order) && <p role="status">{p.rejection(order)}</p>}
          <div className="pos-catalog">
            <h3>Add to this order</h3>
            <input
              aria-label="Search POS menu"
              placeholder="Search items, combos or barcodes"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="pos-actions">
              {["", ...categories, ...(p.combos.length ? ["Combos"] : [])].map((c) => (
                <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>
                  {c || "All items"}
                </button>
              ))}
            </div>
            {!productOptions.length && !comboOptions.length && <p>No matching menu items.</p>}
            {combo && editable && (
              <Modal title="Add combo" onClose={() => setCombo(undefined)}>
                <div className="pos-combos">{p.renderCombo(combo, () => setCombo(undefined))}</div>
              </Modal>
            )}
            <div className="pos-products">
              {comboOptions.map((c) => {
                const icons = c.fixedItems
                  .slice(0, 2)
                  .map((item) => p.options.find((o) => o.id === item.sellableOptionId))
                  .map((o) => (o ? productIcon(o) : "🍽️"));
                return (
                  <button key={"combo-" + c.id} disabled={!editable} onClick={() => setCombo(c)}>
                    <span className="pos-art" aria-hidden="true">
                      {icons.join(" + ") || "🍽️"}
                    </span>
                    <small>Combo</small>
                    <strong>{c.name}</strong>
                    <span className="pos-price">
                      {currency(c.price)} <b>＋</b>
                    </span>
                  </button>
                );
              })}
              {productOptions.map((o) => (
                <button
                  key={o.id}
                  disabled={!editable || !p.available(o)}
                  onClick={() => (o.isBaseItem && o.item.cigarettePack ? setPack(o) : p.add(o))}
                >
                  <span className="pos-art" aria-hidden="true">
                    {productIcon(o)}
                  </span>
                  <small>{o.category}</small>
                  <strong>{o.name}</strong>
                  <span className="pos-price">
                    {!p.available(o) ? "Out of stock" : o.price === 0 ? "Zero price · ₹0" : currency(o.price)} <b>＋</b>
                  </span>
                </button>
              ))}
            </div>
          </div>
          {pack && editable && (
            <Modal title={pack.name} onClose={() => setPack(undefined)}>
              <div className="pos-actions">
                <button
                  onClick={() => {
                    p.add(pack);
                    setPack(undefined);
                  }}
                >
                  Sell single · {currency(pack.price)}
                </button>
                <button
                  onClick={() => {
                    p.add(pack, pack.item.cigarettePack?.size);
                    setPack(undefined);
                  }}
                >
                  Sell pack of {pack.item.cigarettePack?.size} · {currency(pack.item.cigarettePack?.packPrice ?? 0)}
                </button>
                <button onClick={() => setPack(undefined)}>Cancel</button>
              </div>
            </Modal>
          )}
        </div>
        <aside className="pos-bill">
          <h3>Current order</h3>
          <div className="pos-lines">
            {game && (
              <p>
                {game.mode === "timed" ? "Timed play" : "Arcade"} · {game.status} · Started{" "}
                {new Date(game.startedAt).toLocaleTimeString()}
                <br />
                {game.mode === "timed" && (
                  <>
                    {Number((p.minutes ?? 0).toFixed(1))} billed min <b>{currency(p.gameCharge ?? 0)}</b>
                  </>
                )}
              </p>
            )}
            {p.carried.map((s) => (
              <p key={s.id}>
                Previous game · {s.stationNameSnapshot} <b>{currency(p.carriedTotal(s))}</b>
                {s.ltpOutcome === "won" && <span className="pos-source">LTP win · Game charge waived</span>}
                {s.items.map((item) => (
                  <span className="pos-source" key={item.id}>
                    {item.quantity} × {item.name}
                    {item.soldAsPackOf && " · Pack of " + item.soldAsPackOf}
                  </span>
                ))}
                {s.comboApplications?.map((combo) => (
                  <span className="pos-source" key={combo.id}>
                    {combo.comboName}
                  </span>
                ))}
              </p>
            ))}
            {order.items.map((i) => (
              <p key={i.id}>
                {i.quantity} × {i.name}
                {i.soldAsPackOf && " · Pack of " + i.soldAsPackOf}{" "}
                <b>{i.comboApplicationId ? "Included" : currency(i.quantity * i.unitPrice)}</b>
                {editable && !i.comboApplicationId && (
                  <span className="pos-quantity">
                    {!game && (
                      <>
                        <button
                          aria-label={"Decrease " + i.name}
                          disabled={i.quantity <= 1}
                          onClick={() => p.changeQuantity(i.id, i.quantity - 1)}
                        >
                          −
                        </button>
                        <button
                          aria-label={"Increase " + i.name}
                          onClick={() => p.changeQuantity(i.id, i.quantity + 1)}
                        >
                          ＋
                        </button>
                      </>
                    )}
                    <button onClick={() => p.remove(i.id)}>Remove</button>
                  </span>
                )}
              </p>
            ))}
            {order.comboApplications?.map((c) => (
              <p key={c.id}>
                {c.comboName} <b>{currency(c.price)}</b>
              </p>
            ))}
          </div>
          <div>
            {p.due > 0 && (
              <details className="pos-dues">
                <summary>Previous dues (separate) · {currency(p.due)}</summary>
                {p.previousBills.map((bill) => (
                  <p key={bill.id}>
                    {bill.billNumber} <b>{currency(bill.amountDue)}</b>
                  </p>
                ))}
              </details>
            )}
            <h3>
              {game ? "Estimated total" : "Order total"} <b>{currency(p.total(order))}</b>
            </h3>
            <button className="pos-primary" disabled={!editable} onClick={() => afterFrame(() => p.checkout())}>
              Review &amp; issue bill →
            </button>
          </div>
        </aside>
      </div>
    </section>
  );
}

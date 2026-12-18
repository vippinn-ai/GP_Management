import { useRef, useState } from "react";
import { getSupabaseClient } from "../backend";
import type { Session, CustomerTab, User } from "../types";

type Order = Session | CustomerTab;
const kind = (order: Order) => "stationId" in order ? "session" : "customer_tab";
const key = (order: Order) => kind(order) + "/" + order.id;
export function ShiftTransfer({ orders, users, organization, refresh, blocked }: {
  orders: Order[];
  users: User[];
  organization: string;
  refresh: (ids?: {sessionIds: string[]; customerTabIds: string[]}) => Promise<void>;
  blocked: (order: Order) => boolean;
}) {
  const [selected, select] = useState("");
  const [revision, pin] = useState<string>();
  const [recipient, choose] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, report] = useState("");
  const last = useRef<{ identity: string; id: string } | null>(null);
  const target = orders.find(order => key(order) === selected);
  const recipients = users.filter(user => user.active && user.role === "receptionist" && user.id !== target?.orderOwnerId);
  const stale = Boolean(selected && (!target || target.remoteRevision !== revision));
  const enabled = !stale && target?.remoteRevision && !blocked(target) && recipients.some(user => user.id === recipient);
  async function submit() {
    if (!target || !enabled || busy || !navigator.onLine) return;
    const intent = { organization_id: organization, entity_type: kind(target), entity_id: target.id,
      expected_revision: revision, recipient };
    const identity = JSON.stringify(intent);
    if (last.current?.identity !== identity) last.current = { identity, id: crypto.randomUUID() };
    const mutation_id = last.current.id;
    setBusy(true);
    report("Confirming transfer…");
    let confirmed = false;
    try {
      const {data, error} = await getSupabaseClient().rpc("transfer_order", { payload: { ...intent, mutation_id } });
      if (error || data?.mutation_id !== mutation_id || data?.organization_id !== organization ||
          data?.recipient !== recipient || data?.entity_id !== target.id || data?.entity_type !== kind(target)) {
        report(error?.message ?? "Transfer unconfirmed. Check the current owner before trying again.");
        await refresh();
        return;
      }
      confirmed = true;
      select(""); choose("");
      const sessions = data.changed_rows?.sessions;
      const tabs = data.changed_rows?.customer_tabs;
      const complete = Array.isArray(sessions) && Array.isArray(tabs) &&
        [...sessions, ...tabs].every(id => typeof id === "string" && id) &&
        (kind(target) === "session" ? sessions : tabs).includes(target.id);
      await refresh(complete ? { sessionIds: sessions, customerTabIds: tabs } : undefined);
      report("Transfer confirmed.");
    } catch {
      report(confirmed ? "Transfer saved. Refresh to see the current owner." : "Transfer unconfirmed. Check the current owner.");
    } finally { setBusy(false); }
  }
  return <details className="panel">
    <summary>Transfer a game or food tab</summary>
    <div className="form-grid">
      <label>Order and current owner
        <select disabled={busy} value={selected} onChange={e => { pin(orders.find(order => key(order) === e.target.value)?.remoteRevision); select(e.target.value); choose(""); report(""); }}>
          <option value="">Select order</option>
          {orders.map(order => <option key={key(order)} value={key(order)}>
            {"stationId" in order ? order.stationNameSnapshot + (order.status === "closed" ? " · Hopped · " + order.customerName : "") : order.customerName} · {users.find(u => u.id === order.orderOwnerId)?.name ?? "Unassigned"}
          </option>)}
        </select>
      </label>
      <label>Transfer to
        <select value={recipient} disabled={busy || !target || stale} onChange={e=> choose(e.target.value)}>
          <option value="">Select receptionist</option>
          {recipients.map(u => <option value={u.id} key={u.id}>{u.name}</option>)}
        </select>
      </label>
      <button type="button" className="secondary-button" disabled={!enabled || busy} onClick={submit}>Transfer including linked games</button>
    </div>
    <span role="status">{stale && !busy ? "Order changed. Select the order again before transferring." : message}</span>
  </details>;
}

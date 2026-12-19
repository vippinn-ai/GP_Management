import { AppearancePanel, SidebarAppearance, useAppearance } from "../Appearance";
import { brand } from "../brand";
import brandLogo from "../../Branding/wordmark.png";
import "../identity.css";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import QRCode from "qrcode";
import {
  api,
  money,
  paise,
  RequestError,
  type State,
  type Session,
  type Command,
  type Tab,
  type Tender,
  type Bill
} from "./client";
import { Gaming } from "./gaming";
import { Records } from "./records";
import { PriceAdjustment } from "./corrections";
import "./venue.css";

const authKey = "bp.venue.session.v1";
type Run = (action: string, payload?: Record<string, unknown>) => Promise<boolean>;
function cachedSession(): Session | null {
  try {
    return JSON.parse(sessionStorage.getItem(authKey) ?? "null");
  } catch {
    return null;
  }
}
function Login({ signed }: { signed: (s: Session) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main className="signin">
      <img width="180" src={brandLogo} alt={brand.name} />
      <h1>Venue till</h1>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          const values = Object.fromEntries(new FormData(e.currentTarget));
          try {
            if (values.code) await api("pair", undefined, { till: values.till, code: values.code });
            delete values.code;
            signed(await api<Session>("login", undefined, values));
          } catch (err) {
            setError(String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Username
          <input name="username" autoComplete="username" required />
        </label>
        <label>
          Password
          <input type="password" name="password" autoComplete="current-password" required />
        </label>
        <label>
          Till
          <input name="till" required defaultValue={localStorage.getItem("bp.venue.till") ?? ""} />
        </label>
        <details>
          <summary>Pair a new till</summary>
          <label>
            One-time pairing code
            <input name="code" autoComplete="off" />
          </label>
        </details>
        <button disabled={busy}>Sign in</button>
        <p role="alert">{error}</p>
      </form>
    </main>
  );
}
function QR({ uri }: { uri?: string }) {
  const [image, setImage] = useState<{ uri: string; url: string }>();
  useEffect(() => {
    let alive = true;
    if (uri)
      QRCode.toDataURL(uri, { width: 192, margin: 4 })
        .then((url) => {
          if (alive) setImage({ uri, url });
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [uri]);
  return image && image.uri === uri ? (
    <img width="192" height="192" alt="Scan to pay the current balance" src={image.url} />
  ) : null;
}
function PaymentForm({
  due,
  run,
  tab,
  bill,
  uri,
  state,
  session
}: {
  due: number;
  run: Run;
  tab?: Tab;
  bill?: Bill;
  uri?: string;
  state: State;
  session: Session;
}) {
  const [amount, setAmount] = useState((due / 100).toFixed(2));
  const [tender, setTender] = useState<Tender>("cash");
  const [ref, setRef] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");

  const [second, setSecond] = useState("");
  const [secondTender, setSecondTender] = useState<Tender>("upi");
  const [secondRef, setSecondRef] = useState("");
  const [printQr, setPrintQr] = useState(false);
  const [prior, setPrior] = useState<Record<string, boolean>>({});
  const group = tab?.customerKey
    ? state.bills.filter(
        (b) =>
          b.customerKey === tab.customerKey &&
          b.duePaise > 0 &&
          (b.owner === session.user.username || session.user.role === "admin")
      )
    : [];
  const previousDues = group
    .filter((b) => prior[b.id])
    .map((b) => ({ billId: b.id, amountPaise: b.duePaise, expectedDuePaise: b.duePaise }));
  const priorAmount = previousDues.reduce((s, a) => s + a.amountPaise, 0);
  const activeIntent = state.intents?.find(
    (i) => i.tabId === (tab?.id ?? bill?.tabId) && ["pending", "submitted", "checking", "review"].includes(i.status)
  );
  let requested = 0;
  try {
    requested = paise(amount);
  } catch {
    /* Invalid draft amount hides payment QR. */
  }
  const qr =
    tender === "upi" && !second && !priorAmount && requested > 0 && requested <= due
      ? activeIntent
        ? activeIntent.tender === "upi" && activeIntent.amountPaise === requested
          ? activeIntent.qrPayload
          : undefined
        : requested === due
          ? uri
          : undefined
      : undefined;
  const completeCheckout = tab?.mode === "on_payment" && requested === due + priorAmount;
  async function submit(combined: boolean) {
    try {
      const amountPaise = paise(amount);
      if (!confirmed || amountPaise <= 0 || amountPaise > due + (combined ? priorAmount : 0))
        throw Error("Confirm a received amount within the balance due.");
      if (tender !== "cash" && !ref.trim()) throw Error("Enter the merchant transaction reference.");
      if (combined && amountPaise !== due + priorAmount)
        throw Error("Collect the full balance to issue a combined paid bill.");
      const other = second ? paise(second) : 0;
      if (other && (other >= amountPaise || secondTender === tender))
        throw Error("Choose two different methods and allocate less than the total to the second method.");
      if (other && secondTender !== "cash" && !secondRef.trim()) throw Error("Enter the second merchant reference.");
      const split = other
        ? {
            tenders: [
              { amountPaise: amountPaise - other, tender, reference: ref.trim(), verified: true },
              { amountPaise: other, tender: secondTender, reference: secondRef.trim(), verified: true }
            ]
          }
        : {};
      if (
        await run(combined ? "checkout" : "collect", {
          ...(bill ? { billId: bill.id } : { tabId: tab!.id, revision: tab!.revision }),
          amountPaise,
          expectedDuePaise: due,
          tender,
          reference: ref.trim(),
          verified: true,
          ...split,
          ...(combined && previousDues.length ? { previousDues } : {})
        })
      ) {
        setConfirmed(false);
        setRef("");
        setError("");
      }
    } catch (e) {
      setError(String(e));
    }
  }
  if (due <= 0) return null;
  return (
    <section>
      <h3>Receive payment</h3>
      <QR uri={qr} />
      {tab?.mode === "on_payment" && group.length > 0 && (
        <details>
          <summary>Include previous dues at checkout</summary>
          {group.map((b) => (
            <label className="inline" key={b.id}>
              <input
                type="checkbox"
                checked={!!prior[b.id]}
                onChange={(e) => {
                  setPrior({ ...prior, [b.id]: e.target.checked });
                  setAmount(((due + priorAmount + (e.target.checked ? b.duePaise : -b.duePaise)) / 100).toFixed(2));
                  setConfirmed(false);
                }}
              />
              {b.number} · {money(b.duePaise)}
            </label>
          ))}
        </details>
      )}
      <div className="fields">
        <label>
          Amount received (₹)
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setConfirmed(false);
            }}
          />
        </label>
        <label>
          Payment method
          <select
            value={tender}
            onChange={(e) => {
              setTender(e.target.value as Tender);
              setConfirmed(false);
              setRef("");
            }}
          >
            <option value="cash">Cash</option>
            <option value="upi">UPI</option>
            <option value="card">Card</option>
          </select>
        </label>
        {tender !== "cash" && (
          <label>
            Merchant transaction reference
            <input
              value={ref}
              onChange={(e) => {
                setRef(e.target.value);
                setConfirmed(false);
              }}
            />
          </label>
        )}
      </div>
      <details>
        <summary>Split payment</summary>
        <div className="fields">
          <label>
            Second payment method
            <select
              value={secondTender}
              onChange={(e) => {
                setSecondTender(e.target.value as Tender);
                setConfirmed(false);
              }}
            >
              {["cash", "upi", "card"].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Amount by second method (₹)
            <input
              value={second}
              onChange={(e) => {
                setSecond(e.target.value);
                setConfirmed(false);
              }}
              inputMode="decimal"
            />
          </label>
          {secondTender !== "cash" && (
            <label>
              Second merchant reference
              <input
                value={secondRef}
                onChange={(e) => {
                  setSecondRef(e.target.value);
                  setConfirmed(false);
                }}
              />
            </label>
          )}
        </div>
      </details>
      {state.provider?.enabled && tender === "upi" && !activeIntent && (
        <label className="inline">
          <input type="checkbox" checked={printQr} onChange={(e) => setPrintQr(e.target.checked)} />
          Print provider QR when ready
        </label>
      )}
      {state.provider?.enabled && tender !== "cash" && (
        <div className="actions">
          {activeIntent ? (
            <>
              <span>
                {activeIntent.tender.toUpperCase()} · {money(activeIntent.amountPaise)} · {activeIntent.status}
              </span>
              <button onClick={() => void run("payment_refresh", { intentId: activeIntent.intentId })}>
                Check provider payment
              </button>
            </>
          ) : (
            <button
              disabled={!!priorAmount || !!second || (tender === "card" && !state.provider.readers[session.till])}
              onClick={() => {
                try {
                  const n = paise(amount);
                  void run("payment_request", {
                    tabId: tab?.id ?? bill?.tabId,
                    tender,
                    printQr: tender === "upi" && printQr,
                    amountPaise: n,
                    finalize: !!tab && tab.mode === "on_payment" && n === due
                  });
                } catch (e) {
                  setError(String(e));
                }
              }}
            >
              {tender === "card" ? "Send to card reader" : "Request fixed-amount QR"}
            </button>
          )}
        </div>
      )}
      <label className="inline">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        {second
          ? "Both amounts received and each electronic payment verified on the merchant app or reader"
          : tender === "cash"
            ? "Cash received"
            : "Verified successful payment on merchant app or reader"}
      </label>
      <div className="actions">
        <button
          disabled={!confirmed || (priorAmount > 0 && !completeCheckout)}
          onClick={() => void submit(completeCheckout)}
        >
          {completeCheckout ? "Collect and issue bill" : "Collect payment"}
        </button>
      </div>
      <p role="alert">{error}</p>
    </section>
  );
}

function TabView({
  tab,
  bill,
  session,
  run,
  state
}: {
  tab: Tab;
  bill?: Bill;
  session: Session;
  run: Run;
  state: State;
}) {
  const owner = session.user.username === tab.owner;
  const open = tab.status === "open";
  const [error, setError] = useState("");
  return (
    <>
      <h2>
        {tab.customer} <small>{tab.table}</small>
      </h2>
      <p>
        {tab.owner} · {tab.mode === "present_first" ? "Present bill first" : "Print on payment"} ·{" "}
        {tab.occupied ? "Occupied" : "Cleared"}
      </p>
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Qty</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {tab.lines.map((line, i) => (
            <tr key={i}>
              <td>{line.description}</td>
              <td>{line.quantity}</td>
              <td>{money(line.unitPaise * line.quantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <b>Total {money(tab.totalPaise)}</b> · Paid {money(tab.paidPaise)} · Due {money(tab.duePaise)}
      </p>
      {open && owner && state.gameplay && <Gaming tab={tab} game={state.gameplay} run={run} />}
      {open && owner && (
        <>
          <PriceAdjustment tab={tab} run={run} />
          <form
            className="fields"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              try {
                const line = {
                  description: String(f.get("description")).trim(),
                  quantity: Number(f.get("quantity")),
                  unitPaise: paise(String(f.get("price")))
                };
                if (
                  await run("lines", {
                    tabId: tab.id,
                    revision: tab.revision,
                    lines: [...tab.lines.filter((x) => !x.gameSource && !x.priceAdjustment), line]
                  })
                ) {
                  form.reset();
                  setError("");
                }
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            <label>
              Description
              <input name="description" required />
            </label>
            <label>
              Quantity
              <input name="quantity" type="number" defaultValue="1" min="1" step="1" required />
            </label>
            <label>
              Unit price (₹)
              <input name="price" inputMode="decimal" required />
            </label>
            <button>Add item</button>
          </form>
          <p role="alert">{error}</p>
          <div className="actions">
            <button
              disabled={!tab.lines.length}
              onClick={() => void run("check", { tabId: tab.id, revision: tab.revision })}
            >
              Print running check
            </button>
            <button
              disabled={!tab.lines.length}
              onClick={() => void run("issue", { tabId: tab.id, revision: tab.revision })}
            >
              Issue bill
            </button>
          </div>
        </>
      )}
      {((open && owner) || (!open && bill && (owner || session.user.role === "admin"))) && (
        <PaymentForm
          key={JSON.stringify([tab.id, bill?.id, bill?.duePaise ?? tab.duePaise])}
          state={state}
          session={session}
          due={bill?.duePaise ?? tab.duePaise}
          bill={bill}
          tab={bill ? undefined : tab}
          run={run}
          uri={bill?.payment_uri ?? tab.payment_uri}
        />
      )}
      {bill && (
        <p>
          Bill {bill.number} · {bill.status}
          {bill.dueDate && " · Due " + bill.dueDate}
        </p>
      )}
      {bill && bill.duePaise > 0 && session.user.role === "admin" && (
        <form
          className="fields"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run("credit", { billId: bill.id, customer: f.get("customer"), dueDate: f.get("date") });
          }}
        >
          <label>
            Credit customer
            <input name="customer" defaultValue={bill.customer} required />
          </label>
          <label>
            Promised date
            <input type="date" name="date" required />
          </label>
          <button>Approve customer credit</button>
        </form>
      )}
      {!open && tab.occupied && owner && (
        <button onClick={() => void run("clear", { tabId: tab.id, revision: tab.revision })}>Clear table</button>
      )}
    </>
  );
}
function Till({ session, logout }: { session: Session; logout: () => void }) {
  const appearance = useAppearance(session.user.username, "venue:" + location.origin);
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [page, setPage] = useState("Tabs");
  const [selected, select] = useState("");
  const sequence = useRef(0);
  const version = useRef(-1);
  const key = "bp.venue.pending." + JSON.stringify([location.origin, session.user.username, session.till]);
  const [pending, setPending] = useState(() => localStorage.getItem(key));
  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    try {
      const s = await api<State>("state", session.token);
      if (seq === sequence.current) {
        version.current = s.version;
        setState(s);
      }
    } catch (e) {
      if (seq === sequence.current) {
        if (e instanceof RequestError && e.status === 401) {
          logout();
          return;
        }
        setError(String(e));
      }
    }
  }, [session.token, logout]);
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const t = setInterval(async () => {
      try {
        const v = await api<{ version: number }>("version", session.token);
        if (v.version !== version.current) void refresh();
      } catch {
        void refresh();
      }
    }, 4000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [refresh, session.token]);
  async function dispatch(cmd: Command) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const serialized = JSON.stringify(cmd);
      const saved = localStorage.getItem(key);
      if (saved && saved !== serialized) throw Error("Resolve the pending transaction first.");
      localStorage.setItem(key, serialized);
      setPending(serialized);
      const r = await api<{ tabId?: string; ok: boolean }>("command", session.token, cmd);
      localStorage.removeItem(key);
      setPending(null);
      if (r.tabId) select(r.tabId);
      await refresh();
      return true;
    } catch (e) {
      if (e instanceof RequestError && [400, 403, 404, 409, 422].includes(e.status)) {
        localStorage.removeItem(key);
        setPending(null);
        await refresh();
      }
      setError(String(e));
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const run: Run = (action, payload = {}) => dispatch({ id: crypto.randomUUID(), action, ...payload });
  const tab = state?.tabs.find((t) => t.id === selected);
  return (
    <>
      <header>
        <img width="96" src={brandLogo} alt={brand.name} />
        <strong>Venue till</strong>
        {session.user.role !== "admin" && <SidebarAppearance {...appearance} />}
        <span>
          {session.user.username} · {session.till}
        </span>
        <button
          disabled={busy}
          onClick={async () => {
            try {
              await api("logout", session.token, {});
              logout();
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          Sign out
        </button>
      </header>
      <main>
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {pending && !busy && (
          <div className="notice">
            Transaction awaiting confirmation.{" "}
            <button onClick={() => void dispatch(JSON.parse(pending))}>Recover saved transaction</button>
          </div>
        )}
        <fieldset disabled={busy || !!pending}>
          <nav>
            {["Tabs", "Records", ...(session.user.role === "admin" ? ["Reports", "Settings"] : [])].map((n) => (
              <button key={n} aria-pressed={page === n} onClick={() => setPage(n)}>
                {n}
              </button>
            ))}
          </nav>
          {!state ? (
            <p>Loading venue records…</p>
          ) : page === "Tabs" ? (
            <div className="workspace">
              <aside>
                <h2>Guest tabs</h2>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    void run("open", Object.fromEntries(new FormData(form))).then((ok) => {
                      if (ok) form.reset();
                    });
                  }}
                >
                  <label>
                    Customer
                    <input name="customer" required />
                  </label>
                  <label>
                    Table
                    <input name="table" required />
                  </label>
                  <label>
                    Customer account ID (for grouped dues)
                    <input name="customerKey" />
                  </label>
                  <button>Open tab</button>
                </form>
                <div className="tablist">
                  {state.tabs.map((t) => (
                    <button key={t.id} aria-pressed={t.id === selected} onClick={() => select(t.id)}>
                      {t.customer} · {t.table} · {t.status}
                    </button>
                  ))}
                </div>
              </aside>
              <article>
                {tab ? (
                  <TabView
                    state={state}
                    key={tab.id}
                    tab={tab}
                    bill={state.bills.find((b) => b.tabId === tab.id)}
                    session={session}
                    run={run}
                  />
                ) : (
                  <p>Select a tab to view its items and balance.</p>
                )}
              </article>
            </div>
          ) : page === "Settings" ? (
            <section>
              <AppearancePanel {...appearance} />
              <h2>New tab settings</h2>
              <label>
                Printing workflow
                <select value={state.mode} onChange={(e) => void run("setting", { mode: e.target.value })}>
                  <option value="present_first">Present bill first</option>
                  <option value="on_payment">Print on payment</option>
                </select>
              </label>
            </section>
          ) : (
            <Records page={page} session={session} state={state} run={run} />
          )}
        </fieldset>
      </main>
    </>
  );
}
function App() {
  const [session, setSession] = useState(cachedSession);
  const logout = useCallback(() => {
    sessionStorage.removeItem(authKey);
    setSession(null);
  }, []);
  return session ? (
    <Till session={session} logout={logout} />
  ) : (
    <Login
      signed={(s) => {
        sessionStorage.setItem(authKey, JSON.stringify(s));
        localStorage.setItem("bp.venue.till", s.till);
        setSession(s);
      }}
    />
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

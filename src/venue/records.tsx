import { PaymentExceptions } from "./exceptions";
import { useEffect, useState } from "react";
import {
  api,
  businessDate,
  exportFile,
  money,
  paise,
  type Report,
  type State,
  type Session,
  type Tender
} from "./client";
import { BillCorrection } from "./corrections";
import { LegacyArchive } from "./legacy";
type Props = {
  page: string;
  state: State;
  session: Session;
  run: (action: string, payload?: Record<string, unknown>) => Promise<boolean>;
};
function Dues({ state, session, run }: Omit<Props, "page">) {
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const dues = state.bills.filter(
    (b) => b.duePaise > 0 && (session.user.role === "admin" || b.owner === session.user.username)
  );
  if (!dues.length) return null;
  return (
    <details>
      <summary>Collect previous dues</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          try {
            const allocations = dues
              .filter((b) => alloc[b.id]?.trim())
              .map((b) => ({ billId: b.id, amountPaise: paise(alloc[b.id]), expectedDuePaise: b.duePaise }));
            if (!allocations.length) throw Error("Select at least one balance.");
            if (
              await run("collect", {
                allocations,
                amountPaise: allocations.reduce((n, a) => n + a.amountPaise, 0),
                tender: f.get("tender"),
                reference: f.get("reference"),
                verified: true
              })
            ) {
              setAlloc({});
              setError("");
              form.reset();
            }
          } catch (e) {
            setError(String(e));
          }
        }}
      >
        {dues.map((b) => (
          <label key={b.id}>
            {b.number} · {b.customer} · due {money(b.duePaise)}
            <input
              inputMode="decimal"
              placeholder="Allocate ₹"
              value={alloc[b.id] ?? ""}
              onChange={(e) => setAlloc({ ...alloc, [b.id]: e.target.value })}
            />
          </label>
        ))}
        <label>
          Tender
          <select name="tender">
            <option value="cash">Cash</option>
            <option value="upi">UPI</option>
            <option value="card">Card</option>
          </select>
        </label>
        <label>
          Merchant reference for UPI or card
          <input name="reference" />
        </label>
        <label className="inline">
          <input type="checkbox" required />
          Payment received and allocations checked
        </label>
        <button>Record allocated payment</button>
        <p role="alert">{error}</p>
      </form>
    </details>
  );
}
function Summary({ session, refreshKey }: { session: Session; refreshKey: string }) {
  const [from, setFrom] = useState(businessDate);
  const [to, setTo] = useState(businessDate);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    if (from && to && from <= to) {
      api<Report>("reports?from=" + from + "&to=" + to, session.token)
        .then((r) => {
          if (alive) {
            setReport(r);
            setError("");
          }
        })
        .catch((e) => {
          if (alive) {
            setReport(null);
            setError(String(e));
          }
        });
    }
    return () => {
      alive = false;
    };
  }, [from, to, session.token, refreshKey]);
  return (
    <section>
      <h2>Venue accounts</h2>
      <div className="fields">
        <label>
          From
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setReport(null);
              setFrom(e.target.value);
            }}
          />
        </label>
        <label>
          Through
          <input
            type="date"
            min={from}
            value={to}
            onChange={(e) => {
              setReport(null);
              setTo(e.target.value);
            }}
          />
        </label>
      </div>
      {report && (
        <>
          {report.includesPartialLegacyPeriod && (
            <p>
              Venue totals begin at handoff on {report.legacyCutoverDay}. Include the retained legacy report for the
              earlier portion of this period.
            </p>
          )}
          <dl>
            {[
              ["Billed sales", report.billedPaise],
              ["Collections received", report.collectedPaise],
              ["Sale credits", report.adjustmentsPaise],
              ["Net billed sales", report.netBilledPaise],
              ["Refunds paid", report.refundPaise],
              ["Outstanding at cutoff", report.outstandingPaise],
              ["Open tab advances at cutoff", report.advancePaise]
            ].map(([label, n]) => (
              <div key={String(label)}>
                <dt>{label}</dt>
                <dd>{money(Number(n))}</dd>
              </div>
            ))}
            {(["cash", "upi", "card"] as Tender[]).map((t) => (
              <div key={t}>
                <dt>{t.toUpperCase()} collections</dt>
                <dd>{money(report.byTender[t])}</dd>
              </div>
            ))}
          </dl>
          <table>
            <thead>
              <tr>
                <th>Shift</th>
                <th>Cash</th>
                <th>UPI</th>
                <th>Card</th>
              </tr>
            </thead>
            <tbody>
              {report.shifts.map((s) => (
                <tr key={JSON.stringify([s.businessDate, s.actor, s.till])}>
                  <td>
                    {s.businessDate} · {s.till} · {s.actor}
                  </td>
                  {(["cash", "upi", "card"] as Tender[]).map((t) => (
                    <td key={t}>{money(s.collections[t] - s.refunds[t])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <button onClick={() => exportFile("venue-accounts-" + from + "-" + to + ".json", report)}>
            Export report
          </button>
        </>
      )}
      <p role="alert">{error}</p>
    </section>
  );
}
export function Records({ page, state, session, run }: Props) {
  const [query, setQuery] = useState("");
  const [docId, setDocId] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  if (page === "Reports")
    return (
      <Summary
        session={session}
        refreshKey={[state.bills.length, state.payments.length, state.documents.length].join("/")}
      />
    );
  const match = query.trim().toLowerCase();
  const docs = state.documents.filter((d) =>
    [d.id, d.kind, d.bill_number, d.customer, d.reference, d.created_at].some((x) => x?.toLowerCase().includes(match))
  );
  const doc = state.documents.find((d) => d.id === docId);
  return (
    <section>
      <h2>Business records</h2>
      {session.user.role === "admin" && (
        <>
          <LegacyArchive session={session} />
          <BillCorrection state={state} run={run} />
        </>
      )}
      <Dues state={state} session={session} run={run} />
      <label>
        Search documents
        <input
          type="search"
          placeholder="Bill number, date, customer or reference"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="workspace">
        <aside className="tablist">
          {docs.map((d) => (
            <button
              key={d.id}
              aria-pressed={d.id === docId}
              onClick={() => {
                setDocId(d.id);
                setReason("");
              }}
            >
              {d.kind.replaceAll("_", " ")} · {d.bill_number || d.customer} · {money(d.received_paise || d.total_paise)}
            </button>
          ))}
        </aside>
        <article>
          {doc && (
            <>
              <h3>
                {doc.kind.replaceAll("_", " ")} · {doc.bill_number || doc.customer}
              </h3>
              <p>
                {doc.created_at} · {doc.customer} · Revision {doc.revision}
              </p>
              <table>
                <tbody>
                  {doc.lines.map((l, i) => (
                    <tr key={i}>
                      <td>{l.description}</td>
                      <td>{l.quantity}</td>
                      <td>{money(l.total_paise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                Total {money(doc.total_paise)} · Paid {money(doc.paid_paise)} · Due {money(doc.due_paise)}
              </p>
              {doc.received_paise > 0 && (
                <p>
                  Transaction {money(doc.received_paise)} · {doc.tender} {doc.reference}
                </p>
              )}
              {doc.tenders?.map(part => (
                <p key={part.payment_id}>{part.tender.toUpperCase()} · {money(part.amount_paise)}</p>
              ))}
              {(doc.tender_incomplete || (doc.kind === "paid_bill" && !doc.tenders?.length && !doc.tender)) && (
                <p>Payment method unavailable for the full paid amount.</p>
              )}
              <button onClick={() => exportFile(doc.id + ".json", doc)}>Export saved document</button>
              <h3>Print history</h3>
              <label>
                Reason for reprint or recovery
                <input value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              {state.jobs
                .filter((j) => j.documentId === doc.id)
                .map((j) => (
                  <div key={j.id} className="job">
                    {j.copy} · {j.till} · {j.state} {j.reprint && "· REPRINT"}
                    {session.till === j.till && ["uncertain", "dispatching"].includes(j.state) && (
                      <div>
                        <button
                          disabled={!reason.trim()}
                          onClick={() => void run("print_resolve", { jobId: j.id, decision: "observed", reason })}
                        >
                          Copy inspected and found
                        </button>
                        <button
                          disabled={!reason.trim()}
                          onClick={() => void run("print_resolve", { jobId: j.id, decision: "reprint", reason })}
                        >
                          Reprint missing copy
                        </button>
                      </div>
                    )}
                    {session.till === j.till && ["spooled", "resolved"].includes(j.state) && (
                      <button disabled={!reason.trim()} onClick={() => void run("reprint", { jobId: j.id, reason })}>
                        Reprint {j.copy} copy
                      </button>
                    )}
                  </div>
                ))}
            </>
          )}
        </article>
      </div>
      {session.user.role === "admin" && (
        <details>
          <summary>Record a payment reversal</summary>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              try {
                if (
                  await run("refund", {
                    paymentId: f.get("payment"),
                    amountPaise: paise(String(f.get("amount"))),
                    billId: f.get("bill"),
                    reason: f.get("reason")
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
              Payment
              <select name="payment" required>
                <option value="">Choose payment</option>
                {state.payments.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.reference || p.id} · {p.tender} · {money(p.amountPaise)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Bill for shared payment
              <select name="bill">
                <option value="">Single allocation</option>
                {state.bills.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.number}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Returned amount (₹)
              <input inputMode="decimal" name="amount" required />
            </label>
            <label>
              Reversal reason
              <input name="reason" required />
            </label>
            <label className="inline">
              <input type="checkbox" required />
              Money returned to the customer
            </label>
            <button>Record reversal</button>
            <p role="alert">{error}</p>
          </form>
        </details>
      )}
      {session.user.role === "admin" && (
        <details>
          <summary>Issue a sale credit</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              try {
                void run("sale_credit", {
                  billId: f.get("bill"),
                  amountPaise: paise(String(f.get("amount"))),
                  reason: f.get("reason")
                });
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            <label>
              Original bill
              <select name="bill" required>
                <option value="">Choose bill</option>
                {state.bills.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.number} · {b.customer}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Sale credit (₹)
              <input name="amount" required />
            </label>
            <label>
              Adjustment reason
              <input name="reason" required />
            </label>
            <button>Issue sale credit</button>
            <p role="alert">{error}</p>
          </form>
        </details>
      )}
      {session.user.role === "admin" && state.reconciliation.length > 0 && (
        <PaymentExceptions records={state.reconciliation} payments={state.payments} run={run} />
      )}
    </section>
  );
}

import { useEffect, useState } from "react";
import { api, exportFile, money, type Session } from "./client";

type Entry = {
  seq: number;
  id: string;
  kind: "bill" | "payment";
  billNumber: string;
  customer: string;
  amountPaise: number;
  at: string;
  reference: string;
};
type Page = { records: Entry[]; next: number | null };

export function LegacyArchive({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [after, setAfter] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    if (open) {
      api<Page>("legacy?" + new URLSearchParams({ query, after: String(after), limit: "30" }), session.token)
        .then((result) => {
          if (current) {
            setPage(result);
            setError("");
          }
        })
        .catch((err) => {
          if (current) {
            setPage(null);
            setError(String(err));
          }
        });
    }
    return () => {
      current = false;
    };
  }, [session.token, query, after, open]);
  async function download(entry: Entry) {
    try {
      const { record } = await api<{ record: unknown }>(
        "legacy/record?" + new URLSearchParams({ id: entry.id, kind: entry.kind }),
        session.token
      );
      exportFile("legacy-" + entry.kind + "-" + entry.id + ".json", record);
    } catch (err) {
      setError(String(err));
    }
  }
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Historical bills and payments</summary>
      <label>
        Search legacy records
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setAfter(0);
            setPage(null);
          }}
        />
      </label>
      {page && (
        <>
          {page.records.length === 0 && <p>No matching historical records.</p>}
          {page.records.map((entry) => (
            <div key={entry.seq}>
              {entry.at} · {entry.billNumber} · {entry.customer} · {entry.kind} · {money(entry.amountPaise)}{" "}
              <button onClick={() => void download(entry)}>Export original {entry.kind}</button>
            </div>
          ))}
          {after > 0 && <button onClick={() => setAfter(0)}>First results</button>}
          {page.next !== null && <button onClick={() => setAfter(page.next!)}>Next results</button>}
        </>
      )}
      <p role="alert">{error}</p>
    </details>
  );
}

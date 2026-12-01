import { useEffect, useRef, useState } from "react";
import type { Session } from "../types";
import { frameAmount, type Frame, type FrameCommand } from "../frames";
import { framePrintJob, printFrameJob, type FramePrintJob } from "../framePrinter";
import { Modal } from "./Modal";

export function FramePanel({ session, enabled, printScope, submit }: { session: Session; enabled: boolean; printScope: string;
  submit: (command: Omit<FrameCommand,"sessionId" | "expectedRevision">) => Promise<string | undefined> }) {
  const [editor, setEditor] = useState<{ id: string; loser: string; minutes: string } | null>(null);
  const [waiting, setWaiting] = useState(false), [error, setError] = useState("");
  const [players, setPlayers] = useState(false), [opening, setOpening] = useState(false);
  const [printMessage, setPrintMessage] = useState("");
  const busy = useRef(false), job = useRef<FramePrintJob | null>(null);
  const [preview, setPreview] = useState<FramePrintJob | null>(null);
  const [printing, setPrinting] = useState(false);
  const printKey = "bp-frame-print/" + printScope + "/" + session.id;
  const [uncertain, setUncertain] = useState(() => !!localStorage.getItem(printKey));
  const frames = session.frameState?.frames.filter(f => !f.removed) ?? [];
  const pending = session.frameState?.pending;
  useEffect(() => { if (opening && pending) { setEditor({ id: pending.id, loser: pending.loser, minutes: String(pending.durationMinutes) }); setOpening(false); } }, [opening, pending]);
  const edit = (f: Frame) => { setError(""); setEditor({ id: f.id, loser: f.loser, minutes: String(f.durationMinutes) }); };
  async function run(command: Omit<FrameCommand,"sessionId" | "expectedRevision">) {
    if (busy.current) return false;
    busy.current = true; setWaiting(true); setError("");
    try { const message = await submit(command); if (message) { setError(message); return false; } return true; }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to confirm frame."); return false; }
    finally { busy.current = false; setWaiting(false); }
  }
  async function begin() {
    setOpening(true);
    if (!await run({ action: "begin", at: new Date().toISOString(), frameId: crypto.randomUUID(), participantsConfirmed: players })) setOpening(false);
  }
  async function print() {
    if (printing || session.status !== "paused" || pending || !frames.length) return;
    setPrinting(true);
    // Keep one immutable identity for an uncertain dispatch, including after reload.
    const key = printKey;
    try {
      const stored = localStorage.getItem(key);
      if (stored) { setUncertain(true); setPrintMessage("A previous print may already have reached the printer. Check the paper before printing another slip."); return; }
      job.current = framePrintJob(frames);
      localStorage.setItem(key, job.current.id); setUncertain(true);
      const state = await printFrameJob(job.current);
      if (state !== "uncertain") { localStorage.removeItem(key); setUncertain(false); }
      if (state === "unavailable" || state === "unsupported" || state === "unsent") setPreview(job.current);
      setPrintMessage(state === "accepted" ? "Sent to printer. Check the printed slip." : state === "unsupported" ? "Update this till's printer helper for frame slips." : state === "uncertain" ? "Printing is uncertain. Check the paper; this action will not be retried automatically." : "Printer unavailable or slip not sent. You may try again.");
    } catch { setPrintMessage("Unable to safely record the print job. Check the printer before trying again."); }
    finally { setPrinting(false); }
  }
  const selected = pending?.id === editor?.id ? pending : frames.find(f => f.id === editor?.id);
  let amount: number | undefined;
  try { if (editor && selected) amount = frameAmount(Number(editor.minutes), selected.hourlyRate); } catch { /* invalid input disables save */ }
  return <section aria-label="Frames" className="panel">
    <h3>Frames</h3>
    {session.status === "active" && enabled && <>
      <label><input type="checkbox" checked={players} onChange={e => setPlayers(e.target.checked)} /> Two or more players are playing</label>
      <button type="button" disabled={!players || waiting} onClick={() => void begin()}>Frame break</button>
    </>}
    {pending && <button type="button" disabled={waiting} onClick={() => edit(pending)}>Finish pending frame</button>}
    {frames.map(f => <div key={f.id} className="session-item-row"><span>{f.loser} · {Number(f.durationMinutes.toFixed(6))} min · ₹{f.amount.toFixed(2)}</span>
      {session.status === "paused" && <span><button type="button" disabled={waiting} onClick={() => edit(f)}>Edit frame</button>
        <button type="button" disabled={waiting} onClick={() => { if (window.confirm("Remove this frame from the player slip? The venue bill will not change.")) void run({ action: "remove", at: new Date().toISOString(), frameId: f.id }); }}>Remove frame</button></span>}</div>)}
    {session.status === "paused" && frames.length > 0 && <button type="button" disabled={waiting || printing || !!pending} onClick={() => void print()}>Print frames</button>}
    {preview && <Modal title="Frame slip" onClose={() => setPreview(null)}>
      <article aria-label="Player settlement slip" className="frame-slip-preview">
        <table><tbody>{preview.rows.map((row, index) => <tr key={index}><td>{row.loser}</td><td>{Number(row.minutes.toFixed(6))} min</td><td>₹{row.amount.toFixed(2)}</td></tr>)}</tbody></table>
      </article>
    </Modal>}
    {printMessage && <p role="status">{printMessage}</p>}
    {uncertain && !printing && <button type="button" onClick={() => {
      if (window.confirm("Have you checked the paper and printer queue? Allowing another slip can print a duplicate. Nothing prints until you choose Print frames.")) {
        localStorage.removeItem(printKey); setUncertain(false); setPrintMessage("Previous uncertain print checked. You can now print a new slip if needed.");
      }
    }}>I checked the printer — allow another slip</button>}
    {error && <p role="alert">{error}</p>}
    {(editor || opening) && <Modal title="Frame break" onClose={() => { setEditor(null); setOpening(false); }}>
      {opening && !editor ? <p>Pausing and recording the frame…</p> : editor && <form onSubmit={e => { e.preventDefault(); void run({ action: "save", at: new Date().toISOString(), frameId: editor.id, loser: editor.loser, durationMinutes: Number(editor.minutes) }).then(ok => { if (ok) setEditor(null); }); }}>
        <label>Losing player<input autoFocus value={editor.loser} maxLength={100} onChange={e => setEditor({ ...editor, loser: e.target.value })} /></label>
        <label>Frame duration (minutes)<input type="number" step="any" min="0" max="10080" value={editor.minutes} onChange={e => setEditor({ ...editor, minutes: e.target.value })} /></label>
        <p>Amount: {amount === undefined ? "Enter a valid duration" : "₹" + amount.toFixed(2)}</p>
        <p>Only the player slip changes. The session stays paused.</p>
        <button type="button" disabled={waiting} onClick={() => setEditor(null)}>Cancel</button>
        <button type="submit" disabled={waiting || !editor.loser.trim() || amount === undefined}>Save frame</button>
      </form>}
    </Modal>}
  </section>;
}

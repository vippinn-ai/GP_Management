import { useEffect, useRef, useState } from "react";
import type { Session } from "../types";
import { frameAmount, type Frame, type FrameCommand } from "../frames";
import { framePrintJob, printFrameJob, type FramePrintJob } from "../framePrinter";
import { tryAllocateFrames, settlementChanges } from "../frameSettlement";
import { readFrameSlips, saveFrameSlip, type SavedFrameSlip } from "../frameSlipHistory";
import { Modal } from "./Modal";

function SlipRows({ job }: { job: FramePrintJob }) {
  const duration = job.rows.reduce((sum, row) => sum + row.minutes, 0);
  const paise = job.rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0);
  const settlement = job.rows.reduce((sum, row) => sum + row.settleRupees, 0);
  return (
    <article aria-label="Player settlement slip" className="frame-slip-preview">
      <table>
        <thead>
          <tr>
            {["Player", "Duration", "Calculated", "Settle"].map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {job.rows.map((row, index) => (
            <tr key={index}>
              <td>{row.loser}</td>
              <td>{Number(row.minutes.toFixed(6))} min</td>
              <td>₹{row.amount.toFixed(2)}</td>
              <td>₹{row.settleRupees}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Combined</th>
            <td>{Number(duration.toFixed(6))} min</td>
            <td>₹{(paise / 100).toFixed(2)}</td>
            <td>₹{settlement}</td>
          </tr>
        </tfoot>
      </table>
    </article>
  );
}

export function FramePanel({
  session,
  enabled,
  allowDiscard = false,
  printScope,
  onResume,
  resumeDisabled = false,
  submit
}: {
  session: Session;
  enabled: boolean;
  allowDiscard?: boolean;
  printScope: string;
  onResume: () => void;
  resumeDisabled?: boolean;
  submit: (command: Omit<FrameCommand, "sessionId" | "expectedRevision">) => Promise<string | undefined>;
}) {
  const [editor, setEditor] = useState<{ id: string; loser: string; minutes: string } | null>(null);
  const [waiting, setWaiting] = useState(false),
    [error, setError] = useState("");
  const [confirmedStart, setConfirmedStart] = useState<string | null>(null),
    [opening, setOpening] = useState(false);
  const [printMessage, setPrintMessage] = useState("");
  const busy = useRef(false),
    printBusy = useRef(false);
  const [preview, setPreview] = useState<FramePrintJob | null>(null);
  const [history, setHistory] = useState<SavedFrameSlip[] | null>(null);
  const [printing, setPrinting] = useState(false);
  const printKey = "bp-frame-print/" + printScope + "/" + session.id;
  const [uncertain, setUncertain] = useState(() => !!localStorage.getItem(printKey));
  const frames = session.frameState?.frames.filter((f) => !f.removed) ?? [];
  const savedAllocations = tryAllocateFrames(frames);
  const allocations = savedAllocations ?? [];
  const pending = session.frameState?.pending;
  const frameStart = session.frameState?.currentStartedAt ?? session.startedAt;
  const players = confirmedStart === frameStart;
  useEffect(() => {
    if (opening && pending) {
      setEditor({ id: pending.id, loser: pending.loser, minutes: String(pending.durationMinutes) });
      setOpening(false);
    }
  }, [opening, pending]);
  const edit = (f: Frame) => {
    setError("");
    setEditor({ id: f.id, loser: f.loser, minutes: String(f.durationMinutes) });
  };
  async function run(command: Omit<FrameCommand, "sessionId" | "expectedRevision">) {
    if (busy.current) return false;
    busy.current = true;
    setWaiting(true);
    setError("");
    try {
      const message = await submit(command);
      if (message) {
        setError(message);
        return false;
      }
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to confirm frame.");
      return false;
    } finally {
      busy.current = false;
      setWaiting(false);
    }
  }
  async function begin() {
    setOpening(true);
    if (
      !(await run({
        action: "begin",
        at: new Date().toISOString(),
        frameId: crypto.randomUUID(),
        participantsConfirmed: players
      }))
    )
      setOpening(false);
  }
  async function discardPending() {
    if (!pending || !allowDiscard || !window.confirm("Discard this frame break and continue the game clock as if it never paused?")) return;
    if (await run({action: "discard", frameId: pending.id, at: new Date().toISOString()})) {
      setEditor(null);
      setOpening(false);
      setConfirmedStart(null);
    }
  }
  const discardButton = pending && allowDiscard && <button type="button" disabled={waiting} onClick={() => void discardPending()}>Discard frame break</button>;
  async function print() {
    if (printBusy.current || session.status !== "paused" || pending || !frames.length) return;
    printBusy.current = true;
    setPrinting(true);
    // Keep one immutable identity for an uncertain dispatch, including after reload.
    const key = printKey;
    try {
      const stored = localStorage.getItem(key);
      if (stored) {
        setUncertain(true);
        setPrintMessage(
          "A previous print may already have reached the printer. Check the paper before printing another slip."
        );
        return;
      }
      const job = framePrintJob(frames);
      localStorage.setItem(key, job.id);
      setUncertain(true);
      try {
        await saveFrameSlip(key, job);
      } catch {
        if (localStorage.getItem(key) === job.id) localStorage.removeItem(key);
        setUncertain(!!localStorage.getItem(key));
        setPreview(job);
        setPrintMessage("Preview only. This till could not save a copy. Check browser storage before printing.");
        return;
      }
      const state = await printFrameJob(job);
      if (state !== "uncertain" && localStorage.getItem(key) === job.id) {
        localStorage.removeItem(key);
        setUncertain(false);
      }
      if (state === "unavailable" || state === "unsupported" || state === "unsent") setPreview(job);
      setPrintMessage(
        state === "accepted"
          ? "Sent to printer. Check the printed slip."
          : state === "unsupported"
            ? "Update this till's printer helper for frame slips."
            : state === "uncertain"
              ? "Printing is uncertain. Check the paper; this action will not be retried automatically."
              : "Printer unavailable or slip not sent. You may try again."
      );
    } catch {
      setPrintMessage("Unable to safely record the print job. Check the printer before trying again.");
    } finally {
      printBusy.current = false;
      setPrinting(false);
    }
  }
  const selected = pending?.id === editor?.id ? pending : frames.find((f) => f.id === editor?.id);
  let amount: number | undefined;
  try {
    if (editor && selected) amount = frameAmount(Number(editor.minutes), selected.hourlyRate);
  } catch {
    /* invalid input disables save */
  }
  const editedFrame =
    selected && editor && amount !== undefined
      ? {
          ...selected,
          loser: editor.loser.trim(),
          amount,
          durationMinutes: Number(editor.minutes)
        }
      : undefined;
  const projected = editedFrame
    ? tryAllocateFrames(
        selected === pending ? [...frames, editedFrame] : frames.map((f) => (f.id === editedFrame.id ? editedFrame : f))
      )
    : [];
  const changes = selected && projected ? settlementChanges(allocations, projected, selected.id) : [];
  async function openHistory() {
    try {
      setHistory(await readFrameSlips(printKey));
    } catch {
      setError("Unable to read earlier slips on this till.");
    }
  }
  function removeFrame(f: Frame) {
    const next = tryAllocateFrames(frames.filter((row) => row.id !== f.id)) ?? [];
    const effects = settlementChanges(allocations, next, f.id);
    const prompt = ["Remove " + f.loser + "’s frame?", ...effects, "Issue a revised slip after this change."].join(
      "\n"
    );
    if (window.confirm(prompt)) void run({ action: "remove", at: new Date().toISOString(), frameId: f.id });
  }
  return (
    <section aria-label="Frames" className="panel">
      <h3>Frames</h3>
      {!savedAllocations && <p role="alert">Frame settlement unavailable. Check the saved frame prices.</p>}
      {session.status === "paused" && enabled && !pending && (
        session.frameState?.awaitingResume && frames.length > 0 ? (
          <div>
            <p aria-live="polite">
              <strong>Frame saved. Game paused.</strong> Resume the game when players start their next frame.
            </p>
            <button type="button" className="secondary-button session-action-button is-resume"
              disabled={resumeDisabled || waiting || printing || !!editor} onClick={onResume}>
              Resume Game
            </button>
          </div>
        ) : (
          <p>Resume play before starting another frame.</p>
        )
      )}
      {session.status === "active" && enabled && (
        <>
          <label>
            <input type="checkbox" checked={players} onChange={(e) => setConfirmedStart(e.target.checked ? frameStart : null)} /> Two or more
            players are playing
          </label>
          <button type="button" disabled={!players || waiting} onClick={() => void begin()}>
            Frame break
          </button>
        </>
      )}
      {pending && (
        <button type="button" disabled={waiting} onClick={() => edit(pending)}>
          Finish pending frame
        </button>
      )}
      {discardButton}
      {allocations.map(({ frame: f, settleRupees }) => (
        <div key={f.id} className="session-item-row">
          <span>
            {f.loser} · {Number(f.durationMinutes.toFixed(6))} min · Calculated ₹{f.amount.toFixed(2)} · Settle ₹
            {settleRupees}
          </span>
          {session.status === "paused" && (
            <span>
              <button type="button" disabled={waiting} onClick={() => edit(f)}>
                Edit frame
              </button>
              <button type="button" disabled={waiting} onClick={() => removeFrame(f)}>
                Remove frame
              </button>
            </span>
          )}
        </div>
      ))}
      {session.status === "paused" && frames.length > 0 && (
        <button type="button" disabled={waiting || printing || !!pending || !savedAllocations} onClick={() => void print()}>
          Print frames
        </button>
      )}
      {preview && (
        <Modal title="Frame slip" onClose={() => setPreview(null)}>
          <SlipRows job={preview} />
        </Modal>
      )}
      {session.status === "paused" && !!session.frameState?.frames.length && (
        <button type="button" onClick={() => void openHistory()}>
          Previous slips on this till
        </button>
      )}
      {history && (
        <Modal title="Previous slips on this till" onClose={() => setHistory(null)}>
          {history.length === 0 && <p>No slips saved for this session by this operator.</p>}
          {history.map((slip) => {
            const current = allocations.map(({ frame, settleRupees }) => ({
              loser: frame.loser,
              minutes: frame.durationMinutes,
              amount: frame.amount,
              settleRupees
            }));
            const matches =
              slip.job.rows.length === current.length &&
              slip.job.rows.every(
                (row, i) =>
                  row.loser === current[i].loser &&
                  row.minutes === current[i].minutes &&
                  row.amount === current[i].amount &&
                  row.settleRupees === current[i].settleRupees
              );
            return (
              <details key={slip.digest}>
                <summary>
                  {matches ? "Current version" : "Earlier version"} · {new Date(slip.preparedAt).toLocaleString()}
                </summary>
                <SlipRows job={slip.job} />
              </details>
            );
          })}
        </Modal>
      )}
      {printMessage && <p role="status">{printMessage}</p>}
      {uncertain && !printing && (
        <button
          type="button"
          onClick={() => {
            if (
              window.confirm(
                "Have you checked the paper and printer queue? Allowing another slip can print a duplicate. Nothing prints until you choose Print frames."
              )
            ) {
              localStorage.removeItem(printKey);
              setUncertain(false);
              setPrintMessage("Previous uncertain print checked. You can now print a new slip if needed.");
            }
          }}
        >
          I checked the printer — allow another slip
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {(editor || opening) && (
        <Modal
          title="Frame break"
          onClose={() => {
            setEditor(null);
            setOpening(false);
          }}
        >
          {opening && !editor ? (
            <p>Pausing and recording the frame…</p>
          ) : (
            editor && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run({
                    action: "save",
                    at: new Date().toISOString(),
                    frameId: editor.id,
                    loser: editor.loser,
                    durationMinutes: Number(editor.minutes)
                  }).then((ok) => {
                    if (ok) setEditor(null);
                  });
                }}
              >
                <label>
                  Losing player
                  <input
                    autoFocus
                    value={editor.loser}
                    maxLength={100}
                    onChange={(e) => setEditor({ ...editor, loser: e.target.value })}
                  />
                </label>
                <label>
                  Frame duration (minutes)
                  <input
                    type="number"
                    step="any"
                    min="0"
                    max="10080"
                    value={editor.minutes}
                    onChange={(e) => setEditor({ ...editor, minutes: e.target.value })}
                  />
                </label>
                <p>
                  {amount === undefined || !projected
                    ? "Enter a valid duration"
                    : "Calculated ₹" +
                      amount.toFixed(2) +
                      " at ₹" +
                      selected?.hourlyRate +
                      "/hour · Settle ₹" +
                      projected.find((row) => row.frame.id === selected?.id)?.settleRupees}
                </p>
                {changes.length > 0 && (
                  <aside aria-label="Settlement changes">
                    <strong>Saving changes these later settlements</strong>
                    <ul>
                      {changes.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </aside>
                )}
                {selected && selected !== pending && <p>Issue a revised slip after correcting a saved frame.</p>}
                <p>Only the player slip changes. The session stays paused.</p>
                <button type="button" disabled={waiting} onClick={() => setEditor(null)}>
                  {allowDiscard && pending?.id === editor.id ? "Keep pending" : "Cancel"}
                </button>
                {pending?.id === editor.id && discardButton}
                <button type="submit" disabled={waiting || !editor.loser.trim() || amount === undefined || !projected}>
                  Save frame
                </button>
              </form>
            )
          )}
        </Modal>
      )}
    </section>
  );
}

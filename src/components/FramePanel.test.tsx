import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { saveFrameSlip } from "../frameSlipHistory";
import { FramePanel } from "./FramePanel";
import { printFrameJob, type FramePrintState } from "../framePrinter";

vi.mock("../framePrinter", async importOriginal => ({
  ...await importOriginal<typeof import("../framePrinter")>(),
  printFrameJob: vi.fn()
}));
vi.mock("../frameSlipHistory", () => ({ saveFrameSlip: vi.fn().mockResolvedValue(undefined), readFrameSlips: vi.fn().mockResolvedValue([]) }));
const print = vi.mocked(printFrameJob);
const key = "bp-frame-print/org/operator/session";
function session(): Session {
  return { id: "session", stationId: "pool", stationNameSnapshot: "Pool", mode: "timed", status: "paused",
    startedAt: "2026-12-01T08:00:00Z", playMode: "group", ltpEligible: false, pricingSnapshot: [], items: [], pauseLogIds: [],
    frameState: { currentStartedAt: "2026-12-01T08:00:00Z", awaitingResume: true, frames: [
      { id: "frame", startedAt: "2026-12-01T08:00:00Z", endedAt: "2026-12-01T08:10:30Z", measuredMinutes: 10.5,
        durationMinutes: 10.5, hourlyRate: 120, amount: 21, loser: "B <script>" }
    ] } };
}
const props = () => ({ session: session(), enabled: true, printScope: "org/operator", onResume: vi.fn(), submit: vi.fn() });
beforeEach(() => { localStorage.clear(); print.mockReset(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Resuming after a saved frame", () => {
  it("resumes explicitly and restores the frame controls when play becomes active", () => {
    const values = props();
    const first = session();
    first.status = "active";
    delete first.frameState;
    const view = render(<FramePanel {...values} session={first} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Frame break" })).toBeEnabled();
    view.rerender(<FramePanel {...values} resumeDisabled />);
    const resume = screen.getByRole("button", { name: "Resume Game" });
    expect(screen.getByText("Frame saved. Game paused.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Frame break" })).toBeNull();
    expect(resume).toBeDisabled();
    fireEvent.click(resume);
    expect(values.onResume).not.toHaveBeenCalled();
    view.rerender(<FramePanel {...values} />);
    fireEvent.click(resume);
    expect(values.onResume).toHaveBeenCalledTimes(1);
    expect(values.submit).not.toHaveBeenCalled();

    const active = session();
    active.status = "active";
    active.frameState!.awaitingResume = false;
    active.frameState!.currentStartedAt = "2026-12-01T08:15:00Z";
    view.rerender(<FramePanel {...values} session={active} />);
    expect(screen.queryByRole("button", { name: "Resume Game" })).toBeNull();
    expect(screen.getByRole("button", { name: "Frame break" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Frame break" })).toBeEnabled();
  });

  it("does not offer a saved-frame resume for pending, ordinary, disabled or removed frames", () => {
    const values = props();
    const view = render(<FramePanel {...values} enabled={false} />);
    const resume = () => screen.queryByRole("button", { name: "Resume Game" });
    expect(resume()).toBeNull();
    const paused = session();
    paused.frameState!.awaitingResume = false;
    view.rerender(<FramePanel {...values} session={paused} />);
    expect(resume()).toBeNull();
    const pending = session();
    pending.frameState!.pending = { ...pending.frameState!.frames[0], id: "next" };
    view.rerender(<FramePanel {...values} session={pending} />);
    expect(resume()).toBeNull();
    expect(screen.getByRole("button", { name: "Finish pending frame" })).toBeEnabled();
    const removed = session();
    removed.frameState!.frames[0].removed = true;
    view.rerender(<FramePanel {...values} session={removed} />);
    expect(resume()).toBeNull();
  });
});

describe("FramePanel printer fallback", () => {
  it.each(["unavailable", "unsupported", "unsent"] as FramePrintState[])("shows only the calculated and settlement fields when %s", async state => {
    print.mockResolvedValue(state);
    const values = props();
    const view = render(<FramePanel {...values} />);
    fireEvent.click(screen.getByRole("button", { name: "Print frames" }));
    const dialog = await screen.findByRole("dialog", { name: "Frame slip" });
    const slip = within(dialog).getByRole("article", { name: "Player settlement slip" });
    expect(within(slip.querySelector("tbody")!).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["B <script>", "10.5 min", "₹21.00", "₹21"]);
    expect(slip.querySelector("tfoot")).toHaveTextContent("Combined10.5 min₹21.00₹21");
    expect(slip.querySelector("script,img,header,footer")).toBeNull();
    expect(values.submit).not.toHaveBeenCalled();
    expect(print).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(key)).toBeNull();
    const later = session(); later.frameState!.frames[0].loser = "C";
    view.rerender(<FramePanel {...values} session={later} />);
    expect(within(slip).getAllByRole("cell")[0]).toHaveTextContent("B <script>");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Frame slip" })).toBeNull();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("shows the downstream effect before confirming removal, including for repeated names", async () => {
    const values = props();
    const sample = values.session.frameState!.frames[0];
    values.session.frameState!.frames = ["first", "second"].map(id => ({
      ...sample, id, loser: "B", amount: 10.49, durationMinutes: 10.49, hourlyRate: 60
    }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<FramePanel {...values} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove frame" })[0]);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("B: ₹11 → ₹10"));
    expect(values.submit).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove frame" })[0]);
    await vi.waitFor(() => expect(values.submit).toHaveBeenCalledWith(expect.objectContaining({action:"remove",frameId:"first"})));
  });

  it("shows a preview and avoids dispatch if the till cannot archive the job", async () => {
    vi.mocked(saveFrameSlip).mockRejectedValueOnce(new Error("storage full"));
    render(<FramePanel {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Print frames" }));
    await screen.findByRole("dialog", { name: "Frame slip" });
    expect(screen.getByRole("status")).toHaveTextContent("Preview only");
    expect(print).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("does not offer fallback or dispatch twice while the first print is unresolved", async () => {
    let finish!: (state: FramePrintState) => void;
    print.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<FramePanel {...props()} />);
    const button = screen.getByRole("button", { name: "Print frames" });
    fireEvent.click(button); fireEvent.click(button);
    expect(button).toBeDisabled();
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "Frame slip" })).toBeNull();
    await act(async () => finish("accepted"));
    expect(screen.getByRole("status")).toHaveTextContent("Sent to printer");
    expect(screen.queryByRole("dialog", { name: "Frame slip" })).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("retains an uncertain print across reload and requires explicit paper-check resolution without auto-printing", async () => {
    print.mockResolvedValue("uncertain");
    const view = render(<FramePanel {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Print frames" }));
    await screen.findByText(/Printing is uncertain/);
    expect(screen.queryByRole("dialog", { name: "Frame slip" })).toBeNull();
    expect(localStorage.getItem(key)).toBeTruthy();
    expect(localStorage.getItem(key)).not.toContain("B");
    view.unmount();
    render(<FramePanel {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Print frames" }));
    expect(print).toHaveBeenCalledTimes(1);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: /I checked the printer/ }));
    expect(localStorage.getItem(key)).toBeNull();
    expect(print).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Frame slip" })).toBeNull();
  });
});

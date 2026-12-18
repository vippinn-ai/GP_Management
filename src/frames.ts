import type { AppData, Session, SessionPauseLog, Station } from "./types";
import { getLockedSessionRate } from "./pricing";

export interface Frame {
  id: string;
  startedAt: string;
  endedAt: string;
  measuredMinutes: number;
  durationMinutes: number;
  loser: string;
  hourlyRate: number;
  amount: number;
  removed?: boolean;
}
export interface FrameState {
  currentStartedAt: string;
  pending?: Frame;
  awaitingResume?: boolean;
  frames: Frame[];
}
export interface FrameCommand {
  sessionId: string;
  expectedRevision?: string;
  action: "begin" | "save" | "remove" | "discard";
  at: string;
  frameId: string;
  participantsConfirmed?: boolean;
  loser?: string;
  durationMinutes?: number;
}
export const frameEligible = (session: Session, station?: Station) =>
  session.mode === "timed" && session.playMode === "group" && station?.frameBreakEnabled === true && session.status !== "closed";
export function frameMinutes(start: string, end: string, pauses: SessionPauseLog[]): number {
  const from = Date.parse(start), to = Date.parse(end);
  let intervals: [number, number][] = [[from, to]];
  for (const pause of pauses) {
    const a = Date.parse(pause.pausedAt), b = Date.parse(pause.resumedAt ?? end);
    intervals = intervals.flatMap(([x, y]) => b <= x || a >= y ? [[x, y]] :
      [[x, Math.min(y, a)], [Math.max(x, b), y]].filter(([l, r]) => r > l) as [number, number][]);
  }
  return Math.max(0, intervals.reduce((n, [a, b]) => n + b - a, 0) / 60000);
}
// Match PostgreSQL numeric arithmetic on the JSON decimals used by the frame RPC.
function decimalParts(value: number) {
  const [coefficient, exponent = "0"] = String(value).toLowerCase().split("e");
  const [whole, fraction = ""] = coefficient.split(".");
  return { digits: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

export function frameAmount(minutes: number, rate: number) {
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 10080 || !Number.isFinite(rate) || rate < 0)
    throw new Error("Enter a valid duration in minutes (greater than zero, up to 10080).");
  const time = decimalParts(minutes), price = decimalParts(rate);
  const scale = time.scale + price.scale;
  const numerator = time.digits * price.digits * 100n * 10n ** BigInt(Math.max(0, -scale));
  const denominator = 60n * 10n ** BigInt(Math.max(0, scale));
  const paise = Number((2n * numerator + denominator) / (2n * denominator));
  if (!Number.isSafeInteger(paise)) throw new Error("Frame price exceeds the supported settlement range.");
  return paise / 100;
}
export function applyFrameCommand(data: AppData, command: FrameCommand) {
  const session = data.sessions.find(s => s.id === command.sessionId);
  if (!session || session.status === "closed" || session.playMode !== "group" || (command.action === "begin" && !frameEligible(session, data.stations.find(s => s.id === session.stationId)))) throw new Error("Frame breaks require an enabled snooker/pool station and Group play.");
  const state = session.frameState ?? { currentStartedAt: session.startedAt, frames: [] };
  if (command.action === "begin") {
    if (session.status !== "active" || state.pending || state.awaitingResume || !command.participantsConfirmed) throw new Error("Confirm two or more players and finish the previous frame first.");
    if (state.frames.length >= 500) throw new Error("This session has reached 500 frames.");
    const minutes = frameMinutes(state.currentStartedAt, command.at, data.sessionPauseLogs.filter(p => p.sessionId === session.id));
    const rate = getLockedSessionRate(session)?.hourlyRate ?? 0;
    state.pending = { id: command.frameId, startedAt: state.currentStartedAt, endedAt: command.at, measuredMinutes: minutes,
      durationMinutes: minutes, loser: "", hourlyRate: rate, amount: minutes > 0 ? frameAmount(minutes, rate) : 0 };
    const pause = { id: "frame-pause-" + command.frameId, sessionId: session.id, pausedAt: command.at };
    data.sessionPauseLogs.push(pause); session.pauseLogIds.push(pause.id); session.status = "paused";
  } else if (command.action === "discard") {
    const pauseId = "frame-pause-" + command.frameId;
    const pause = data.sessionPauseLogs.find(p => p.id === pauseId && p.sessionId === session.id);
    if (session.status !== "paused" || state.pending?.id !== command.frameId || !pause || pause.resumedAt ||
        !session.pauseLogIds.includes(pauseId) || data.sessionPauseLogs.some(p => p.sessionId === session.id && p.id !== pauseId && !p.resumedAt)) {
      throw new Error("The pending frame or its pause has changed. Reopen this session.");
    }
    // Undo the mistaken break. Preserve the original frame start and all genuine pauses.
    data.sessionPauseLogs = data.sessionPauseLogs.filter(p => p !== pause);
    session.pauseLogIds = session.pauseLogIds.filter(id => id !== pauseId);
    delete state.pending;
    session.status = "active";
  } else {
    if (session.status !== "paused") throw new Error("Pause the session before changing frames.");
    const frame = state.pending?.id === command.frameId ? state.pending : state.frames.find(f => f.id === command.frameId && !f.removed);
    if (!frame) throw new Error("This frame is no longer available.");
    if (command.action === "remove") {
      if (frame === state.pending) throw new Error("Save the pending frame before removing it.");
      frame.removed = true;
    } else {
      const name = command.loser?.trim() ?? "";
      if (!name || name.length > 100 || /[\r\n\x00-\x1f]/.test(name)) throw new Error("Enter the losing player's name (up to 100 characters).");
      frame.amount = frameAmount(command.durationMinutes!, frame.hourlyRate);
      frame.durationMinutes = command.durationMinutes!; frame.loser = name;
      if (frame === state.pending) { state.frames.push(frame); delete state.pending; state.awaitingResume = true; }
    }
  }
  session.frameState = state;
}
export function resumeFrame(session: Session, at: string) {
  if (session.frameState?.pending) throw new Error("Save the pending frame before resuming.");
  if (session.frameState?.awaitingResume) {
    session.frameState.currentStartedAt = at;
    session.frameState.awaitingResume = false;
  }
}

import { useEffect, useState } from "react";
import type { Session, SessionPauseLog } from "../types";

const PAUSE_OVERTIME_MS = 10 * 60 * 1000;

export function usePauseClock() {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return nowMs;
}

export function getPauseInfo(session: Session | undefined, sessionPauseLogs: SessionPauseLog[], nowMs: number) {
  if (!session || session.status !== "paused") {
    return { isOvertime: false, elapsedText: "" };
  }
  const openLog = sessionPauseLogs.find((log) => log.sessionId === session.id && !log.resumedAt);
  if (!openLog) {
    return { isOvertime: false, elapsedText: "" };
  }
  const elapsedMs = nowMs - new Date(openLog.pausedAt).getTime();
  const minutes = Math.floor(elapsedMs / 60_000);
  const elapsedText = minutes < 1 ? "Paused <1m" : `Paused ${minutes}m`;
  return { isOvertime: elapsedMs >= PAUSE_OVERTIME_MS, elapsedText };
}

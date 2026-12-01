import type { AppData } from "../types";
export interface SessionRejectionReceipt {
  sessionId: string;
  endedAt: string;
  reason: string;
  pauseIds: string[];
}

// These fields are written together by commit_session_rejection. The audit text and
// other session fields remain owned by the authoritative read.
export function applySessionRejectionReceipt(data: AppData, receipt: SessionRejectionReceipt): AppData {
  return { ...data, sessions: data.sessions.map(s => s.id !== receipt.sessionId ? s : {
    ...s, status: "closed", closedBillId: undefined, closeDisposition: "rejected",
    closeReason: receipt.reason, endedAt: receipt.endedAt, continuedFromSessionIds: []
  }), sessionPauseLogs: data.sessionPauseLogs.map(log =>
    log.sessionId === receipt.sessionId && receipt.pauseIds.includes(log.id) ? { ...log, resumedAt: receipt.endedAt } : log) };
}

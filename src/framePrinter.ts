import { useReceiptPreview } from "./printerTransport";
import type { Frame } from "./frames";
import { allocateFrames } from "./frameSettlement";
export type FramePrintState = "accepted" | "unavailable" | "unsupported" | "unsent" | "uncertain";
const helper = "http://127.0.0.1:18765";
export interface FramePrintJob {
  id: string;
  version: 2;
  rows: { loser: string; minutes: number; amount: number; settleRupees: number }[];
}
export function framePrintJob(frames: Frame[], id: string = crypto.randomUUID()): FramePrintJob {
  return { id, version: 2, rows: allocateFrames(frames).map(({ frame, calculatedPaise, settleRupees }) => ({
    loser: frame.loser, minutes: frame.durationMinutes, amount: calculatedPaise / 100, settleRupees
  })) };
}
export async function printFrameJob(job: FramePrintJob): Promise<FramePrintState> {
  if (useReceiptPreview()) return "unavailable";
  const options: RequestInit = { cache: "no-store", credentials: "omit", redirect: "error" };
  let token: string;
  try {
    const response = await fetch(helper + "/status", { ...options, signal: AbortSignal.timeout(10000) });
    if (!response.ok) return "unavailable";
    const status = await response.json();
    // Old helpers must never receive a job whose second amount they cannot print.
    if (!Array.isArray(status.capabilities) || !status.capabilities.includes("frame-slip-v2")) return "unsupported";
    if (status.ready !== true || typeof status.token !== "string" || !status.token) return "unavailable";
    token = status.token;
  } catch { return "unavailable"; }
  try {
    const response = await fetch(helper + "/frame-slip", { ...options, method: "POST", signal: AbortSignal.timeout(90000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(job) });
    const result = await response.json();
    if (response.ok && result.accepted === true && result.version === 2) return "accepted";
    if (result.accepted !== true && (result.state === "unavailable" || result.state === "unsent")) return result.state;
  } catch { /* The OS may have printed before the response was lost. */ }
  return "uncertain";
}

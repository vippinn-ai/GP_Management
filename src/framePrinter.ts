import type { Frame } from "./frames";
export type FramePrintState = "accepted" | "unavailable" | "unsupported" | "unsent" | "uncertain";
const helper = "http://127.0.0.1:18765";
export interface FramePrintJob { id: string; rows: { loser: string; minutes: number; amount: number }[] }
export function framePrintJob(frames: Frame[], id = crypto.randomUUID()): FramePrintJob {
  return { id, rows: frames.filter(f => !f.removed).map(f => ({ loser: f.loser, minutes: f.durationMinutes, amount: f.amount })) };
}
export async function printFrameJob(job: FramePrintJob): Promise<FramePrintState> {
  const options: RequestInit = { cache: "no-store", credentials: "omit", redirect: "error" };
  let token: string;
  try {
    const response = await fetch(helper + "/status", { ...options, signal: AbortSignal.timeout(10000) });
    if (!response.ok) return "unavailable";
    const status = await response.json();
    if (!status.capabilities?.includes("frame-slip-v1")) return "unsupported";
    if (!status.ready || typeof status.token !== "string") return "unavailable";
    token = status.token;
  } catch { return "unavailable"; }
  try {
    const response = await fetch(helper + "/frame-slip", { ...options, method: "POST", signal: AbortSignal.timeout(90000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(job) });
    const result = await response.json();
    if (response.ok && result.accepted === true) return "accepted";
    if (result.state === "unavailable" || result.state === "unsent") return result.state;
  } catch { /* The OS may have printed before the response was lost. */ }
  return "uncertain";
}

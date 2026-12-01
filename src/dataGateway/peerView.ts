import { recordPeerCheck } from "../peerTelemetry";
import { getSupabaseClient } from "../backend";
import { buildNormalizedBillRegisterPage, getBusinessDayIssuedAtRange, type NormalizedBillRegisterQuery } from "./normalizedBillRegister";
import { buildNormalizedLiveData } from "./normalizedReads";
import type { AppData } from "../types";

async function readProjection(org: string, view: "floor" | "register", query: Record<string, unknown>, digest: string | null, signal: AbortSignal) {
  const started = performance.now();
  const timeout = AbortSignal.timeout(8000);
  const { data, error } = await getSupabaseClient().rpc("read_peer_view", {
    p_org: org, p_view: view, p_query: query, p_digest: digest
  }).abortSignal(AbortSignal.any([signal, timeout]));
  if (error) {
    if (!signal.aborted) recordPeerCheck(view, started, "error");
    throw error;
  }
  if (!data || typeof data.digest !== "string" || !/^[a-f0-9]{64}$/.test(data.digest) ||
      (data.projection === null && data.digest !== digest)) throw new Error("The server could not verify this view.");
  if (signal.aborted) throw new DOMException("View changed", "AbortError");
  recordPeerCheck(view, started, data.projection === null ? "unchanged" : "changed", new Blob([JSON.stringify(data)]).size);
  return { digest: data.digest as string, projection: data.projection };
}

export function isFloorSession(s: AppData["sessions"][number]) {
  return s.status !== "closed" || (s.closeDisposition === "hopped" && !s.closedBillId);
}

export async function readPeerFloor(org: string, previous: AppData, digest: string | null, signal: AbortSignal) {
  const sessions = previous.sessions.filter(isFloorSession).map(s => s.id);
  const tabs = previous.customerTabs.filter(t => t.status === "open").map(t => t.id);
  const checked = await readProjection(org, "floor", { sessions, tabs }, digest, signal);
  return { digest: checked.digest, floor: checked.projection && buildNormalizedLiveData(checked.projection), sessions, tabs };
}

export async function readPeerRegister(org: string, q: NormalizedBillRegisterQuery, limit: number, digest: string | null, signal: AbortSignal) {
  const pattern = q.search?.trim().replace(/[,%()]/g, " ").replace(/\s+/g, "%");
  const checked = await readProjection(org, "register", {
    status: q.status, paymentMode: q.paymentMode, stationId: q.customerTabOnly ? undefined : q.stationId,
    customerTabOnly: q.customerTabOnly, pattern: pattern ? "%" + pattern + "%" : undefined, limit,
    ...getBusinessDayIssuedAtRange(q.businessDateFrom, q.businessDateTo)
  }, digest, signal);
  return { digest: checked.digest, page: checked.projection && buildNormalizedBillRegisterPage({ ...checked.projection, pageSize: limit }) };
}

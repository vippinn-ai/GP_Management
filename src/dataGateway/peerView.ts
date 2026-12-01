import { recordPeerCheck } from "../peerTelemetry";
import { getSupabaseClient } from "../backend";
import {
  buildCompactRegisterPage,
  buildNormalizedBillRegisterPage,
  getBusinessDayIssuedAtRange,
  type NormalizedBillRegisterQuery
} from "./normalizedBillRegister";
import { buildNormalizedLiveData } from "./normalizedReads";
import type { AppData } from "../types";

async function readProjection(
  org: string,
  view: "floor" | "register",
  query: Record<string, unknown>,
  digest: string | null,
  signal: AbortSignal,
  endpoint?: "list" | "detail"
) {
  const started = performance.now();
  const timeout = AbortSignal.timeout(8000);
  const client = getSupabaseClient();
  const rpc =
    endpoint === "list"
      ? client.rpc("read_peer_register_list", { p_org: org, p_query: query, p_digest: digest })
      : endpoint === "detail"
        ? client.rpc("read_peer_bill_detail", { p_org: org, p_bill_id: query.id, p_digest: digest })
        : client.rpc("read_peer_view", { p_org: org, p_view: view, p_query: query, p_digest: digest });
  const { data, error } = await rpc.abortSignal(AbortSignal.any([signal, timeout]));
  if (error) {
    if (!signal.aborted) recordPeerCheck(view, started, "error");
    throw error;
  }
  if (
    !data ||
    typeof data.digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(data.digest) ||
    (data.projection === null
      ? data.digest !== digest
      : typeof data.projection !== "object" || Array.isArray(data.projection))
  )
    throw new Error("The server could not verify this view.");
  if (signal.aborted) throw new DOMException("View changed", "AbortError");
  recordPeerCheck(
    view,
    started,
    data.projection === null ? "unchanged" : "changed",
    new Blob([JSON.stringify(data)]).size
  );
  return { digest: data.digest as string, projection: data.projection };
}

export function isFloorSession(s: AppData["sessions"][number]) {
  return s.status !== "closed" || (s.closeDisposition === "hopped" && !s.closedBillId);
}

export async function readPeerFloor(org: string, previous: AppData, digest: string | null, signal: AbortSignal) {
  const sessions = previous.sessions.filter(isFloorSession).map((s) => s.id);
  const tabs = previous.customerTabs.filter((t) => t.status === "open").map((t) => t.id);
  const checked = await readProjection(org, "floor", { sessions, tabs }, digest, signal);
  return {
    digest: checked.digest,
    floor: checked.projection && buildNormalizedLiveData(checked.projection),
    sessions,
    tabs
  };
}

export async function readPeerRegister(
  org: string,
  q: NormalizedBillRegisterQuery,
  limit: number,
  digest: string | null,
  signal: AbortSignal
) {
  const pattern = q.search
    ?.trim()
    .replace(/[,%()]/g, " ")
    .replace(/\s+/g, "%");
  const checked = await readProjection(
    org,
    "register",
    {
      status: q.status,
      paymentMode: q.paymentMode,
      stationId: q.customerTabOnly ? undefined : q.stationId,
      customerTabOnly: q.customerTabOnly,
      pattern: pattern ? "%" + pattern + "%" : undefined,
      limit,
      ...getBusinessDayIssuedAtRange(q.businessDateFrom, q.businessDateTo)
    },
    digest,
    signal,
    "list"
  );
  return { digest: checked.digest, page: checked.projection ? buildCompactRegisterPage(checked.projection) : null };
}
export async function readPeerBillDetail(org: string, id: string, digest: string | null, signal: AbortSignal) {
  const checked = await readProjection(org, "register", { id }, digest, signal, "detail");
  if (!checked.projection) return { digest: checked.digest, page: null };
  const p = checked.projection;
  if (
    !["billRows", "relatedBillRows", "lineRows", "billDiscountRows", "lineDiscountRows", "paymentRows"].every((key) =>
      Array.isArray(p[key])
    ) ||
    p.billRows.length > 1 ||
    (p.billRows.length === 1 && p.billRows[0].id !== id)
  )
    throw new Error("Could not verify the selected bill.");
  return { digest: checked.digest, page: buildNormalizedBillRegisterPage({ ...p, pageSize: 1 }) };
}

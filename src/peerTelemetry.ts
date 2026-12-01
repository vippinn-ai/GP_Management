// Till-local measurements for the active session. No bill contents or customer identifiers.
type View = "floor" | "register";
interface PeerCheckSample {
  at: number;
  view: View;
  durationMs: number;
  status: "changed" | "unchanged" | "error";
  bytes?: number;
}
const samples: PeerCheckSample[] = [];
declare global {
  interface Window {
    __GP_PEER_CHECKS__?: { getSamples(): PeerCheckSample[] };
  }
}
export function recordPeerCheck(view: View, started: number, status: PeerCheckSample["status"], bytes?: number) {
  samples.push({ at: Date.now(), view, durationMs: Math.round(performance.now() - started), status, bytes });
  if (samples.length > 200) samples.shift();
  if (typeof window !== "undefined" && !window.__GP_PEER_CHECKS__)
    window.__GP_PEER_CHECKS__ = { getSamples: () => samples.map(sample => ({ ...sample })) };
}

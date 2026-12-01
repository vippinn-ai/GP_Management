// One observer per visible, authorized view. Network/focus changes invalidate the current read.
export function watchPeerView(check: (signal: AbortSignal) => Promise<void | "superseded">, failed: (error: unknown) => void, registerVenue?: string) {
  let disposed = false;
  let timer: number | undefined;
  let current: AbortController | undefined;
  let trailing = false;
  let failures = 0;
  let retriedSupersededRead = false;
  const visible = () => !disposed && document.visibilityState === "visible" && navigator.onLine;
  async function run() {
    window.clearTimeout(timer);
    if (!visible()) { current?.abort(); return; }
    if (current) { trailing = true; return; }
    const request = new AbortController();
    current = request;
    try {
      const outcome = await check(request.signal);
      if (outcome === "superseded" && !retriedSupersededRead) {
        // Reuse the trailing check if an event already arrived during this read.
        trailing = true;
        retriedSupersededRead = true;
      } else {
        retriedSupersededRead = false;
      }
      failures = 0;
    } catch (error) {
      if (!request.signal.aborted) {
        failures++;
        failed(error);
      }
    } finally {
      current = undefined;
      if (visible()) {
        const delay = trailing ? 0 : Math.min(15000, (4000 + Math.random() * 1000) * 2 ** Math.min(failures, 2));
        timer = window.setTimeout(run, delay);
      }
      trailing = false;
    }
  }
  const wake = () => { void run(); };
  const billChanged = (event: Event) => {
    if ((event as CustomEvent<string>).detail !== registerVenue) return;
    wake();
  };
  if (registerVenue) window.addEventListener("bp-peer-bills", billChanged);
  const events = ["focus", "online", "offline", "bp-peer-rejoined", "bp-peer-invalidated"];
  for (const name of events) window.addEventListener(name, wake);
  document.addEventListener("visibilitychange", wake);
  wake();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    current?.abort();
    if (registerVenue) window.removeEventListener("bp-peer-bills", billChanged);
    for (const name of events) window.removeEventListener(name, wake);
    document.removeEventListener("visibilitychange", wake);
  };
}

// Each visible Analytics terminal checks the two recurring collections independently of WebSocket delivery.
const CHECK_INTERVAL_MS = 15_000;

export function watchVisibleRecurringReport(check: (signal: AbortSignal) => Promise<void>) {
  let disposed = false;
  let timer: number | undefined;
  let running: AbortController | undefined;

  function visible() {
    return !disposed && document.visibilityState === "visible" && navigator.onLine;
  }
  function cancel() {
    window.clearTimeout(timer);
    running?.abort();
  }
  async function scan() {
    if (!visible() || running) return;
    const request = new AbortController();
    running = request;
    try {
      await check(request.signal);
    } catch (error) {
      if (!request.signal.aborted) console.warn("Could not check recurring report revisions.", error);
    } finally {
      const cancelled = request.signal.aborted;
      request.abort();
      running = undefined;
      if (visible()) timer = window.setTimeout(scan, cancelled ? 0 : CHECK_INTERVAL_MS);
    }
  }
  function visibilityChanged() {
    window.clearTimeout(timer);
    if (!visible()) cancel();
    else void scan();
  }
  document.addEventListener("visibilitychange", visibilityChanged);
  window.addEventListener("online", visibilityChanged);
  window.addEventListener("offline", visibilityChanged);
  void scan();
  return () => {
    disposed = true;
    cancel();
    document.removeEventListener("visibilitychange", visibilityChanged);
    window.removeEventListener("online", visibilityChanged);
    window.removeEventListener("offline", visibilityChanged);
  };
}

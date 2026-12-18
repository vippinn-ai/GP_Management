// The Windows helper listens over HTTP. Safari blocks this request from
// an HTTPS page before it reaches the helper. Preserve the saved-copy UI.
export function useReceiptPreview(protocol = location.protocol, agent = navigator.userAgent) {
  return protocol === "https:" && /AppleWebKit\//.test(agent) &&
    /Version\/\S+.*Safari\//.test(agent) && !/Chrome\/|Chromium\//.test(agent);
}

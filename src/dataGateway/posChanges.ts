export function recentIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 16 || raw.some(id => typeof id !== "string" || !id)
      || new Set(raw).size !== raw.length) throw new Error("Unable to verify register updates.");
  return raw;
}

// Null means the previous head was lost. Rebuild normalized slices rather than guessing.
export function missingEvents(head: string | null, recent: string[], processed: Set<string>) {
  const offset = head === null ? recent.length : recent.indexOf(head);
  if (offset < 0 || (head === null && offset === 16)) return null;
  return recent.slice(0, offset).reverse().filter(id => !processed.has(id));
}

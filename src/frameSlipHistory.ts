import type { FramePrintJob } from "./framePrinter";

export interface SavedFrameSlip {
  scope: string;
  digest: string;
  preparedAt: number;
  job: FramePrintJob;
}

function openHistory(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("bp-frame-slip-history", 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("slips", { keyPath: ["scope", "digest"] });
      store.createIndex("scope", "scope");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Persist before dispatch, so a lost helper acknowledgement still has a reproducible document. */
export async function saveFrameSlip(scope: string, job: FramePrintJob) {
  const bytes = new TextEncoder().encode(JSON.stringify([job.version, job.rows]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const digest = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const db = await openHistory();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("slips", "readwrite");
      const store = tx.objectStore("slips");
      const existing = store.getKey([scope, digest]);
      existing.onsuccess = () => {
        if (existing.result === undefined)
          store.add({ scope, digest, preparedAt: Date.now(), job } satisfies SavedFrameSlip);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function readFrameSlips(scope: string): Promise<SavedFrameSlip[]> {
  const db = await openHistory();
  try {
    const slips = await new Promise<SavedFrameSlip[]>((resolve, reject) => {
      const request = db.transaction("slips").objectStore("slips").index("scope").getAll(scope);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return slips.sort((a, b) => b.preparedAt - a.preparedAt);
  } finally {
    db.close();
  }
}

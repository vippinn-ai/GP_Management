import { createHash } from "node:crypto";
const fail = (status, state) => Object.assign(new Error(state), { status, state });
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function frameHtml(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500 || rows.some(row =>
    !row || Object.keys(row).sort().join() !== "amount,loser,minutes" || typeof row.loser !== "string" || !row.loser.trim() || row.loser.length > 100 || /[\x00-\x1f]/.test(row.loser) ||
    !Number.isFinite(row.minutes) || row.minutes <= 0 || row.minutes > 10080 || !Number.isFinite(row.amount) || row.amount < 0)) throw fail(422,"unsent");
  return `<html><head><style>body{margin:0;background:white;color:black}article{width:272px;padding:8px;font:14px Arial}table{width:100%;border-collapse:collapse;table-layout:fixed}td{padding:5px 2px;vertical-align:top;overflow-wrap:anywhere}td:first-child{width:42%}td:not(:first-child){text-align:right}</style></head><body><article class="frame-slip"><table><tbody>${rows.map(r => `<tr><td>${escape(r.loser)}</td><td>${Number(r.minutes.toFixed(6))} min</td><td>₹${r.amount.toFixed(2)}</td></tr>`).join("")}</tbody></table></article></body></html>`;
}
export function frameDispatcher({ db, ready, render, spool }) {
  db.exec(`CREATE TABLE IF NOT EXISTS frame_slips(origin TEXT, id TEXT, digest TEXT NOT NULL, html TEXT NOT NULL,
    state TEXT NOT NULL, PRIMARY KEY(origin,id));`);
  let tail = Promise.resolve();
  return (origin, job) => {
    const task = tail.then(async () => {
      if (!job || typeof job.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(job.id)) throw fail(422,"unsent");
      const html = frameHtml(job.rows), digest = createHash("sha256").update(html).digest("hex");
      const old = db.prepare("SELECT digest,state FROM frame_slips WHERE origin=? AND id=?").get(origin,job.id);
      if (old) {
        if (old.digest !== digest) throw fail(409,"uncertain");
        if (old.state === "accepted") return 1;
        throw fail(409,"uncertain");
      }
      if (!await ready()) throw fail(503,"unavailable");
      const packet = await render(html, job.id, "FRAME_SLIP");
      db.prepare("INSERT INTO frame_slips(origin,id,digest,html,state) VALUES(?,?,?,?,'dispatching')").run(origin,job.id,digest,html);
      try { await spool(packet, "Frame slip " + job.id); }
      catch { throw fail(409,"uncertain"); }
      db.prepare("UPDATE frame_slips SET state='accepted' WHERE origin=? AND id=?").run(origin,job.id);
      return 1;
    });
    tail = task.catch(() => {}); return task;
  };
}

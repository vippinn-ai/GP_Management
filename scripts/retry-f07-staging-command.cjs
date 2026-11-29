const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

module.exports = async function retryPinnedCommand({
  a,
  host,
  entry,
  report,
  endpoint,
  receipt,
  STAGING_PROJECT_REF,
  PRODUCTION_PROJECT_REF
}) {
  const dist = fs.realpathSync(process.env.F07_ROLLBACK_DIST);
  const rollbackEntry = fs
    .readFileSync(path.join(dist, "index.html"), "utf8")
    .match(/<script[^>]+src=["'](\/assets\/index-[^"']+\.js)["']/)?.[1];
  assert(rollbackEntry && rollbackEntry !== entry);
  const js = fs.readFileSync(path.join(dist, rollbackEntry));
  assert(js.includes(STAGING_PROJECT_REF) && !js.includes(PRODUCTION_PROJECT_REF));
  report.rollbackSha256 = crypto.createHash("sha256").update(js).digest("hex");
  assert.equal(report.rollbackSha256, process.env.F07_ROLLBACK_SHA256);
  await a.route(host + "/**", (r) => {
    const pathname = decodeURIComponent(new URL(r.request().url()).pathname);
    const f = path.resolve(dist, "." + (pathname === "/" ? "/index.html" : pathname));
    return f.startsWith(dist + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()
      ? r.fulfill({ path: f })
      : r.abort();
  });
  await a.reload({ waitUntil: "domcontentloaded" });
  assert.equal(await a.locator("script[type=module][src]").first().getAttribute("src"), rollbackEntry);
  const card = a.locator(".sync-detail-card"),
    retry = card.getByRole("button", { name: "Retry", exact: true });
  await retry.waitFor();
  const key = "game-parlour-management-system/pending-operations/v1";
  const pending = await a.evaluate((k) => JSON.parse(localStorage.getItem(k) || "[]"), key);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, "failed");
  assert.equal(pending[0].id, report.mutationId);
  report.queueBeforeRetry = [{ id: pending[0].id, status: pending[0].status }];
  const [resp] = await Promise.all([
    a.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST"),
    retry.click()
  ]);
  const ack = await resp.json();
  assert(resp.ok() && ack.idempotent && ack.event_id === receipt.event_id && ack.mutation_id === report.mutationId);
  assert.deepEqual(ack, { ...receipt, idempotent: true });
  report.identicalStoredReceipt = true;
  report.replayedEventId = ack.event_id;
  await card.getByText(/^Synced/).waitFor();
  await a.waitForFunction((k) => JSON.parse(localStorage.getItem(k) || "[]").length === 0, key);
  report.queueAfterRetry = [];
};

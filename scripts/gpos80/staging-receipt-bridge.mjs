// Guarded one-bill rehearsal for actual staging checkout HTML and the attached Mac USB printer.
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { STAGING_APP_URL, STAGING_PROJECT_REF, parseEnvFile } from "../playwright-staging-env.mjs";

const [root, label, journal, resumeBill] = process.argv.slice(2);
if (!root || !journal || !/^F14 [A-Z0-9 -]{6,50}$/.test(label || ""))
  throw Error("Specify config root, fresh F14 test customer and private journal.");
const usb = process.env.BP_GPOS_USB_URI || "";
if (!/^usb:\/\/G-POS%20INDIA\/80mm%20Series\?serial=[a-zA-Z0-9._-]+$/.test(usb))
  throw Error("Specify the detected G-POS USB identity.");
const cfg = parseEnvFile(path.join(root, ".env.staging"));
const account = parseEnvFile(path.join(root, ".env.e2e.local"));
const origin = "https://" + STAGING_PROJECT_REF + ".supabase.co";
if (cfg.VITE_SUPABASE_URL !== origin) throw Error("Expected staging project");
const headers = {
  apikey: cfg.VITE_SUPABASE_ANON_KEY,
  Authorization: "Bearer " + cfg.VITE_SUPABASE_ANON_KEY,
  "Content-Type": "application/json"
};
async function request(route, body) {
  const r = await fetch(origin + route, {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(12000)
  });
  if (!r.ok) throw Error(route.split("?")[0] + " HTTP " + r.status);
  return r.json();
}
const { email } = await request("/functions/v1/resolve-login-email", { username: account.E2E_USER_A });
const auth = await request("/auth/v1/token?grant_type=password", { email, password: account.E2E_PASSWORD_A });
headers.Authorization = "Bearer " + auth.access_token;
const scope = "organization_id=eq.org-primary";
const query =
  "/rest/v1/bills?" +
  scope +
  "&customer_name=eq." +
  encodeURIComponent(label) +
  "&select=id,bill_number,issued_at,customer_name,payment_mode,status,subtotal,round_off_enabled,round_off_amount,total_discount_amount,total,amount_paid,amount_due&limit=2";
const initial = await request(query);
if (resumeBill) {
  if (!/^BILL-\d{8}-\d+$/.test(resumeBill) || initial.length !== 1 || initial[0].bill_number !== resumeBill)
    throw Error("Cannot resume: original rehearsal identity mismatch.");
} else if (initial.length) throw Error("Choose a fresh test label; bill already exists.");
const host = "127.0.0.1:18765";
const clientOrigin = new URL(STAGING_APP_URL).origin;
const token = randomBytes(32).toString("base64url");
fs.mkdirSync(journal, { recursive: true, mode: 0o700 });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  offline: true,
  javaScriptEnabled: false,
  serviceWorkers: "block",
  viewport: { width: 300, height: 800 },
  deviceScaleFactor: 576 / ((72 * 96) / 25.4),
  timezoneId: "Asia/Kolkata"
});
await context.route("**/*", (route) => route.abort());
const page = await context.newPage();
await page.emulateMedia({ media: "print" });
let customerBill =
  initial.length && fs.existsSync(path.join(journal, encodeURIComponent(initial[0].id) + "-CUSTOMER.accepted"))
    ? initial[0].id
    : undefined;
let busy = false;
const saved = (file, data) => {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const dir = fs.openSync(journal, "r");
  try {
    fs.fsyncSync(dir);
  } finally {
    fs.closeSync(dir);
  }
};
function paise(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw Error("Invalid staging amount");
  return Math.round(value * 100);
}
async function dispatch({ billNumber, html }) {
  if (!/^BILL-\d{8}-\d+$/.test(billNumber) || typeof html !== "string" || html.length > 200000)
    throw Error("Unexpected document envelope");
  const time = Date.now();
  const rows = await request(query);
  if (rows.length !== 1 || rows[0].bill_number !== billNumber) throw Error("Staging bill identity mismatch");
  const bill = rows[0];
  if (customerBill && customerBill !== bill.id) throw Error("Expected the original bill");
  const payments = await request(
    "/rest/v1/payments?" + scope + "&bill_id=eq." + encodeURIComponent(bill.id) + "&select=id,amount,mode"
  );
  const total = paise(bill.total),
    paid = paise(bill.amount_paid),
    due = paise(bill.amount_due);
  if (!total || total !== paid + due || paid !== payments.reduce((sum, p) => sum + paise(p.amount), 0))
    throw Error("Staging ledger mismatch");
  const unpaid = bill.status === "pending" && paid === 0 && !payments.length;
  const settled = bill.status === "issued" && due === 0 && payments.length === 1 && payments[0].mode === "cash";
  if (!unpaid && !settled) throw Error("Unexpected rehearsal financial state");
  const copy = unpaid ? "CUSTOMER" : "VENUE";
  if (settled && !customerBill) throw Error("Missing customer print for original issue");
  // Only plain local receipt markup is rendered; active or external content is refused.
  if (
    /<(?:script|img|iframe|frame|object|embed|link|base|svg|video|audio)\b|\s(?:src|href|on\w+)\s*=|url\s*\(|@import/i.test(
      html
    )
  )
    throw Error("Unexpected active or external receipt content");
  await page.setContent(html);
  const sheet = page.locator("article.receipt-shell");
  if (
    (await sheet.count()) !== 1 ||
    (await sheet.getAttribute("data-copy")) !== copy ||
    (await sheet.locator("header").innerText()) !== copy + " COPY"
  )
    throw Error("Unexpected original print copies");
  const meta = await sheet.locator(".meta div").allTextContents();
  if (!meta.includes("Bill: " + billNumber) || !meta.includes("Customer: " + label))
    throw Error("Rendered identity mismatch");
  const amounts = await sheet
    .locator(".amount")
    .evaluateAll((nodes) => nodes.map((n) => Array.from(n.children).map((x) => x.textContent)));
  for (const [name, cents] of [
    ["TOTAL", total],
    ["Paid", paid],
    ["Balance due", due]
  ]) {
    const match = amounts.filter(([key]) => key === name);
    if (
      match.length !== 1 ||
      !/^Rs\s*[\d,]+(?:\.\d{1,2})?$/.test(match[0][1]) ||
      Math.round(Number(match[0][1].replace(/Rs\s*|,/g, "")) * 100) !== cents
    )
      throw Error("Rendered balance mismatch " + name);
  }
  const base = path.join(journal, encodeURIComponent(bill.id) + "-" + copy);
  if (fs.existsSync(base + ".accepted")) return;
  if (fs.existsSync(base + ".attempt")) throw Error("Check printer for uncertain prior transmission");
  const original = base + ".html";
  if (!fs.existsSync(original)) saved(original, html);
  else if (fs.readFileSync(original, "utf8") !== html) throw Error("Original document differs from saved receipt.");
  const screenshot = await sheet.screenshot({ scale: "device" });
  const png = PNG.sync.read(screenshot);
  const height = Math.round((png.height * 576) / png.width);
  if (png.width < 250 || png.width > 1000 || height < 1 || height > 6000)
    throw Error("Unexpected receipt raster dimensions " + png.width + "x" + png.height);
  const raster = Buffer.alloc(72 * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < 576; x++) {
      const i = (Math.floor((y * png.height) / height) * png.width + Math.floor((x * png.width) / 576)) * 4;
      if (png.data[i] * 0.299 + png.data[i + 1] * 0.587 + png.data[i + 2] * 0.114 < 168)
        raster[y * 72 + (x >> 3)] |= 128 >> (x % 8);
    }
  const packet = Buffer.concat([
    Buffer.from([27, 64, 29, 118, 48, 0, 72, 0, height & 255, height >> 8]),
    raster,
    Buffer.from([10, 10, 10, 10, 10, 10, 27, 105, 10])
  ]);
  saved(base + ".png", screenshot);
  saved(base + ".attempt", packet);
  execFileSync(
    "/usr/libexec/cups/backend/usb",
    ["1", "bp-staging", copy + " " + billNumber, "1", "", base + ".attempt"],
    { env: { ...process.env, DEVICE_URI: usb }, stdio: "ignore", timeout: 30000 }
  );
  saved(base + ".accepted", new Date().toISOString());
  customerBill = bill.id;
  console.log("USB ACCEPTED", billNumber, copy, total, paid, due, "paise;", Date.now() - time, "ms;", base + ".png");
}
const server = http.createServer(async (req, res) => {
  const send = (status, value) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(value));
  };
  if (req.headers.host !== host || req.headers.origin !== clientOrigin) return send(403, {});
  res.setHeader("Access-Control-Allow-Origin", clientOrigin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  if (!["/pair", "/receipt"].includes(req.url)) return send(404, {});
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    return send(200, {});
  }
  if (req.method === "GET" && req.url === "/pair") {
    console.log("Paired staging browser");
    return send(200, { token, customer: label });
  }
  const auth = Buffer.from(req.headers.authorization || "");
  const expected = Buffer.from("Bearer " + token);
  if (
    req.url !== "/receipt" ||
    req.method !== "POST" ||
    auth.length !== expected.length ||
    !timingSafeEqual(auth, expected) ||
    req.headers["content-type"] !== "application/json"
  )
    return send(403, {});
  if (busy) return send(409, {});
  busy = true;
  try {
    let length = 0;
    const chunks = [];
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 256000) throw Error("Oversized document");
      chunks.push(chunk);
    }
    await dispatch(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    send(200, { accepted: true });
  } catch (err) {
    console.error("Dispatch held:", err.message);
    send(409, { accepted: false });
  } finally {
    busy = false;
  }
});
server.on("error", async (err) => {
  console.error(err.message);
  await browser.close();
  process.exit(1);
});
server.listen(18765, "127.0.0.1", () => console.log("ARMED", label, "on loopback for actual staging HTML"));
const stop = () =>
  server.close(async () => {
    await browser.close();
    process.exit(0);
  });
setTimeout(stop, 30 * 60 * 1000).unref();
process.on("SIGTERM", stop);

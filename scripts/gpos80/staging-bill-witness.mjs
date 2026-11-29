// One-shot, staging-only hardware rehearsal. No financial writes.
import { build } from "esbuild";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { STAGING_PROJECT_REF, parseEnvFile } from "../playwright-staging-env.mjs";

const [root, label, journal] = process.argv.slice(2);
if (!root || !/^F14 AUTO [A-Z0-9-]{6,24}$/.test(label || "") || !journal)
  throw Error("Supply staging configuration folder, unique F14 AUTO test customer and private journal folder.");
const usb = process.env.BP_GPOS_USB_URI || "";
if (!/^usb:\/\/G-POS%20INDIA\/80mm%20Series\?serial=[a-zA-Z0-9._-]+$/.test(usb)) {
  throw Error("Set BP_GPOS_USB_URI to the physically verified G-POS printer URI from lpinfo -v.");
}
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
if ((await request(query)).length) throw Error("Choose a fresh test label; bill already exists.");
const [profile] = await request("/rest/v1/organizations?id=eq.org-primary&select=profile:business_profile");
const bundle = await build({
  stdin: { contents: 'export {openReceiptWindow} from "./src/exporters"', resolveDir: process.cwd() },
  bundle: true,
  write: false,
  format: "iife",
  globalName: "ReceiptTemplate",
  loader: { ".png": "dataurl" }
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 288, height: 800 },
    deviceScaleFactor: 2,
    timezoneId: "Asia/Kolkata"
  });
  await page.route(/^https?:/, (route) => route.abort());
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  console.log("ARMED for " + label);
  const end = Date.now() + 12 * 60 * 1000;
  let bill;
  while (Date.now() < end) {
    const rows = await request(query);
    if (rows.length > 1) throw Error("Ambiguous bill");
    if (rows.length) {
      bill = rows[0];
      break;
    }
    await delay(250);
  }
  if (!bill) throw Error("No matching checkout during witness window");
  const seen = Date.now();
  const lines = await request(
    "/rest/v1/bill_lines?" +
      scope +
      "&bill_id=eq." +
      encodeURIComponent(bill.id) +
      "&select=id,description,quantity,unit_price,subtotal,total"
  );
  if (
    !lines.length ||
    bill.status !== "pending" ||
    Number(bill.amount_paid) !== 0 ||
    Number(bill.total_discount_amount) !== 0 ||
    Number(bill.amount_due) !== Number(bill.total)
  )
    throw Error("Unexpected test bill; inspect before printing");
  const model = {
    id: bill.id,
    billNumber: bill.bill_number,
    issuedAt: bill.issued_at,
    customerName: label,
    paymentMode: bill.payment_mode,
    status: bill.status,
    subtotal: +bill.subtotal,
    totalDiscountAmount: 0,
    roundOffEnabled: bill.round_off_enabled,
    roundOffAmount: +bill.round_off_amount,
    total: +bill.total,
    amountPaid: 0,
    amountDue: +bill.amount_due,
    lines: lines.map((l) => ({ ...l, unitPrice: +l.unit_price, subtotal: +l.subtotal })),
    lineDiscounts: []
  };
  const html = await page.evaluate(
    ({ model, profile }) => {
      let result;
      window.open = () => ({
        document: {
          write: (s) => {
            result = s;
          },
          close: () => {}
        }
      });
      window.ReceiptTemplate.openReceiptWindow(profile, model);
      return result;
    },
    { model, profile: profile.profile }
  );
  await page.setContent(html);
  await page.addStyleTag({
    content:
      ".receipt-shell{width:288px;padding:5px 8px}.receipt-meta-row,.receipt-total-row,.receipt-entry-title,.receipt-entry-amount{font-size:12px}.receipt-info,.receipt-entry-detail,.receipt-footer{font-size:11px;color:black}.receipt-brand-title{font-size:16px}"
  });
  await page.evaluate(async () => {
    await document.querySelector(".receipt-logo").decode();
  });
  fs.mkdirSync(journal, { recursive: true, mode: 0o700 });
  for (const copy of ["CUSTOMER", "VENUE"]) {
    await page.evaluate((copy) => {
      let el = document.querySelector(".copy-label");
      if (!el) {
        el = document.createElement("strong");
        el.className = "copy-label";
        el.style.cssText = "display:block;text-align:center;font-size:14px;margin:5px";
        document.querySelector(".receipt-brand").append(el);
      }
      el.textContent = copy + " COPY · STAGING TEST";
    }, copy);
    const png = PNG.sync.read(await page.locator(".receipt-shell").screenshot());
    if (png.width !== 576 || png.height > 4000) throw Error("Unexpected receipt image dimensions");
    const stride = 72,
      raster = Buffer.alloc(stride * png.height);
    for (let y = 0; y < png.height; y++)
      for (let x = 0; x < png.width; x++) {
        const i = (y * png.width + x) * 4;
        if (png.data[i] * 0.299 + png.data[i + 1] * 0.587 + png.data[i + 2] * 0.114 < 168)
          raster[y * stride + (x >> 3)] |= 128 >> (x % 8);
      }
    const file = path.join(journal, encodeURIComponent(bill.id) + "-" + copy);
    const packet = Buffer.concat([
      Buffer.from([27, 64, 29, 118, 48, 0, stride, 0, png.height & 255, png.height >> 8]),
      raster,
      Buffer.from([10, 10, 10, 10, 10, 10, 27, 105, 10])
    ]);
    // Exclusive creation before dispatch makes an ambiguous copy an operator decision.
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      fs.writeFileSync(fd, packet);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const started = Date.now();
    execFileSync("/usr/libexec/cups/backend/usb", ["1", "bp-witness", copy + " " + bill.bill_number, "1", "", file], {
      env: { ...process.env, DEVICE_URI: usb },
      timeout: 30000,
      stdio: "ignore"
    });
    console.log(
      bill.bill_number,
      copy,
      "USB accepted",
      Date.now() - started,
      "ms; since first observed",
      Date.now() - seen,
      "ms"
    );
  }
} finally {
  await browser.close();
}

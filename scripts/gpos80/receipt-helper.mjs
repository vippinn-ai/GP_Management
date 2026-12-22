import { frameDispatcher } from "./frame-slip.mjs";
// Local, enrolled printer for a BP Game till. No financial database or cloud credentials.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { PNG } from "pngjs";

const run = promisify(execFile);
const hostname = "127.0.0.1";
const port = 18765;
const script = fileURLToPath(new URL("./windows-receipt.ps1", import.meta.url));
const validReprint = /^(BILL-\d{8}-\d+)-REPRINT-[A-F0-9]{16}$/;
const validCheck = /^CHECK-[A-F0-9]{16}$/;
const validBill = /^BILL-\d{8}-\d+$/;
const fail = (status, state) => Object.assign(new Error(state), { status, state });
export function journal(database) {
  const db = new DatabaseSync(database);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS copies(origin TEXT, bill_id TEXT, bill TEXT, copy TEXT, digest TEXT NOT NULL,
      html TEXT NOT NULL, state TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      accepted TEXT, PRIMARY KEY(origin,bill_id,copy), UNIQUE(origin,bill,copy));`);
  return db;
}
export function dispatcher({ db, ready, render, spool }) {
  let tail = Promise.resolve();
  async function submit(origin, { billId, billNumber, copy, html }) {
    if (
      typeof billId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(billId) ||
      (!validBill.test(billNumber) &&
        !(copy === "CUSTOMER" && validCheck.test(billNumber) && billId === billNumber) &&
        !(copy === "VENUE" && validReprint.test(billNumber) && billId === billNumber)) ||
      !["CUSTOMER", "VENUE"].includes(copy) ||
      typeof html !== "string" ||
      !html ||
      Buffer.byteLength(html) > 250000
    )
      throw fail(422, "unsent");
    const key = [origin, billId, copy];
    const digest = createHash("sha256").update(html).digest("hex");
    const old = db.prepare("SELECT digest,state,bill FROM copies WHERE origin=? AND bill_id=? AND copy=?").get(...key);
    if (old) {
      if (old.digest !== digest || old.bill !== billNumber) throw fail(409, "conflict");
      if (old.state !== "accepted") throw fail(409, "uncertain");
      return;
    }
    if (
      db.prepare("SELECT 1 FROM copies WHERE origin=? AND bill=? AND bill_id<>?").get(origin, billNumber, billId) ||
      db.prepare("SELECT 1 FROM copies WHERE origin=? AND bill_id=? AND bill<>?").get(origin, billId, billNumber)
    )
      throw fail(409, "conflict");
    if (!(await ready())) throw fail(503, "unavailable");
    const packet = await render(html, billNumber, copy);
    // FULL-synchronous durable claim before invoking the OS. A crash leaves it uncertain.
    db.prepare("INSERT INTO copies(origin,bill_id,copy,bill,digest,html,state) VALUES(?,?,?,?,?,?,'dispatching')").run(
      ...key,
      billNumber,
      digest,
      html
    );
    try {
      await spool(packet, billNumber + " " + copy);
      db.prepare(
        "UPDATE copies SET state='accepted',accepted=CURRENT_TIMESTAMP WHERE origin=? AND bill_id=? AND copy=?"
      ).run(...key);
    } catch {
      throw fail(409, "uncertain");
    }
  }
  return (origin, body) => {
    const result = tail.then(async () => {
      const copies = Array.isArray(body) ? body : [body];
      if (!copies.length || copies.length > 96) throw fail(422, "unsent");
      let acceptedCount = 0;
      for (const copy of copies) {
        try {
          await submit(origin, copy);
        } catch (error) {
          const reason = error.state ? error : fail(422, "unsent");
          reason.acceptedCount = acceptedCount;
          throw reason;
        }
        acceptedCount++;
      }
      return acceptedCount;
    });
    tail = result.catch(() => {});
    return result;
  };
}
export function renderWith(browser) {
  return async (html, billNumber, copy) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      offline: true,
      serviceWorkers: "block",
      viewport: { width: 300, height: 800 },
      deviceScaleFactor: 2
    });
    try {
      const page = await context.newPage();

      await page.emulateMedia({ media: "print" });
      // Receipt content is static text + inline CSS. Deny network and local file loads.
      if (
        /<(?:script|img|iframe|frame|object|embed|link|base|svg|video|audio)\b|\s(?:src|href|on\w+)\s*=|url\s*\(|@import/i.test(
          html
        )
      )
        throw fail(422, "unsent");
      const documentUrl = "https://receipt.invalid/";
      await page.route("**/*", (route) =>
        route.request().url() === documentUrl && route.request().isNavigationRequest()
          ? route.fulfill({
              contentType: "text/html; charset=utf-8",
              headers: {
                "Content-Security-Policy":
                  "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"
              },
              body: html
            })
          : route.abort()
      );
      await page.goto(documentUrl, { waitUntil: "load", timeout: 5000 });
      const reprint = validReprint.exec(billNumber);
      const isFrameV2 = copy === "FRAME_SLIP_V2";
      const isFrame = copy === "FRAME_SLIP" || isFrameV2;
      const sheet = page.locator(isFrame ? "article.frame-slip" : "article.receipt-shell");
      if (isFrame) {
        if (await sheet.locator("header,footer,img,svg,.meta").count() !== 0) throw fail(422,"unsent");
        if (isFrameV2) {
          if (await sheet.getAttribute("data-frame-version") !== "2" ||
              JSON.stringify(await sheet.locator("thead th").allTextContents()) !== JSON.stringify(["Player","Duration","Calculated","Settle"]) ||
              await sheet.locator("thead tr").count() !== 1 || await sheet.locator("tbody tr").count() === 0 ||
              await sheet.locator("tfoot tr").count() !== 1 || await sheet.locator("tfoot th").textContent() !== "Combined" ||
              !await sheet.locator("tfoot tr").evaluateAll(rows => rows.every(row => row.children.length === 4 && [...row.children].every((cell,i) => cell.tagName === (i === 0 ? "TH" : "TD") && cell.children.length === 0))) ||
              !await sheet.locator("tbody tr").evaluateAll(rows => rows.every(row => row.children.length === 4 && [...row.children].every(cell => cell.tagName === "TD" && cell.children.length === 0)))) throw fail(422,"unsent");
        } else if (await sheet.locator("tr").count() === 0 ||
            !await sheet.locator("tr").evaluateAll(rows => rows.every(row => row.children.length === 3 && [...row.children].every(cell => cell.tagName === "TD" && cell.children.length === 0)))) throw fail(422,"unsent");
      }
      if (
        (await sheet.count()) !== 1 ||
        (!isFrame && ((await sheet.getAttribute("data-copy")) !== copy ||
        (await sheet.locator("header").count()) !== 1 ||
        (await sheet.locator("header").textContent()) !== (validCheck.test(billNumber) ? "UNPAID - CUSTOMER CHECK" : reprint ? "VENUE REPRINT" : copy + " COPY") ||
        !(await sheet.locator(".meta div").allTextContents()).includes((validCheck.test(billNumber) ? "Check: " : "Bill: ") + (reprint?.[1] ?? billNumber))))
      )
        throw fail(422, "unsent");
      const rect = await sheet.boundingBox();
      if (!rect || rect.width < 250 || rect.width > 310 || rect.height < 10 || rect.height > 12000)
        throw fail(422, "unsent");
      const png = PNG.sync.read(await sheet.screenshot({ scale: "device", timeout: 10000 }));
      const height = Math.round((png.height * 576) / png.width),
        raster = Buffer.alloc(72 * height);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < 576; x++) {
          const i = (Math.floor((y * png.height) / height) * png.width + Math.floor((x * png.width) / 576)) * 4;
          if (png.data[i] * 0.299 + png.data[i + 1] * 0.587 + png.data[i + 2] * 0.114 < 168)
            raster[y * 72 + (x >> 3)] |= 128 >> (x % 8);
        }
      return Buffer.concat([
        Buffer.from([27, 64, 29, 118, 48, 0, 72, 0, height & 255, height >> 8]),
        raster,
        Buffer.from([10, 10, 10, 10, 10, 10, 27, 105, 10])
      ]);
    } finally {
      await context.close();
    }
  };
}
export function hardware(config) {
  const windows = process.platform === "win32";
  if (windows && (!config.printer || !/^USBPRINT\\[^\r\n]+$/i.test(config.deviceId || "")))
    throw Error("Configure the Windows USB queue and its present USBPRINT device ID.");
  if (
    !windows &&
    (process.platform !== "darwin" ||
      !/^usb:\/\/G-POS%20INDIA\/80mm%20Series\?serial=[A-Za-z0-9._-]+$/.test(config.usbUri || ""))
  )
    throw Error("Configure the serial-specific Mac G-POS USB URI.");
  const powershell = (params) =>
    run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        script,
        "-Printer",
        config.printer,
        "-DeviceId",
        config.deviceId,
        ...params
      ],
      { timeout: 15000, windowsHide: true }
    );
  return {
    printer: windows ? config.printer : config.usbUri,
    ready: async () => {
      try {
        if (windows) {
          await powershell(["-Probe"]);
          return true;
        }
        const { stdout } = await run("/usr/sbin/lpinfo", ["--include-schemes", "usb", "-v"], { timeout: 7000 });
        return stdout.split(/\r?\n/).some((line) => line.trim() === "direct " + config.usbUri);
      } catch {
        return false;
      }
    },
    spool: async (packet, title) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bp-gpos-"));
      const file = path.join(dir, "copy.bin");
      try {
        fs.writeFileSync(file, packet, { mode: 0o600, flag: "wx" });
        if (windows) await powershell(["-FilePath", file, "-Title", title]);
        else
          await run("/usr/libexec/cups/backend/usb", ["1", "bp-game", title, "1", "", file], {
            timeout: 45000,
            env: { ...process.env, DEVICE_URI: config.usbUri }
          });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  };
}
// Keep the slow OS probe off the normal checkout status path. Dispatch still rechecks presence.
export function monitoredStatus(probe) {
  let latest = false,
    checked = 0,
    checking;
  const refresh = () => {
    if (!checking)
      checking = Promise.resolve()
        .then(probe)
        .then((value) => {
          latest = value;
          checked = Date.now();
        })
        .catch(() => {
          latest = false;
          checked = Date.now();
        })
        .finally(() => {
          checking = undefined;
        });
    return checking;
  };
  return {
    refresh,
    ready: async () => {
      if (Date.now() - checked > 5000) await refresh();
      return latest;
    }
  };
}
export function serverFor(origins, device, submit, submitFrame) {
  const secrets = new Map(origins.map((origin) => [origin, randomBytes(32).toString("base64url")]));
  return http.createServer(async (req, res) => {
    const reply = (status, json) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(json));
    };
    const origin = req.headers.origin,
      token = secrets.get(origin);
    if (req.headers.host !== hostname + ":" + port || !token) return reply(403, {});
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Vary", "Origin");
    if (!["/status", "/receipt", "/receipts", "/frame-slip"].includes(req.url)) return reply(404, {});
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      return reply(200, {});
    }
    if (req.method === "GET" && req.url === "/status") {
      const ready = await device.ready();
      return reply(200, { ready, ...(submitFrame ? { capabilities: ["frame-slip-v1", "frame-slip-v2"] } : {}), printer: device.printer, ...(ready ? { token } : {}) });
    }
    const auth = Buffer.from(req.headers.authorization || ""),
      expected = Buffer.from("Bearer " + token);
    if (
      !["/receipt", "/receipts", "/frame-slip"].includes(req.url) ||
      req.method !== "POST" ||
      auth.length !== expected.length ||
      !timingSafeEqual(auth, expected) ||
      req.headers["content-type"] !== "application/json"
    )
      return reply(403, {});
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8000000) throw fail(413, "unsent");
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw fail(422, "unsent");
      }
      if (!body || typeof body !== "object") throw fail(422, "unsent");
      if (req.url === "/frame-slip") {
        if (!submitFrame) return reply(422, { accepted: false, state: "unsent" });
        await submitFrame(origin, body); return reply(200, { accepted: true, version: body.version ?? 1 });
      }
      const batch = req.url === "/receipts";
      if ((batch && !Array.isArray(body.copies)) || (!batch && Array.isArray(body))) throw fail(422, "unsent");
      const acceptedCount = await submit(origin, batch ? body.copies : body);
      reply(200, { accepted: true, acceptedCount });
    } catch (error) {
      reply(error.status || 500, {
        accepted: false,
        state: error.state || "error",
        acceptedCount: error.acceptedCount || 0
      });
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  if (
    !Array.isArray(config.origins) ||
    !config.origins.length ||
    !config.origins.every((o) => {
      const u = new URL(o);
      return u.protocol === "https:" && o === u.origin;
    })
  )
    throw Error("Enroll exact HTTPS application origins.");
  if (!config.database || !path.isAbsolute(config.database))
    throw Error("Specify a stable absolute journal database path.");
  fs.mkdirSync(path.dirname(config.database), { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") process.umask(0o077);
  const db = journal(config.database);
  if (process.argv[3] === "--inspect") {
    const number = process.argv[4];
    if (!validBill.test(number || "") && !validCheck.test(number || "") && !validReprint.test(number || "")) throw Error("Specify a bill or check number to inspect.");
    const records = db
      .prepare("SELECT origin,bill,copy,created,accepted,state FROM copies WHERE bill=? ORDER BY created,rowid")
      .all(number);
    console.table(records);
    db.close();
    process.exit(0);
  }
  if (process.argv[3]) throw Error("Unknown helper option");
  const device = hardware(config),
    browser = await chromium.launch({ channel: "chrome" });
  const status = monitoredStatus(device.ready);
  await status.refresh();
  setInterval(status.refresh, 4000).unref();
  const server = serverFor(
    config.origins,
    { ...device, ready: status.ready },
    dispatcher({ db, ...device, render: renderWith(browser) }),
    frameDispatcher({ db, ...device, render: renderWith(browser) })
  );
  server.on("error", async (error) => {
    console.error(error.message);
    await browser.close();
    db.close();
    process.exit(1);
  });
  server.listen(port, hostname, () => console.log("Receipt helper listening on " + hostname + ":" + port));
}

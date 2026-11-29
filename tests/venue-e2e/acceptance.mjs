// Run with: node tests/venue-e2e/acceptance.mjs (after building the venue UI).
// All users, device credentials, bills and databases exist only in the temporary fixture.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import QRCode from "qrcode";
import { PNG } from "pngjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const tmp = await mkdtemp(path.join(os.tmpdir(), "bp-venue-e2e-"));
const db = path.join(tmp, "venue.db");
const pass = randomUUID();
const adapterSecret = randomUUID();
const accounts = ["admin", "cashier", "second"];
const tills = ["counter-a", "counter-b", "counter-c"];
const script = path.join(root, "venue/server.py");
let child, browser;
let childLog = "";
let origin;
const checks = [];
const unexpectedHosts = [];

function cli(...args) {
  const result = spawnSync("python3", [script, "--db", db, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, BP_VENUE_PASSWORD: pass }
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function launchServer() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  child = spawn(
    "python3",
    [script, "--db", db, "serve", "--port", String(port), "--web-root", path.join(root, "dist-venue")],
    {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        BP_ADAPTER_MERCHANT: "qa-local-fixture",
        BP_ADAPTER_SECRET: adapterSecret,
        BP_ADAPTER_READERS: "{}"
      }
    }
  );
  child.stdout.on("data", (chunk) => (childLog += chunk));
  child.stderr.on("data", (chunk) => (childLog += chunk));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    try {
      const page = await fetch(origin + "/venue.html");
      if (page.ok) return;
    } catch {}
    await delay(100);
  }
  throw Error("Venue UI failed to start or was not built. " + childLog.slice(-1200));
}

async function stopServer() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = new Promise((resolve) => child.once("close", resolve));
    child.kill();
    await closed;
  }
}

async function request(endpoint, token, data) {
  const result = await fetch(origin + endpoint, {
    method: data === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(data)
  });
  let body;
  try {
    body = await result.json();
  } catch {
    body = { error: "Response was not JSON" };
  }
  return { code: result.status, body };
}

async function ok(endpoint, token, data) {
  const { code, body } = await request(endpoint, token, data);
  assert.ok(code >= 200 && code < 300, endpoint + " " + code + " " + JSON.stringify(body));
  return body;
}

const send = (token, action, args, id = randomUUID()) => ok("/api/command", token, { id, action, ...args });
const deny = async (token, action, args) => {
  const result = await request("/api/command", token, { id: randomUUID(), action, ...args });
  assert.ok(result.code >= 400 && result.code < 500, action + " unexpectedly returned " + result.code);
};
const login = async (name, till) => (await ok("/api/login", null, { username: name, password: pass, till })).token;
const mark = (text) => {
  checks.push(text);
  console.log("PASS " + text);
};

async function hardwareFreeBrowser() {
  const chromeMac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || (existsSync(chromeMac) ? chromeMac : undefined),
    headless: true,
    args: ["--disable-background-networking"]
  });
  const errors = [];
  async function signed(name, tillId) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) await route.continue();
      else {
        unexpectedHosts.push(url.hostname);
        await route.abort();
      }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin + "/venue.html");
    await page.getByLabel("Username", { exact: true }).fill(name);
    await page.getByLabel("Password", { exact: true }).fill(pass);
    const till = page.getByLabel("Till", { exact: true });
    if ((await till.evaluate((el) => el.tagName)) === "SELECT") await till.selectOption(tillId);
    else await till.fill(tillId);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    return page;
  }
  const page = await signed("cashier", tills[1]);
  const observer = await signed("second", tills[2]);
  const adminPage = await signed("admin", tills[0]);
  await page.getByLabel("Customer", { exact: true }).fill("Browser Guest");
  await page.getByLabel("Table", { exact: true }).fill("Window 1");
  await page.getByRole("button", { name: "Open tab", exact: true }).click();
  await page.getByLabel("Description", { exact: true }).fill("Club sandwich");
  await page.getByLabel("Quantity", { exact: true }).fill("1");
  await page.getByLabel("Unit price (₹)", { exact: true }).fill("850");
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await page.getByRole("button", { name: "Print running check", exact: true }).click();
  const guestButton = /Browser Guest · Window 1/;
  await observer.getByRole("button", { name: guestButton }).click({ timeout: 10000 });
  assert.equal(await observer.getByRole("button", { name: "Issue bill", exact: true }).count(), 0);
  const qr = page.getByRole("img", { name: "Scan to pay the current balance" });
  const tender = page.getByRole("combobox", { name: /^Payment method/ });
  await tender.selectOption("upi");
  await qr.waitFor();
  const fixtureState = await ok("/api/state", await login("cashier", tills[1]));
  const guest = fixtureState.tabs.find((t) => t.customer === "Browser Guest");
  const payload = new URL(guest.payment_uri);
  assert.equal(payload.searchParams.get("pa"), "qa-not-payable@invalid");
  assert.equal(payload.searchParams.get("am"), "850.00");
  const src = await qr.getAttribute("src");
  const image = PNG.sync.read(Buffer.from(src.split(",")[1], "base64"));
  const modules = QRCode.create(guest.payment_uri).modules;
  for (let y = 0; y < modules.size; y++)
    for (let x = 0; x < modules.size; x++) {
      const px = Math.floor(((4.5 + x) * image.width) / (8 + modules.size));
      const py = Math.floor(((4.5 + y) * image.height) / (8 + modules.size));
      assert.equal(image.data[(py * image.width + px) * 4] < 64, !!modules.get(y, x), "Manual QR content");
    }
  await page.getByLabel("Amount received (₹)").fill("400");
  await qr.waitFor({ state: "detached" });
  await tender.selectOption("cash");
  mark("Manual QR matches ₹850 and synthetic beneficiary; suppressed after entering partial ₹400");
  await page.getByLabel("Cash received", { exact: true }).check();
  await page.route(
    "**/api/command",
    async (route) => {
      const cmd = route.request().postDataJSON();
      assert.equal(cmd.action, "collect");
      assert.equal((await route.fetch()).status(), 200);
      await route.abort("failed");
    },
    { times: 1 }
  );
  await page.getByRole("button", { name: "Collect payment", exact: true }).click();
  await page.getByRole("button", { name: "Recover saved transaction" }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Recover saved transaction" }).click();
  await page.getByRole("button", { name: guestButton }).click();
  await page.getByText(/Paid.*400.*Due.*450/).waitFor();
  await page.getByRole("button", { name: "Issue bill", exact: true }).click();
  await page.getByRole("button", { name: "Clear table", exact: true }).waitFor();
  await adminPage.getByRole("button", { name: guestButton }).click({ timeout: 10000 });
  await adminPage.getByRole("combobox", { name: /^Payment method/ }).selectOption("card");
  await adminPage.getByLabel("Merchant transaction reference").fill("UI-CARD-450");
  await adminPage.getByLabel("Verified successful payment on merchant app or reader").check();
  await adminPage.getByRole("button", { name: "Collect payment", exact: true }).click();
  await adminPage.getByText(/Paid.*850.*Due.*0/).waitFor();
  await adminPage.getByRole("button", { name: "Settings", exact: true }).click();
  const settingResponse = adminPage.waitForResponse(
    (r) => r.url() === origin + "/api/command" && r.request().postDataJSON()?.action === "setting"
  );
  await adminPage.getByLabel("Printing workflow").selectOption("on_payment");
  assert.equal((await settingResponse).status(), 200);
  await observer.getByLabel("Customer", { exact: true }).fill("Second guest");
  await observer.getByLabel("Table", { exact: true }).fill("Corner 2");
  await observer.getByRole("button", { name: "Open tab", exact: true }).click();
  await observer.getByLabel("Description", { exact: true }).fill("Service");
  await observer.getByLabel("Unit price (₹)", { exact: true }).fill("110");
  await observer.getByRole("button", { name: "Add item", exact: true }).click();
  await observer.getByRole("button", { name: "Collect and issue bill", exact: true }).waitFor();
  assert.equal(await observer.getByRole("button", { name: "Collect payment", exact: true }).count(), 0);
  await observer.getByLabel("Amount received (₹)").fill("10");
  await observer.getByRole("button", { name: "Collect payment", exact: true }).waitFor();
  await observer.getByLabel("Amount received (₹)").fill("110");
  await observer.getByRole("combobox", { name: /^Payment method/ }).selectOption("upi");
  const pending = observer.waitForResponse(
    (r) => r.url() === origin + "/api/command" && r.request().postDataJSON()?.action === "payment_request"
  );
  await observer.getByRole("button", { name: "Request fixed-amount QR", exact: true }).click();
  const issued = await (await pending).json();
  assert.ok(issued.intentId);
  const event = {
    eventId: randomUUID(),
    intentId: issued.intentId,
    merchant: "qa-local-fixture",
    currency: "INR",
    tabId: issued.tabId,
    billId: null,
    tender: "upi",
    amountPaise: 11000,
    status: "pending",
    qrPayload: "upi://pay?pa=qa-not-payable%40invalid&cu=INR&am=110.00"
  };
  async function callback(payload, valid = true) {
    const body = JSON.stringify(payload);
    return fetch(origin + "/api/provider/event", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Venue-Signature": valid ? createHmac("sha256", adapterSecret).update(body).digest("hex") : "invalid"
      },
      body
    });
  }
  assert.equal((await callback(event, false)).status, 403);
  assert.equal((await callback(event)).status, 200);
  await observer.getByRole("img", { name: "Scan to pay the current balance" }).waitFor({ timeout: 10000 });
  const approved = {
    ...event,
    eventId: randomUUID(),
    capturedAt: new Date().toISOString(),
    reference: "UI-UPI-110",
    status: "approved"
  };
  const first = await callback(approved),
    duplicate = await callback(approved);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), await duplicate.json());
  await observer.getByText(/Paid.*110.*Due.*0/).waitFor({ timeout: 10000 });
  const unknown = { ...approved, eventId: randomUUID(), intentId: randomUUID(), reference: "UNMATCHED-TEST" };
  assert.equal((await callback(unknown)).status, 200);
  await adminPage.getByRole("button", { name: "Records", exact: true }).click();
  await adminPage.getByText("Payment exceptions (1 open)", { exact: true }).click({ timeout: 10000 });
  await adminPage.getByText(/Unknown payment request · Open/).click();
  await adminPage.getByLabel("Verified outcome").selectOption("returned");
  await adminPage.getByLabel("Merchant evidence reference").fill("test-only-refund-confirmation");
  await adminPage.getByLabel("Reconciliation reason").fill("Merchant statement shows returned funds");
  await adminPage.getByRole("button", { name: "Record reconciliation" }).click();
  await adminPage.getByText("Payment exceptions (0 open)", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedHosts, []);
  mark(
    "Three cold-start cashier browsers, present-first, advance with lost response, recovery after reload, admin collection and pay-first UPI with signed duplicate provider confirmation; WAN blocked"
  );
  return page;
}

async function gameAcceptance() {
  const catalog = path.join(tmp, "native-app-data.json"),
    mapping = path.join(tmp, "mapping.json");
  const stations = ["star", "match"].map((id) => ({
    id,
    name: id + " table",
    mode: "timed",
    active: true,
    ltpEnabled: true
  }));
  await writeFile(
    catalog,
    JSON.stringify({
      sessions: [],
      sessionPauseLogs: [],
      customerTabs: [],
      stations,
      combos: [
        {
          id: "bundle",
          active: true,
          type: "consumables",
          name: "Juice pair",
          price: 89.49,
          stationIds: [],
          includedMinutes: 0,
          fixedItems: [{ id: "fixed", sellableOptionId: "juice", quantity: 1 }],
          choiceGroups: [{ id: "drink", label: "Included drink", requiredQuantity: 1, optionIds: ["juice"] }]
        }
      ],
      pricingRules: stations.map((s) => ({
        id: s.id + "-rate",
        stationId: s.id,
        label: "All day",
        startMinute: 0,
        endMinute: 1440,
        hourlyRate: 600
      })),
      inventoryItems: [
        { id: "juice", name: "Juice", active: true, price: 50, stockQty: 8, isReusable: false, category: "Drinks" }
      ]
    })
  );
  await writeFile(mapping, JSON.stringify({ sessions: {}, customerTabs: {} }));
  const imported = spawnSync(
    "python3",
    [path.join(root, "venue/gameplay.py"), "--db", db, "--app-data", catalog, "--mapping", mapping],
    { encoding: "utf8" }
  );
  assert.equal(imported.status, 0, imported.stderr);
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(origin + "/venue.html");
  await page.getByLabel("Username", { exact: true }).fill("cashier");
  await page.getByLabel("Password", { exact: true }).fill(pass);
  await page.getByLabel("Till", { exact: true }).fill(tills[1]);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Customer", { exact: true }).fill("Game guest");
  await page.getByLabel("Table", { exact: true }).fill("Lounge 1");
  await page.getByLabel("Customer account ID (for grouped dues)").fill("game-account");
  async function press(action, label) {
    const committed = page.waitForResponse(
      (r) => r.url() === origin + "/api/command" && r.request().postDataJSON()?.action === action
    );
    await page.getByRole("button", { name: label, exact: true }).click();
    const response = await committed,
      body = await response.json();
    assert.equal(response.status(), 200, JSON.stringify(body));
    return body;
  }
  const tab = await press("open", "Open tab");
  await page.getByLabel("Combo package").selectOption("bundle");
  await page.getByLabel("Included drink 1").selectOption("juice");
  await press("game_combo", "Add combo package");
  await page.getByText("Discount and rounding", { exact: true }).click();
  await page.getByLabel("Discount method").selectOption("percentage");
  await page.getByLabel("Discount percentage").fill("10");
  await page.getByLabel("Round final total to nearest rupee").check();
  await page.getByLabel("Price adjustment reason").fill("Guest promotion");
  await press("discount", "Apply price adjustment");
  const reader = await login("cashier", tills[1]);
  const currentTab = async () => (await ok("/api/state", reader)).tabs.find((t) => t.id === tab.tabId);
  assert.equal((await currentTab()).duePaise, 8100);
  await page.getByText("Reject gaming and catalog charges", { exact: true }).click();
  await page.getByLabel("Rejection reason").fill("Guest changed order");
  await press("game_reject", "Reject game charges");
  assert.equal((await currentTab()).duePaise, 0);
  await page.getByLabel("Discount percentage").fill("0");
  await page.getByLabel("Round final total to nearest rupee").uncheck();
  await page.getByLabel("Price adjustment reason").fill("Promotion removed");
  await press("discount", "Apply price adjustment");
  await page.getByLabel("Gaming station").selectOption("star");
  await press("game_start", "Start play");
  await press("game_pause", "Pause play");
  await press("game_resume", "Resume play");
  await page.getByLabel("Catalog item").selectOption("juice");
  await page.getByLabel("Stock quantity").fill("2");
  await press("game_item", "Add catalog item");
  await page.getByLabel("Gaming station").selectOption("match");
  assert.ok(await page.getByRole("button", { name: "Hop station" }).isDisabled());
  const token = await login("cashier", tills[1]);
  const get = () => ok("/api/state", token);
  const current = async () => (await get()).tabs.find((t) => t.id === tab.tabId);
  await deny(token, "game_hop", { tabId: tab.tabId, revision: (await current()).revision, stationId: "match" });
  await page.getByLabel("LTP result").selectOption("won");
  await press("game_hop", "Hop station");
  await page.getByLabel("LTP result").selectOption("won");
  await press("game_end", "End play");
  const quoted = await current();
  assert.equal(quoted.duePaise, 10000, "only two juices should be chargeable after two LTP wins");
  const issueMsg = page.waitForRequest(
    (r) => r.url() === origin + "/api/command" && r.postDataJSON()?.action === "issue"
  );
  const issued = await press("issue", "Issue bill");
  const message = (await issueMsg).postDataJSON();
  assert.deepEqual(issued, await ok("/api/command", token, message));
  const state = await get();
  assert.equal(state.bills.filter((b) => b.tabId === tab.tabId).length, 1);
  assert.equal(state.gameplay.sessions.filter((s) => s.tabId === tab.tabId && s.status === "closed").length, 2);
  assert.equal(state.gameplay.inventory.find((i) => i.itemId === "juice").stockQty, 6);
  assert.equal(state.bills.find((b) => b.id === issued.billId).duePaise, 10000);
  assert.equal(state.tabs.find((t) => t.id === tab.tabId).occupied, true);
  await press("clear", "Clear table");
  assert.equal((await current()).occupied, false);
  const coordinator = await login("admin", tills[0]);
  const before = await ok("/api/reports?from=2020-01-01&to=2099-12-31", coordinator);
  await page.getByLabel("Customer", { exact: true }).fill("Game guest");
  await page.getByLabel("Customer account ID (for grouped dues)").fill("game-account");
  await page.getByLabel("Table", { exact: true }).fill("Corrected");
  const corrected = await press("open", "Open tab");
  await page.getByLabel("Description", { exact: true }).fill("Corrected charge");
  await page.getByLabel("Unit price (₹)", { exact: true }).fill("95.50");
  await press("lines", "Add item");
  await page.getByRole("button", { name: "Records", exact: true }).click();
  assert.equal(await page.getByText("Correct an issued bill", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page.getByLabel("Password", { exact: true }).fill(pass);
  await page.getByLabel("Till", { exact: true }).fill(tills[0]);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Records", exact: true }).click();
  await page.getByText("Correct an issued bill", { exact: true }).click();
  await page.getByLabel("Bill to correct").selectOption(issued.billId);
  await page.getByLabel("Correction type").selectOption("replace_bill");
  await page.getByLabel("Replacement tab").selectOption(corrected.tabId);
  await page.getByLabel("Original goods").selectOption("return");
  await page.getByLabel("Bill correction reason").fill("Guest returned both drinks");
  const replacement = await press("replace_bill", "Replace issued bill");
  let updated = await ok("/api/state", coordinator);
  assert.equal(updated.gameplay.inventory.find((i) => i.itemId === "juice").stockQty, 8);
  assert.equal(updated.bills.find((b) => b.id === replacement.replacementBillId).duePaise, 9550);
  assert.equal(updated.bills.find((b) => b.id === issued.billId).status, "replaced");
  await page.getByLabel("Bill to correct").selectOption(replacement.replacementBillId);
  await page.getByLabel("Correction type").selectOption("void_bill");
  await page.getByLabel("Original goods").selectOption("retain");
  await page.getByLabel("Bill correction reason").fill("Cancelled unpaid correction");
  await press("void_bill", "Void issued bill");
  updated = await ok("/api/state", coordinator);
  assert.equal(updated.bills.find((b) => b.id === replacement.replacementBillId).status, "voided");
  const after = await ok("/api/reports?from=2020-01-01&to=2099-12-31", coordinator);
  assert.equal(after.netBilledPaise, before.netBilledPaise - 10000);
  assert.equal(after.outstandingPaise, before.outstandingPaise - 10000);
  assert.equal(after.collectedPaise, before.collectedPaise);
  mark(
    "Authenticated UI combo choices, percentage discount with rupee rounding, rejection, stock return, immutable replacement and void with exact financial differences"
  );
  mark(
    "Native catalog, solo LTP pause/resume, guarded hop, winning waiver, stock checkout replay once, station release and separate table clearance"
  );
}

async function tests() {
  cli("merchant", "--vpa", "qa-not-payable@invalid", "--name", "Test venue");
  const deviceKeys = tills.map((till) => cli("device", till));
  accounts.forEach((name, index) => cli("user", name, "--role", index === 0 ? "admin" : "receptionist"));
  await launchServer();
  const [admin, first, second] = await Promise.all(accounts.map((name, index) => login(name, tills[index])));
  const denied = await request("/api/state", null);
  assert.ok([401, 403].includes(denied.code));
  await deny(second, "setting", { mode: "on_payment" });
  const original = await send(first, "open", { customer: "Anita", table: "Booth 4" });
  const tabId = original.tabId;
  assert.ok(tabId, "open must return canonical tab id");
  const load = () => ok("/api/state", first);
  const liveTab = async (id) => (await load()).tabs.find((t) => t.id === id);
  const rev = async (id) => (await liveTab(id)).revision;
  assert.equal((await liveTab(tabId)).mode, "present_first");
  await send(admin, "setting", { mode: "on_payment" });
  assert.equal((await liveTab(tabId)).mode, "present_first");
  await deny(second, "lines", {
    tabId,
    revision: await rev(tabId),
    lines: [{ description: "Invalid", quantity: 1, unitPaise: 100 }]
  });
  const lines = [{ description: "Game session", quantity: 1, unitPaise: 50000 }];
  await send(first, "lines", { tabId, revision: await rev(tabId), lines });
  await send(first, "check", { tabId });
  await send(first, "lines", {
    tabId,
    revision: await rev(tabId),
    lines: [...lines, { description: "Sandwich", quantity: 1, unitPaise: 35000 }]
  });
  await send(first, "check", { tabId });
  await deny(first, "collect", { tabId, amountPaise: 1, tender: "upi", verified: false, reference: "unconfirmed" });
  mark("Running tab keeps opening print mode and rejects non-owner changes across tills");
  const advanceId = randomUUID();
  const advance = { tabId, amountPaise: 40000, tender: "cash", verified: true };
  const advanceFirst = await send(first, "collect", advance, advanceId);
  assert.deepEqual(await send(first, "collect", advance, advanceId), advanceFirst);
  await deny(second, "issue", { tabId, revision: await rev(tabId) });
  const issue = { tabId, revision: await rev(tabId) };
  const issueId = randomUUID();
  const race = await Promise.all([send(first, "issue", issue, issueId), send(first, "issue", issue, issueId)]);
  assert.deepEqual(race[0], race[1]);
  const billId = race[0].billId;
  assert.ok(billId);
  await deny(second, "collect", { billId, amountPaise: 45000, tender: "cash", verified: true });
  await send(admin, "credit", { billId, customer: "Anita", dueDate: "2030-01-01" });
  const card = { billId, amountPaise: 45000, tender: "card", verified: true, reference: "CARD-APPROVED-TEST-1" };
  const adminAtSecondTill = await login("admin", tills[2]);
  const paymentRace = await Promise.all(
    [admin, adminAtSecondTill].map((token) =>
      request("/api/command", token, {
        id: randomUUID(),
        action: "collect",
        ...card
      })
    )
  );
  assert.ok(
    paymentRace.some((result) => result.code >= 200 && result.code < 300),
    JSON.stringify(paymentRace)
  );
  mark("Advance replay and concurrent issue against one tab, admin credit/collection, card reference collision");
  const createTab = async (name, totalPaise) => {
    const { tabId: id } = await send(first, "open", { customer: name, table: "Counter" });
    assert.equal((await liveTab(id)).mode, "on_payment");
    await send(first, "lines", {
      tabId: id,
      revision: await rev(id),
      lines: [{ description: "Counter item", quantity: 1, unitPaise: totalPaise }]
    });
    return id;
  };
  const next = await createTab("Cash counter", 12000);
  const checkout = await send(first, "checkout", {
    tabId: next,
    revision: await rev(next),
    amountPaise: 12000,
    tender: "cash",
    verified: true
  });
  assert.ok(checkout.billId);
  await send(admin, "setting", { mode: "present_first" });
  // Two old unpaid bills settled by one UPI payment with allocations of unequal size.
  async function oldDue(total) {
    const { tabId: id } = await send(first, "open", { customer: "Old dues", customerKey: "qa-old-dues", table: "" });
    await send(first, "lines", {
      tabId: id,
      revision: await rev(id),
      lines: [{ description: "Old item", quantity: 1, unitPaise: total }]
    });
    return (await send(first, "issue", { tabId: id, revision: await rev(id) })).billId;
  }
  const oldA = await oldDue(10000);
  const oldB = await oldDue(20000);
  const settlement = await send(admin, "collect", {
    allocations: [
      { billId: oldA, amountPaise: 10000 },
      { billId: oldB, amountPaise: 18000 }
    ],
    amountPaise: 28000,
    tender: "upi",
    verified: true,
    reference: "UPI-APPROVED-TEST-2"
  });
  assert.ok(settlement.paymentId);
  await deny(admin, "collect", { billId: oldB, amountPaise: 2100, tender: "cash", verified: true });
  mark("Combined pay-first checkout, prior dues stay on original bills and overcollection refused");
  await send(admin, "refund", {
    paymentId: settlement.paymentId,
    billId: oldB,
    amountPaise: 1000,
    reason: "Merchant confirmed payment reversal"
  });
  const report = await ok("/api/reports?from=2020-01-01&to=2099-12-31", admin);
  for (const [key, value] of Object.entries({
    billedPaise: 127000,
    collectedPaise: 125000,
    refundPaise: 1000,
    outstandingPaise: 3000,
    advancePaise: 0
  }))
    assert.equal(report[key], value, key + " in " + JSON.stringify(report));
  assert.deepEqual(report.byTender, { cash: 52000, upi: 28000, card: 45000 });
  mark("Exact paise reconciled: four bills, three tenders, two prior allocations, partial advance, one reversal");
  await send(admin, "sale_credit", { billId: oldB, amountPaise: 500, reason: "Reduce earlier overcharge" });
  const adjusted = await ok("/api/reports?from=2020-01-01&to=2099-12-31", admin);
  assert.equal(adjusted.adjustmentsPaise, 500);
  assert.equal(adjusted.outstandingPaise, 2500);
  assert.equal(adjusted.netBilledPaise, 126500);
  assert.equal(adjusted.collectedPaise, 125000);
  await hardwareFreeBrowser();
  return { deviceKeys, admin, first, second, tabId, billId, checkout, oldA, oldB, settlement };
}

function snapshot(file) {
  // Independent SQL check. Read only the local disposable fixture and calculate
  // expected amounts from rows instead of trusting app-generated totals.
  const script = [
    "import json, sqlite3, sys",
    "db=sqlite3.connect(sys.argv[1]); out={}",
    "for t in ('bills','payments','refunds','allocations','documents','jobs','commands','events','credits','tabs'):",
    "    out[t]=db.execute('select count(*) from '+t).fetchone()[0]",
    "out['gross']=db.execute('select sum(total) from bills').fetchone()[0]",
    "out['paid']=db.execute('select sum(amount) from payments').fetchone()[0]",
    "out['applied']=db.execute('select sum(amount) from allocations').fetchone()[0]",
    "out['lost']=db.execute('select sum(amount) from refunds').fetchone()[0]",
    "out['tender']=dict(db.execute('select tender,sum(amount) from payments group by tender'))",
    "out['credit']=db.execute('select customer,actor from credits').fetchall()",
    "out['uiReference']=db.execute('select actor,till,count(*) from payments where ref=? group by actor,till',('UI-CARD-450',)).fetchall()",
    "out['printGroups']=0",
    "out['expectedJobs']=0",
    "for doc,raw in db.execute('select id,body from documents'):",
    " body=json.loads(raw)",
    " expected=body['print_copies']",
    " queued=db.execute('select copy,seq from jobs where doc=? and reprint=0 order by seq',(doc,)).fetchall()",
    " out['expectedJobs']+=len(expected)",
    " out['printGroups']+=int(expected!=[c for c,_ in queued] or (len(queued)==2 and queued[1][1]!=queued[0][1]+1))",
    "out['integrity']=db.execute('pragma integrity_check').fetchone()[0]",
    "out['fk']=db.execute('pragma foreign_key_check').fetchall()",
    "print(json.dumps(out))"
  ].join("\n");
  const result = spawnSync("python3", ["-c", script, file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

try {
  const data = await tests();
  const actual = snapshot(db);
  assert.equal(actual.gross, 223000);
  assert.equal(actual.paid, 221000);
  assert.equal(actual.applied, actual.paid);
  assert.equal(actual.lost, 1000);
  assert.deepEqual(actual.tender, { cash: 92000, upi: 39000, card: 90000 });
  assert.equal(actual.bills, 6);
  assert.equal(actual.payments, 7);
  assert.deepEqual(actual.credit, [["Anita", "admin"]]);
  assert.deepEqual(actual.uiReference, [["admin", tills[0], 1]]);
  assert.equal(actual.printGroups, 0);
  assert.equal(actual.jobs, actual.expectedJobs);
  assert.equal(actual.integrity, "ok");
  assert.deepEqual(actual.fk, []);
  mark(
    "Independent SQL reconciled all six sales, seven payments, allocations, reversal, credit approval, printed pairs and receiving till"
  );
  const claim = (key) => ok("/api/print/claim", key, {});
  const outcome = (key, id, status) =>
    ok("/api/print/outcome", key, { attempt_id: id, status, detail: "simulated spooler" });
  const [keyA, keyB] = data.deviceKeys;
  let claimed = await claim(keyB);
  while (claimed && claimed.document.print_copies.length === 1) {
    await outcome(keyB, claimed.attempt_id, "spooled");
    claimed = await claim(keyB);
  }
  assert.ok(claimed, "Expected an immediate combined bill pair on the owning till");
  assert.equal(claimed.document.till, tills[1]);
  assert.equal(claimed.copy, "customer");
  assert.equal(await claim(keyB), null);
  assert.equal(
    (await request("/api/print/outcome", keyA, { attempt_id: claimed.attempt_id, status: "spooled" })).code,
    403
  );
  await outcome(keyB, claimed.attempt_id, "spooled");
  const vcopy = await claim(keyB);
  assert.equal(vcopy.copy, "venue");
  assert.equal(vcopy.document.id, claimed.document.id);
  await outcome(keyB, vcopy.attempt_id, "uncertain");
  assert.equal(await claim(keyB), null);
  await send(data.first, "print_resolve", {
    jobId: vcopy.job_id,
    decision: "reprint",
    reason: "No venue slip in simulated spooler"
  });
  const retry = await claim(keyB);
  assert.equal(retry.copy, "venue");
  assert.equal(retry.document.id, vcopy.document.id);
  assert.equal(retry.reprint, true);
  assert.notEqual(retry.attempt_id, vcopy.attempt_id);
  assert.ok(
    (await request("/api/print/outcome", keyB, { attempt_id: vcopy.attempt_id, status: "spooled" })).code >= 400
  );
  await outcome(keyB, retry.attempt_id, "spooled");
  mark(
    "Till-scoped printer authorization, paired ordering, uncertain outcome recovery and stale acknowledgment rejection"
  );
  const postRecovery = snapshot(db);
  for (const col of ["gross", "paid", "lost", "bills", "payments", "documents", "jobs"])
    assert.equal(postRecovery[col], actual[col]);
  const providerFile = path.join(tmp, "settled.csv"),
    bankFile = path.join(tmp, "deposits.csv");
  await writeFile(
    providerFile,
    [
      "entry_id,batch,kind,tender,reference,gross_paise,fee_paise,fee_tax_paise",
      "entry1,payout1,payment,card,CARD-APPROVED-TEST-1,45000,100,18",
      "entry2,payout1,payment,card,UI-CARD-450,45000,100,18",
      "entry3,payout1,payment,upi,UPI-APPROVED-TEST-2,28000,0,0",
      "entry4,payout1,payment,upi,UI-UPI-110,11000,0,0",
      "entry5,payout1,refund,upi,UPI-APPROVED-TEST-2,-1000,0,0"
    ].join("\n")
  );
  async function payout(net) {
    await writeFile(bankFile, "bank_entry_id,batch,net_paise\ntransfer1,payout1," + net + "\n");
    const result = spawnSync(
      "python3",
      [
        path.join(root, "venue/reconcile.py"),
        "--db",
        db,
        "--from",
        "2020-01-01",
        "--to",
        "2099-12-31",
        "--provider",
        providerFile,
        "--bank",
        bankFile
      ],
      { encoding: "utf8" }
    );
    assert.ok([0, 1].includes(result.status), result.stderr);
    return { code: result.status, body: JSON.parse(result.stdout) };
  }
  const matched = await payout(127764);
  assert.equal(matched.code, 0, JSON.stringify(matched.body));
  const mismatch = await payout(127763);
  assert.equal(mismatch.code, 1);
  assert.equal(mismatch.body.payouts.bankDifferences[0].expectedBankPaise, 127764);
  mark("Provider and bank matched after fees and fee tax; a one-paise short payout independently fails reconciliation");
  const backup = path.join(tmp, "backup.db"),
    restored = path.join(tmp, "restored.db"),
    archive = path.join(tmp, "archive.jsonl"),
    replica = path.join(tmp, "replica.db");
  cli("backup", backup);
  function other(dest, ...args) {
    return spawnSync("python3", [script, "--db", dest, ...args], { encoding: "utf8" });
  }
  assert.equal(other(restored, "restore", backup).status, 0);
  assert.deepEqual(snapshot(restored), postRecovery);
  await writeFile(archive, cli("export-events") + "\n", { mode: 0o600 });
  assert.equal(other(replica, "replica-import", archive).status, 0);
  assert.equal(other(replica, "replica-import", archive).status, 0);
  assert.notEqual(other(replica, "device", "SECOND-WRITER").status, 0);
  assert.notEqual(other(restored, "restore", backup).status, 0);
  mark(
    "Backup restored into a fresh database, pre-existing destination protected, event replay idempotent and replica financial writer fenced"
  );
  const stateBefore = await ok("/api/state", data.admin);
  await stopServer();
  await launchServer();
  const stateAfter = await ok("/api/state", await login("admin", tills[0]));
  assert.deepEqual(stateAfter.bills, stateBefore.bills);
  assert.deepEqual(stateAfter.tabs, stateBefore.tabs);
  assert.deepEqual(snapshot(db), postRecovery);
  mark("Authority restart preserves open occupancy, balances, documents, queues and totals");
  await gameAcceptance();
  await stopServer();
  const incremental = cli("export-events", "--after", String(postRecovery.events)).split("\n").map(JSON.parse);
  assert.ok(incremental.length > 1);
  const head = incremental[incremental.length - 1];
  const priorCursor = postRecovery.events;
  assert.equal(incremental[0].seq, priorCursor + 1);
  const suffix = path.join(tmp, "after-disconnect.jsonl");
  await writeFile(
    suffix,
    incremental
      .slice(1)
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n"
  );
  assert.notEqual(other(replica, "replica-import", suffix).status, 0);
  function headOfReplica() {
    const result = spawnSync(
      "python3",
      [
        "-c",
        "import sqlite3,sys,json;print(json.dumps(sqlite3.connect(sys.argv[1]).execute('select seq,digest from replica_events order by seq desc limit 1').fetchone()))",
        replica
      ],
      { encoding: "utf8" }
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.equal(headOfReplica()[0], priorCursor);
  await writeFile(suffix, incremental.map((e) => JSON.stringify(e)).join("\n") + "\n");
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(other(replica, "replica-import", suffix).status, 0);
    assert.deepEqual(headOfReplica(), [head.seq, head.digest]);
  }
  mark(
    "Isolated archive rejects gapped replay, then catches up through the exact venue digest including an offline-issued bill"
  );
  const runFreeze = (digest) =>
    spawnSync("python3", [path.join(root, "venue/cutover/local_fence.py"), db, "--expected-digest", digest], {
      encoding: "utf8"
    });
  assert.notEqual(runFreeze("stale-digest").status, 0);
  const frozen = runFreeze(head.digest);
  assert.equal(frozen.status, 0, frozen.stderr);
  assert.equal(JSON.parse(frozen.stdout).seq, head.seq);
  const frozenBackup = path.join(tmp, "frozen-backup.db"),
    frozenRestore = path.join(tmp, "frozen-restore.db");
  cli("backup", frozenBackup);
  const restore = other(frozenRestore, "restore", frozenBackup);
  assert.equal(restore.status, 0, restore.stderr);
  assert.deepEqual(snapshot(frozenRestore), snapshot(db));
  for (const file of [db, frozenRestore]) {
    const blocked = spawnSync(
      "python3",
      ["-c", "import sqlite3,sys;sqlite3.connect(sys.argv[1]).execute('update bills set id=id')", file],
      { encoding: "utf8" }
    );
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /writer is fenced/i);
  }
  mark("Digest-verified venue handoff freezes financial writes on the source and survives verified backup and restore");
  console.log("Venue acceptance passed with " + checks.length + " checks.");
} finally {
  if (browser) await browser.close();
  await stopServer();
  await rm(tmp, { recursive: true, force: true });
}

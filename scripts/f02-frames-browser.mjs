// Local browser acceptance. Start from the checkout root.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

const storageKey = "game-parlour-management-system/v1";
const button = (region, name) => region.getByRole("button", { name, exact: true });
const now = new Date("2026-12-01T09:00:00Z");
const startedAt = new Date(now - 60 * 60000).toISOString();

function fixture(status) {
  const station = {
    id: "station",
    name: status === "paused" ? "Snooker" : "Pool",
    mode: "timed",
    active: true,
    ltpEnabled: false, frameBreakEnabled: true
  };
  const rule = {
    id: "price",
    stationId: station.id,
    label: "All day",
    startMinute: 0,
    endMinute: 1440,
    hourlyRate: 120
  };
  const customer = { customerId: "guest", customerName: "Test Guest", customerPhone: "9000000001" };
  const paused = status === "paused";
  const item = (id, name, price, stockQty) => ({
    id,
    name,
    price,
    stockQty,
    category: "Food",
    isReusable: false,
    active: true,
    unit: "piece"
  });
  const combo = {
    id: "meal",
    name: "Snack and drink",
    type: "consumables",
    active: true,
    price: 75,
    includedMinutes: 0,
    stationIds: [],
    fixedItems: [{ sellableOptionId: "chips", quantity: 1 }],
    definitionRevision: 1,
    choiceGroups: [{ id: "beverage", label: "Choose drink", requiredQuantity: 1, optionIds: ["juice", "cola"] }],
    createdAt: startedAt,
    updatedAt: startedAt
  };
  return {
    users: [{ id: "qa", name: "QA", username: "qa", password: "f04-test", role: "admin", active: true }],
    customers: [
      { id: customer.customerId, name: customer.customerName, phone: customer.customerPhone, createdAt: startedAt }
    ],
    businessProfile: { name: "F04 venue", logoText: "F04", address: "Test", primaryPhone: "", receiptFooter: "" },
    inventoryCategories: ["Food"],
    inventoryItems: [
      item("chips", "Salted chips", 45, 3),
      item("juice", "Apple juice", 50, 2),
      item("cola", "Cola", 40, 1)
    ],
    combos: [
      combo,
      { ...combo, id: "archived", name: "Archived meal", active: false },
      { ...combo, id: "game", type: "game", stationIds: ["station"], name: "Game pot", includedMinutes: 30 }
    ],
    stations: [station],
    pricingRules: [rule],
    bills: [],
    payments: [],
    auditLogs: [],
    customerTabs: [],
    sessionPauseLogs: paused
      ? [{ id: "pause", sessionId: "session", pausedAt: new Date(now - 15 * 60000).toISOString() }]
      : [],
    sessions: [
      {
        ...customer,
        id: "session",
        stationId: station.id,
        stationNameSnapshot: station.name,
        mode: "timed",
        status,
        startedAt,
        items: [],
        pricingSnapshot: [rule],
        pauseLogIds: paused ? ["pause"] : [],
        playMode: "group"
      }
    ]
  };
}

async function signIn(page) {
  await page.getByLabel("Username").fill("qa");
  await page.getByLabel("Password", { exact: true }).fill("f04-test");
  await button(page, "Sign In").click();
}

async function persisted(page) {
  return page.evaluate(
    (key) => ({
      state: JSON.parse(localStorage.getItem(key)),
      receipts: Object.keys(localStorage)
        .filter((k) => k.startsWith("bp-receipt-outbox-v1:"))
        .map((k) => JSON.parse(localStorage.getItem(k)).document)
    }),
    storageKey
  );
}

async function scenario(browser, origin, status) {
  const context = await browser.newContext({viewport:{width:status==="active"?1280:420,height:900}});
  try {
    let printed;
    await context.route("**/*", route => {
      const url=new URL(route.request().url());
      if(url.origin===origin) return route.continue();
      if(status==="paused" && url.href==="http://127.0.0.1:18765/status") return route.abort();
      if(url.href==="http://127.0.0.1:18765/status") return route.fulfill({json:{ready:true,token:"local-test",capabilities:["frame-slip-v2"]}});
      if(url.href==="http://127.0.0.1:18765/frame-slip") {printed=route.request().postDataJSON();return route.fulfill({json:{accepted:true,version:2}});}
      return route.abort();
    });
    const page=await context.newPage(); page.setDefaultTimeout(10000);
    const errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.clock.setFixedTime(now);
    const seed=fixture("active");
    await page.addInitScript(({key,seed})=>{if(window.top===window&&!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(seed));},{key:storageKey,seed});
    await page.goto(origin);await signIn(page);await button(page,"Manage").click();
    const manage=page.getByRole("dialog",{name:/Manage/});
    await page.getByLabel("Two or more players are playing").check();
    await button(page,"Frame break").click();
    const editor=page.getByRole("dialog",{name:"Frame break",exact:true});
    await expect(editor.getByLabel("Frame duration (minutes)")).toHaveValue("60");
    await button(editor,"Cancel").click();
    let state=(await persisted(page)).state;
    assert.equal(state.sessions[0].status,"paused");assert.ok(state.sessions[0].frameState.pending);
    assert.equal(state.bills.length,0);assert.equal(state.payments.length,0);
    await page.reload();await signIn(page);await button(page,"Manage").click();
    await button(page,"Finish pending frame").click();
    await editor.getByLabel("Losing player").fill("B");await editor.getByLabel("Frame duration (minutes)").fill("5.245");
    await button(editor,"Save frame").click();await expect(editor).toHaveCount(0);
    state=(await persisted(page)).state;assert.equal(state.sessions[0].frameState.frames[0].amount,10.49);assert.equal(state.sessions[0].status,"paused");
    await page.clock.setFixedTime(new Date("2026-12-01T09:05:00Z"));
    await page.getByRole("button",{name:/> Resume Session/}).click();
    await page.clock.setFixedTime(new Date("2026-12-01T09:15:30Z"));
    await page.getByLabel("Two or more players are playing").check();await button(page,"Frame break").click();
    await expect(editor.getByLabel("Frame duration (minutes)")).toHaveValue("10.5");
    await editor.getByLabel("Losing player").fill("C");await editor.getByLabel("Frame duration (minutes)").fill("5.245");await button(editor,"Save frame").click();await expect(editor).toHaveCount(0);
    state=(await persisted(page)).state;assert.equal(state.sessions[0].frameState.frames.length,2);
    const search=page.getByRole("textbox",{name:"Search inventory item"});await search.fill("Salted chips");await search.press("Enter");await button(page,"Add Item").click();
    async function assertSlip(expected) {
      printed = undefined;
      await button(page,"Print frames").click();
      if(status==="paused") {
        const popup=page.getByRole("dialog",{name:"Frame slip",exact:true});
        const slip=popup.getByRole("article",{name:"Player settlement slip"});
        await expect(slip.locator("tbody").getByRole("cell")).toHaveText(expected.flatMap(row => [row.loser, row.minutes+" min", "₹"+row.amount.toFixed(2), "₹"+row.settleRupees]));
        await expect(slip.locator("tfoot").locator("th,td")).toHaveText(["Combined", Number(expected.reduce((n,row)=>n+row.minutes,0).toFixed(6))+" min", "₹"+(expected.reduce((n,row)=>n+Math.round(row.amount*100),0)/100).toFixed(2), "₹"+expected.reduce((n,row)=>n+row.settleRupees,0)]);
        await slip.screenshot({path:"/private/tmp/f02-local-rounding-slip.png"});
        await button(popup,"Close").click();
        assert.equal(printed,undefined);
      } else {
        await expect.poll(()=>printed).toBeTruthy();
        // The helper payload must carry independently computed cumulative allocations.
        assert.deepEqual(printed.rows,expected);
      }
    }
    await assertSlip([{loser:"B",minutes:5.245,amount:10.49,settleRupees:10},{loser:"C",minutes:5.245,amount:10.49,settleRupees:11}]);
    // Appending preserves the earlier printed allocations, despite the third fraction.
    await page.clock.setFixedTime(new Date("2026-12-01T09:16:00Z"));
    await page.getByRole("button",{name:/> Resume Session/}).click();
    await page.clock.setFixedTime(new Date("2026-12-01T09:16:30Z"));
    await page.getByLabel("Two or more players are playing").check();await button(page,"Frame break").click();
    await expect(editor.getByLabel("Frame duration (minutes)")).toHaveValue("0.5");
    await editor.getByLabel("Losing player").fill("D");await editor.getByLabel("Frame duration (minutes)").fill("5.245");
    await button(editor,"Save frame").click();await expect(editor).toHaveCount(0);
    await assertSlip([{loser:"B",minutes:5.245,amount:10.49,settleRupees:10},{loser:"C",minutes:5.245,amount:10.49,settleRupees:11},{loser:"D",minutes:5.245,amount:10.49,settleRupees:10}]);
    // Correcting the first duration must disclose downstream rounding changes.
    await button(page,"Edit frame").first().click();
    await editor.getByLabel("Frame duration (minutes)").fill("5");
    await expect(editor).toContainText("C: ₹11 → ₹10");
    await expect(editor).toContainText("D: ₹10 → ₹11");
    await button(editor,"Save frame").click();await expect(editor).toHaveCount(0);
    await assertSlip([{loser:"B",minutes:5,amount:10,settleRupees:10},{loser:"C",minutes:5.245,amount:10.49,settleRupees:10},{loser:"D",minutes:5.245,amount:10.49,settleRupees:11}]);
    await page.reload();await signIn(page);await button(page,"Manage").click();
    await button(page,"Previous slips on this till").click();
    const history=page.getByRole("dialog",{name:"Previous slips on this till",exact:true});
    const earlier=history.locator("details").filter({has:page.locator("summary",{hasText:"Earlier version"})});
    await expect(earlier).toHaveCount(2);
    const original=earlier.last();
    await original.locator("summary").click();
    const historicalCells=await original.locator("tbody").getByRole("cell").allTextContents();
    assert.deepEqual(historicalCells.slice(0,8),["B","5.245 min","₹10.49","₹10","C","5.245 min","₹10.49","₹11"]);
    await button(history,"Close").click();
    assert.equal((await persisted(page)).state.bills.length,0);
    await page.screenshot({path:"/private/tmp/f02-"+status+".png",fullPage:true});
    await button(page,"Proceed to Checkout").click();
    const reconciliation=page.getByRole("region",{name:"Frame settlement reconciliation"});
    await expect(reconciliation).toBeVisible();
    for(const label of ["Calculated frames","Players settle","Venue gaming charge","Gaming minus frames","Player rounding","Before bill round-off","Bill round-off","Authoritative bill total","Bill minus player allocations"]) await expect(reconciliation).toContainText(label);
    // Frame F=30.98, S=31; venue G=142, food=45, T=187. No frame adjustment is a bill charge.
    for(const value of ["30.98","31.00","142.00","111.02","0.02","187.00","156.00"]) await expect(reconciliation).toContainText(value);
    await button(page,"Issue Bill").click();
    await expect(button(page,"Issue Bill")).toHaveCount(0);
    await page.reload();state=(await persisted(page)).state;
    assert.equal(state.bills.length,1);assert.equal(state.bills[0].total,187);assert.equal(state.payments.length,1);
    assert.equal(state.sessions[0].frameState.frames.length,3);assert.equal(state.sessions[0].status,"closed");
    assert.equal(state.bills[0].lines.filter(l=>l.type==="session_charge")[0].total,142);
    assert.deepEqual(errors,[]);console.log("PASS F02",status,"cancel/reload/cumulative rounding/append stability/correction/print/ordinary bill and food");
  } finally {await context.close();}
}
const server = await createServer({
  envDir: false,
  logLevel: "error",
  define: { "import.meta.env.VITE_SUPABASE_URL": '""', "import.meta.env.VITE_SUPABASE_ANON_KEY": '""' },
  server: { host: "127.0.0.1", port: 0, hmr: false }
});
try {
  await server.listen();
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (existsSync(chrome) ? chrome : undefined)
  });
  try {
    for (const status of ["active", "paused"])
      await scenario(browser, "http://127.0.0.1:" + server.httpServer.address().port, status);
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}

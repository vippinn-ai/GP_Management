import { expect } from "@playwright/test";
import { scenario, button, dialog, card, item, data, sampleGame, browser } from "./f17-harness.mjs";

function seedHops(state) {
  const current = state.sessions[0];
  for (const [index, name] of ["Linked table", "Possible table"].entries()) {
    const end = Date.parse(current.startedAt) - index * 3600000;
    state.auditLogs.push({
      ...state.auditLogs.find((log) => log.entityId === current.id),
      id: "audit-prior-game-" + index,
      entityId: "prior-game-" + index,
      createdAt: new Date(end - 1800000).toISOString()
    });
    state.sessions.push({
      ...current,
      id: "prior-game-" + index,
      stationNameSnapshot: name,
      status: "closed",
      closeDisposition: "hopped",
      startedAt: new Date(end - 1800000).toISOString(),
      endedAt: new Date(end).toISOString()
    });
  }
  current.continuedFromSessionIds = ["prior-game-0"];
}

async function candidates(page) {
  await card(page, "Pool 03").click();
  await button(page, "Review & issue bill →").click();
  const linked = page.getByRole("checkbox", { name: /Linked table.*linked continuation/ });
  const possible = page.getByRole("checkbox", { name: /Possible table.*possible match/ });
  await expect(linked).toBeChecked();
  await expect(possible).not.toBeChecked();
  page.once("dialog", (d) => d.accept());
  await linked.click();
  await expect(linked).toHaveCount(1);
  await expect(linked).not.toBeChecked();
  await linked.check();
  page.once("dialog", (d) => d.dismiss());
  await possible.click();
  await expect(possible).not.toBeChecked();
  page.once("dialog", (d) => d.accept());
  await possible.check();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  const { sessions } = await data(page);
  const billId = (await sampleGame(page)).closedBillId;
  expect(billId).toBeTruthy();
  expect(sessions.map((s) => s.closedBillId)).toEqual([billId, billId, billId]);
}

async function framesAndReload(page) {
  await card(page, "Pool 03").tap();
  const frames = dialog(page, "Frame breaks");
  const editor = dialog(page, "Frame break");
  const begin = async () => {
    await button(page, "Frames").tap();
    await frames.getByLabel("Two or more players are playing").check();
    await button(frames, "Frame break").tap();
  };
  const save = async (loser, duration) => {
    await editor.getByLabel("Losing player").fill(loser);
    await editor.getByLabel("Frame duration").fill(duration);
    await button(editor, "Save frame").tap();
    await expect(editor).toHaveCount(0);
  };
  await begin();
  await button(editor, "Keep pending").tap();
  const pendingId = (await sampleGame(page)).frameState.pending.id;
  await button(frames, "Close").tap();
  await button(page, "Manage session").tap();
  const pendingManage = page.locator(".pos-manage");
  await expect(button(pendingManage, "Game hop")).toBeDisabled();
  await button(pendingManage, "Back to sessions").last().tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await sampleGame(page)).frameState.pending.id).toBe(pendingId);
  await page.reload();
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("local-pos");
  await button(page, "Sign In").click();
  await card(page, "Pool 03").tap();
  await button(page, "Game hop").tap();
  await expect(button(frames, "Finish pending frame")).toBeVisible();
  expect((await sampleGame(page)).frameState.pending.id).toBe(pendingId);
  await button(frames, "Finish pending frame").tap();
  await save("First player", "12");
  await button(frames, "Close").tap();
  await button(page, "Resume").tap();
  await begin();
  await save("Second player", "8");
  await button(frames, "Print frames").tap();
  const slip = dialog(page, "Frame slip");
  await expect(slip.locator("tbody tr")).toHaveCount(2);
  await expect(slip.locator("tfoot")).toContainText("₹80.00");
  await button(slip, "Close").tap();
  await expect(frames).toContainText("Printer unavailable");
  await button(frames, "Previous slips on this till").tap();
  const history = dialog(page, "Previous slips on this till");
  await history.getByText(/Current version/).tap();
  await expect(history.locator("tbody tr")).toHaveCount(2);
  await button(history, "Close").tap();
  await button(frames, "Close").tap();
  await button(page, "Manage session").tap();
  const manage = page.locator(".pos-manage");
  for (const name of ["Edit", "Delete"]) {
    await expect(button(manage, name)).toHaveCount(2);
    await expect(button(manage, name).first()).toBeDisabled();
    await expect(button(manage, name).last()).toBeDisabled();
  }
  await button(manage, "Back to sessions").last().tap();
  await button(page, "Review & issue bill →").click();
  const reconciliation = page.getByLabel("Frame settlement reconciliation");
  await expect(reconciliation).toContainText("₹80.00");
  expect((await data(page)).bills).toHaveLength(2);
}

async function completeHop(page) {
  await card(page, "Pool 03").click();
  await button(page, "Game hop").tap();
  await button(page, "Confirm Game Hop").tap();
  await expect(dialog(page, "Continue Customer")).toBeVisible();
}

async function billAndDone(page) {
  await completeHop(page);
  const frozen = (await sampleGame(page)).endedAt;
  await button(page, "Bill & Done").click();
  const review = dialog(page, "Bill Hopped Session");
  await expect(button(review, "Game hop")).toHaveCount(0);
  await button(review, "Start New Game Instead").click();
  await button(page, "Bill & Done").click();
  await review.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(review, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  const session = await sampleGame(page);
  expect(session.endedAt).toBe(frozen);
  expect(session.closedBillId).toBeTruthy();
}

async function changeCustomer(page) {
  await completeHop(page);
  await button(page, "Change Customer").tap();
  await page.getByRole("combobox", { name: "Station" }).selectOption({ label: "Pool 02" });
  await page.getByLabel("Customer Name").fill("Unrelated guest");
  await button(page, "Start Session").tap();
  await expect(page.locator(".pos-session-banner")).toContainText("Unrelated guest");
  await expect(page.locator(".pos-lines")).not.toContainText("Pool 03");
  const { sessions, bills } = await data(page);
  expect(bills).toHaveLength(2);
  expect(sessions.find((s) => s.id === "sample-game")).toMatchObject({
    closeDisposition: "hopped",
    customerName: "Aman"
  });
  expect(sessions.find((s) => s.customerName === "Unrelated guest").continuedFromSessionIds ?? []).toEqual([]);
}

function localMinute(date, offset) {
  const shifted = new Date(date.getTime() + offset * 60000);
  return new Date(shifted.getTime() - shifted.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

async function timing(page) {
  await card(page, "Pool 03").tap();
  await button(page, "Pause").tap();
  await button(page, "Resume").tap();
  await button(page, "Manage session").tap();
  const manage = page.locator(".pos-manage");
  const anchor = new Date();
  const pausedAt = localMinute(anchor, -15);
  const resumedAt = localMinute(anchor, -10);
  await button(manage, "Edit").click();
  await manage.getByLabel("Paused At").fill(pausedAt);
  await manage.getByLabel("Resumed At").fill(resumedAt);
  await button(manage, "Save").click();
  await expect
    .poll(async () => (await data(page)).sessionPauseLogs[0])
    .toMatchObject({
      pausedAt: new Date(pausedAt).toISOString(),
      resumedAt: new Date(resumedAt).toISOString()
    });
  await button(manage, "Delete").click();
  await button(manage, "Cancel").click();
  expect((await data(page)).sessionPauseLogs).toHaveLength(1);
  await button(manage, "Delete").click();
  await button(manage, "Delete").click();
  await expect.poll(async () => (await data(page)).sessionPauseLogs).toHaveLength(0);
  await button(manage, "Back to sessions").first().click();
  await button(page, "Review & issue bill →").tap();
  const review = page.locator(".pos-checkout");
  const endInput = review.getByLabel("Session End Time");
  const frozen = await endInput.inputValue();
  await page.clock.setFixedTime(new Date(anchor.getTime() + 600000));
  await button(review, "Game hop").click();
  await expect(endInput).toHaveValue(frozen);
  await button(review, "Close bill").click();
  await expect(endInput).toHaveValue(frozen);
  await button(review, "Cancel").click();
  await button(page, "Review & issue bill →").click();
  expect(Date.parse(await endInput.inputValue())).toBeGreaterThan(Date.parse(frozen));
  const start = localMinute(anchor, -40);
  const end = localMinute(anchor, -10);
  await review.getByLabel("Session Start Time").fill(start);
  await endInput.fill(end);
  await review.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(review, "Issue Bill").click();
  await expect.poll(async () => (await sampleGame(page)).status).toBe("closed");
  const session = await sampleGame(page);
  expect(session.startedAt).toBe(new Date(start).toISOString());
  expect(session.endedAt).toBe(new Date(end).toISOString());
  expect((await data(page)).bills.find((b) => b.id === session.closedBillId).total).toBe(120);
}

function solo(state) {
  Object.assign(state.sessions[0], { playMode: "solo", ltpEligible: true });
}

async function soloIssue(page, won) {
  await card(page, "Pool 03").tap();
  await expect(button(page, "Frames")).toHaveCount(0);
  await item(page, "Fries").tap();
  await button(page, "Game hop").tap();
  const review = page.locator(".pos-checkout");
  await button(review, "Save Result & Hop").click();
  await expect(review).toContainText("Select the LTP result before saving");
  await button(review, "Close bill").click();
  await review.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(review, "Issue Bill").click();
  await expect(review).toContainText("Select the LTP result before issuing");
  expect((await data(page)).bills).toHaveLength(2);
  expect((await sampleGame(page)).status).toBe("active");
  await review.getByLabel("LTP Result").selectOption(won ? "won" : "lost");
  if (won) {
    await button(review, "Game hop").click();
    await button(review, "Save Result & Hop").click();
    await page.getByLabel("Continue As").selectOption("consumables");
    await button(page, "Start Consumables Tab").click();
    await button(page, "Continue Anyway").click();
    await expect(page.locator(".pos-lines")).toContainText("Game charge waived");
    await button(page, "Live Dashboard").click();
    const tab = page.locator(".customer-tab-live-card").filter({ hasText: "Aman" });
    await expect(tab).toContainText("₹340.00");
    await button(tab, "Manage Items").click();
    await expect(page.locator(".checkout-total-block")).toContainText("₹340.00");
    await button(page, "POS").click();
    if (await page.locator(".pos-floor").count()) await card(page, "Aman").click();
    await button(page, "Review & issue bill →").click();
    await review.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  }
  await button(review, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  const session = await sampleGame(page);
  expect(session.ltpDiscountApplied).toBe(won);
  expect(session.ltpOutcome).toBe(won ? "won" : "lost");
  const { bills, payments } = await data(page);
  const issued = bills.find((b) => b.id === session.closedBillId);
  if (won) expect(issued.total).toBe(140);
  else expect(issued.total).toBeGreaterThan(140);
  expect(payments.filter((p) => p.billId === issued.id).map((p) => p.amount)).toEqual([issued.total]);
}

async function chain(page) {
  await card(page, "Pool 03").tap();
  await item(page, "Cola").tap();
  const ids = ["sample-game"];
  for (const name of ["Pool 02", "Snooker 01"]) {
    await button(page, "Game hop").tap();
    await button(page, "Confirm Game Hop").tap();
    const continuation = dialog(page, "Continue Customer");
    await continuation.getByRole("combobox", { name: "Station" }).selectOption({ label: name });
    await continuation.getByLabel("Play Mode").selectOption("group");
    await button(continuation, "Start Session").tap();
    await button(page, "Continue Anyway").tap();
    await expect(page.locator(".pos-session-banner")).toContainText(name);
    const state = await data(page);
    const next = state.sessions.find((s) => s.stationNameSnapshot === name);
    expect(next.continuedFromSessionIds).toEqual(ids);
    expect(state.bills).toHaveLength(2);
    ids.push(next.id);
    await item(page, name === "Pool 02" ? "Fries" : "Burger").tap();
  }
  await button(page, "Review & issue bill →").tap();
  await expect(page.getByRole("checkbox", { name: /linked continuation/ })).toHaveCount(2);
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  const { sessions, bills } = await data(page);
  const bill = bills.find((b) => b.id === sessions[0].closedBillId);
  expect(sessions.map((s) => s.closedBillId)).toEqual([bill.id, bill.id, bill.id]);
  const items = bill.lines.filter((line) => line.type === "inventory_item");
  expect(items.map((line) => line.description).sort()).toEqual(["Burger", "Cola", "Fries"]);
}

async function separatedHop(page) {
  await card(page, "Pool 03").click();
  await button(page, "Review & issue bill →").click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("checkbox", { name: /Linked table.*linked continuation/ }).uncheck();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await data(page)).bills.length).toBe(3);
  const first = (await sampleGame(page)).closedBillId;
  expect(first).toBeTruthy();
  const source = async () => (await data(page)).sessions.find((s) => s.id === "prior-game-0");
  expect((await source()).closedBillId).toBeFalsy();
  await page.reload();
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("local-pos");
  await button(page, "Sign In").click();
  await expect(page.locator(".remote-restore-banner")).toContainText("Linked table");
  await button(page.getByRole("dialog", { name: /Saved bill/ }), "Close").click();
  await button(page, "Continue").click();
  await button(page, "Bill & Done").click();
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("cash");
  await button(page, "Issue Bill").click();
  await expect.poll(async () => (await source()).closedBillId).toBeTruthy();
  expect((await source()).closedBillId).not.toEqual(first);
  expect((await data(page)).bills).toHaveLength(4);
}

async function reprint(page) {
  const jobs = [];
  // Route both helper endpoints to an in-memory printer. Never dispatch paper.
  await page.route("http://127.0.0.1:18765/**", async (route) => {
    const request = route.request();
    if (request.url().endsWith("/status"))
      return route.fulfill({ json: { ready: true, token: "local-test", capabilities: ["frame-slip-v2"] } });
    if (!request.url().endsWith("/frame-slip")) return route.abort();
    jobs.push(request.postDataJSON());
    if (jobs.length === 1) return route.abort();
    await route.fulfill({ json: { accepted: true, version: 2 } });
  });
  await card(page, "Pool 03").tap();
  await button(page, "Frames").tap();
  const frames = dialog(page, "Frame breaks");
  await frames.getByLabel("Two or more players are playing").check();
  await button(frames, "Frame break").tap();
  const editor = dialog(page, "Frame break");
  await editor.getByLabel("Losing player").fill("Local guest");
  await editor.getByLabel("Frame duration").fill("10");
  await button(editor, "Save frame").tap();
  await button(frames, "Print frames").click();
  await expect(frames).toContainText("Printing is uncertain");
  await button(frames, "Print frames").click();
  await expect(frames).toContainText("previous print");
  expect(jobs).toHaveLength(1);
  page.once("dialog", (d) => d.accept());
  await frames.getByRole("button", { name: /I checked the printer/ }).click();
  await button(frames, "Edit frame").tap();
  await editor.getByLabel("Frame duration").fill("15");
  await button(editor, "Save frame").tap();
  await button(frames, "Print frames").click();
  await expect(frames).toContainText("Sent to printer");
  expect(jobs.map((job) => job.rows[0].amount)).toEqual([40, 60]);
  expect(jobs[0].id).not.toBe(jobs[1].id);
  await button(frames, "Previous slips on this till").tap();
  const history = dialog(page, "Previous slips on this till");
  await expect(history).toContainText("Earlier version");
  await expect(history).toContainText("Current version");
  expect((await data(page)).bills).toHaveLength(2);
}

try {
  await scenario(
    "overdue pause warning on both views",
    async (page) => {
      await expect(card(page, "Pool 03")).toContainText(/Resume now/i);
      await card(page, "Pool 03").click();
      await expect(page.locator(".pos-session-banner")).toContainText(/Resume now/i);
      await button(page, "Live Dashboard").click();
      await expect(page.locator(".station-card").filter({ hasText: "Pool 03" })).toContainText(/resume now/i);
    },
    "admin",
    768,
    (state) => {
      const game = state.sessions[0];
      game.status = "paused";
      game.pauseLogIds = ["overdue"];
      state.sessionPauseLogs = [
        { id: "overdue", sessionId: game.id, pausedAt: new Date(Date.now() - 11 * 60000).toISOString() }
      ];
    }
  );
  await scenario("uncertain print, deliberate release and corrected reprint", reprint);
  await scenario("unselected linked game remains recoverable after issue", separatedHop, "admin", 768, (state) => {
    seedHops(state);
    state.sessions.pop();
  });
  await scenario("two consecutive hops carry each source item once", chain);
  await scenario("edit and delete a pause, freeze, release and correct billing times", timing);
  for (const won of [false, true]) {
    await scenario(
      "missing LTP blocks checkout and hop, then " + (won ? "carry win into food bill" : "charge loss"),
      (page) => soloIssue(page, won),
      "admin",
      640,
      solo
    );
  }
  await scenario(
    "pending reload, multiple frames, failed printer preview, history and reconciliation",
    framesAndReload,
    "admin",
    640
  );
  await scenario("Bill & Done preserves the hop time across cancel", billAndDone);
  await scenario("Change Customer leaves the old game unbilled", changeCustomer);
  await scenario("reselect linked game and confirm a possible match", candidates, "admin", 640, seedHops);
} finally {
  await browser.close();
}

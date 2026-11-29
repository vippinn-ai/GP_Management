const fs = require("fs"),
  path = require("path"),
  root = process.cwd();
const { chromium } = require(path.join(root, "node_modules/playwright"));
const env = Object.fromEntries(
  fs
    .readFileSync(".env.e2e.local", "utf8")
    .split(/\r?\n/)
    .filter((l) => /^E2E_/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      return [
        l.slice(0, i),
        l
          .slice(i + 1)
          .trim()
          .replace(/^["']|["']$/g, "")
      ];
    })
);
const base = "https://gp-management-staging-pages.breakperfectgaminglounge.workers.dev",
  db = "tkbdyzxwwbhkpztgjjxh.supabase.co";
const roles = Object.fromEntries(
  fs
    .readFileSync(".env.e2e.roles.local", "utf8")
    .split(/\r?\n/)
    .filter((l) => /^E2E_/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1).trim()];
    })
);
if (!process.env.E2E_RUN_ID || roles.E2E_RUN_ID !== process.env.E2E_RUN_ID) throw Error("role provenance mismatch");
for (const [slot, role] of [
  ["A", "MANAGER"],
  ["B", "RECEPTIONIST"]
]) {
  env["E2E_USER_" + slot] = roles["E2E_" + role + "_USER"];
  env["E2E_PASSWORD_" + slot] = roles["E2E_" + role + "_PASSWORD"];
}
if (new URL(env.E2E_BASE_URL).origin !== base || env.E2E_USER_A === env.E2E_USER_B)
  throw Error("Staging or account identity mismatch");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  let step = "login",
    start,
    info = {},
    label = "F07 Impl " + Date.now();
  try {
    let observerSocket,
      disconnected = false,
      observerHeaders;
    const pages = await Promise.all(
      ["A", "B"].map(async (slot) => {
        const c = await browser.newContext({ baseURL: base });
        await c.route("**/*", (r) => {
          const u = new URL(r.request().url());
          if (u.origin === base) {
            const file = path.join(process.env.F07_DIST, u.pathname === "/" ? "index.html" : u.pathname);
            if (fs.existsSync(file) && fs.statSync(file).isFile()) return r.fulfill({ path: file });
            return r.abort();
          }
          return u.hostname === db ? r.continue() : r.abort();
        });
        if (slot === "B")
          await c.routeWebSocket("**/realtime/v1/websocket*", (ws) => {
            if (disconnected) {
              ws.close({ code: 1000 });
              return;
            }
            observerSocket = ws;
            ws.connectToServer();
          });
        const p = await c.newPage();
        if (slot === "B")
          p.on("request", async (r) => {
            if (r.url().includes(db + "/rest/v1/")) observerHeaders = await r.allHeaders();
          });
        p.setDefaultTimeout(45000);
        await p.goto("/");
        await p.getByLabel("Username", { exact: true }).fill(env["E2E_USER_" + slot]);
        await p.getByLabel("Password", { exact: true }).fill(env["E2E_PASSWORD_" + slot]);
        await p.getByRole("button", { name: "Sign In", exact: true }).click();
        await p
          .getByText(/^Synced(?:\s|$)/)
          .first()
          .or(p.getByText("Invalid username or password.", { exact: true }))
          .first()
          .waitFor();
        if (await p.getByText("Invalid username or password.", { exact: true }).isVisible())
          throw Error("QA login rejected " + slot);
        return p;
      })
    );
    const [a, b] = pages,
      station = env.E2E_HOP_STATION || "Playstation",
      card = (p) =>
        p.locator("article.station-card").filter({ has: p.getByRole("heading", { name: station, exact: true }) });
    console.log("actors signed in", label);
    for (const p of pages) if (!(await card(p).innerText()).includes("Available")) throw Error("Station unavailable");
    step = "start";
    await card(a).getByRole("button", { name: "Start", exact: true }).click();
    let form = a.getByRole("dialog", { name: "Start New Session" });
    await form.getByLabel("Customer Name", { exact: true }).fill(label);
    if (await form.getByLabel("Play Mode", { exact: true }).count())
      await form.getByLabel("Play Mode", { exact: true }).selectOption("group");
    await form.getByRole("button", { name: "Start Session", exact: true }).click();
    await card(b).getByText(label, { exact: false }).first().waitFor();
    await a
      .locator(".sync-detail-card")
      .getByText(/^Synced/)
      .waitFor();
    await card(a).getByText(label, { exact: false }).first().waitFor();
    const nativeDialogs = [];
    a.on("dialog", async (d) => {
      nativeDialogs.push(d.type());
      console.log("origin dialog", d.message().slice(0, 160));
      await d.dismiss();
    });
    step = "prepare";
    await card(a).getByRole("button", { name: "Manage" }).click();
    let m = a.getByRole("dialog", { name: station, exact: true });
    if (process.env.F07_SCENARIO !== "checkout-race") {
      await m.getByRole("button", { name: /Pause Session/ }).click();
      await card(b).getByText("Paused", { exact: true }).first().waitFor();
      await a
        .locator(".sync-detail-card")
        .getByText(/^Synced/)
        .waitFor();
    }
    await m.getByRole("button", { name: "Proceed to Checkout" }).click();
    m = a.getByRole("dialog", { name: "Close Session Bill" });
    await m.getByLabel(/Game hop - close station without billing/).check();
    if (process.env.F07_SCENARIO === "checkout-race") {
      step = "simultaneous checkout and hop";
      await card(b).getByRole("button", { name: "Manage" }).click();
      await b
        .getByRole("dialog", { name: station, exact: true })
        .getByRole("button", { name: "Proceed to Checkout" })
        .click();
      const bill = b.getByRole("dialog", { name: "Close Session Bill" });
      b.on("dialog", (d) => d.dismiss());
      let count = 0,
        release;
      const ready = new Promise((resolve) => {
        release = resolve;
      });
      async function race(route) {
        if (route.request().method() !== "POST") return route.continue();
        if (++count === 2) release();
        await ready;
        await route.continue();
      }
      await a.route("**/rpc/commit_game_hop", race);
      await b.route("**/rpc/commit_checkout_bill_v2", race);
      const [hop, checkout] = await Promise.all([
        a.waitForResponse((r) => r.url().endsWith("/rpc/commit_game_hop") && r.request().method() === "POST"),
        b.waitForResponse((r) => r.url().endsWith("/rpc/commit_checkout_bill_v2") && r.request().method() === "POST"),
        m.getByRole("button", { name: "Confirm Game Hop" }).click(),
        bill.getByRole("button", { name: "Issue Bill", exact: true }).click()
      ]);
      const loser = hop.ok() ? checkout : hop;
      if (
        hop.ok() === checkout.ok() ||
        !(await loser.text()).match(
          /session_not_open|session_already_billed|session_changed|target_state_changed|checkout_state_changed|session_state_changed|stale/i
        )
      )
        throw Error(
          "Race did not produce one commit and a business conflict: " +
            hop.status() +
            "/" +
            checkout.status() +
            " " +
            (await loser.text()).slice(0, 300)
        );
      console.log("Concurrent hop and checkout", hop.status(), checkout.status());
      if (checkout.ok()) {
        await card(b).getByText("Available", { exact: true }).first().waitFor();
        return;
      }
    } else if (process.env.F07_SCENARIO === "delayed-ack") {
      step = "delay successful hop acknowledgement";
      let requests = 0;
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      let auditId;
      // Both the RPC and the canonical read have 15-second timeouts. Delay
      // them in sequence to exercise the overall 20-second acknowledgement timer.
      await a.route("**/rpc/commit_game_hop", async route => {
        const req = route.request();
        if (req.method() === "POST") {
          requests++;
          auditId = req.postDataJSON().payload.payload.audit_log_id;
          await new Promise(resolve => setTimeout(resolve, 10_000));
        }
        await route.continue();
      });
      await a.route("**/rest/v1/audit_logs?**", async route => {
        const filter = new URL(route.request().url()).searchParams.get("id");
        if (auditId && filter?.includes(auditId)) await hold;
        await route.continue();
      });
      try {
        await m.getByRole("button", { name: "Confirm Game Hop" }).click();
        await a.getByRole("status", { name: "Closing session for game hop..." }).waitFor();
        await card(b).getByText("Available", { exact: true }).first().waitFor();
        await a.getByRole("dialog").getByRole("alert").filter({ hasText: "did not confirm this action in time" }).waitFor();
      } finally {
        release();
      }
      await a.getByRole("dialog", { name: "Continue Customer" }).waitFor();
      if (requests !== 1 || nativeDialogs.length) throw Error("Expected one hop and no native dialogs");
      console.log("Late acknowledgement recovered in checkout without a native dialog or retry");
    } else {
      step = "disconnect observer";
      if (!observerSocket || !observerHeaders) throw Error("Observer realtime or authentication unavailable");
      disconnected = true;
      observerSocket.close({ code: 1000 });
      await b.context().setOffline(true);
      step = "lost response and stale intent";
      let committed, original, requestHeaders, endpoint;
      let received;
      const didCommit = new Promise((resolve) => (received = resolve));
      await a.route("**/rest/v1/rpc/commit_game_hop", async (route) => {
        const req = route.request();
        if (req.method() !== "POST") return route.continue();
        if (committed) return route.continue();
        original = req.postDataJSON();
        endpoint = req.url();
        requestHeaders = await req.allHeaders();
        const stale = structuredClone(original);
        stale.payload.payload.expected_revision = "2000-01-01T00:00:00Z";
        const rejected = await a.request.post(endpoint, { headers: requestHeaders, data: stale });
        if (rejected.ok() || !(await rejected.text()).includes("session_changed")) {
          await route.abort();
          received("stale revision accepted or unexpected response");
          return;
        }
        const result = await route.fetch();
        committed = await result.json();
        if (!result.ok() || !committed.event_id) {
          await route.abort();
          received("commit failed");
          return;
        }
        await route.abort("failed");
        received("committed");
      });
      start = performance.now();
      await m.getByRole("button", { name: "Confirm Game Hop" }).click();
      if ((await didCommit) !== "committed") throw Error("Initial staging contract failed");
      info.server = committed.server_duration_ms;
      if (!(await card(b).innerText()).includes(label)) throw Error("Observer already saw release during disconnect");
      disconnected = false;
      await b.context().setOffline(false);
      const observerRelease = card(b)
        .getByText("Available", { exact: true })
        .first()
        .waitFor()
        .then(() => (info.reconnectFromClick = performance.now() - start));
      const retryButton = a
        .getByRole("button", { name: /^Retry Game Hop$/i })
        .or(a.locator(".sync-detail-card").getByRole("button", { name: "Retry", exact: true }))
        .first();
      await retryButton.waitFor();
      const sameActor = a.waitForResponse((r) => r.url() === endpoint && r.request().method() === "POST");
      await m.getByRole("button", { name: "Retry Game Hop" }).click();
      const retry = await sameActor;
      const replay = await retry.json();
      if (
        !replay.idempotent ||
        replay.event_id !== committed.event_id ||
        retry.request().postDataJSON().payload.mutation_id !== original.payload.mutation_id
      )
        throw Error("Retry identity mismatch");
      const other = await b.request.post(endpoint, {
        headers: { ...requestHeaders, authorization: observerHeaders.authorization },
        data: original
      });
      if (other.ok() || !(await other.text()).includes("mutation_identity_mismatch"))
        throw Error("Cross-actor replay failed");
      await observerRelease;
      console.log(JSON.stringify({ label, info, replayed: true, staleRejected: true, otherActorRejected: true }));
    }
    step = "continue on released station";
    let cont = a.getByRole("dialog", { name: "Continue Customer" });
    await cont
      .getByText("Station", { exact: true })
      .locator("xpath=ancestor::label")
      .locator("select")
      .selectOption({ label: station });
    await cont.getByRole("button", { name: "Start Session", exact: true }).click();
    await card(b).getByText(label, { exact: false }).first().waitFor();
    console.log("released station reused");
    step = "bill continued session";
    await card(a).getByRole("button", { name: "Manage" }).click();
    await a
      .getByRole("dialog", { name: station, exact: true })
      .getByRole("button", { name: "Proceed to Checkout" })
      .click();
    let bill = a.getByRole("dialog", { name: "Close Session Bill" });
    const [issued] = await Promise.all([
      a.waitForResponse((r) => r.url().endsWith("/rpc/commit_checkout_bill_v2") && r.request().method() === "POST"),
      bill.getByRole("button", { name: "Issue Bill", exact: true }).click()
    ]);
    console.log("financial v2 http", issued.status());
    if (!issued.ok()) throw Error("Checkout not confirmed");
    await bill.waitFor({ state: "hidden" });
    await card(b).getByText("Available", { exact: true }).first().waitFor();
    console.log("confirmed bill and second station release");
  } catch (e) {
    console.log(JSON.stringify({ step, label, info, error: String(e.message).slice(0, 2000) }));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();

import test from "node:test";
import http from "node:http";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { journal, dispatcher, renderWith, serverFor } from "./receipt-helper.mjs";

const origin = "https://cashier.example";
const number = "BILL-20261129-001";
const body = { billId: "bill-123", billNumber: number, copy: "CUSTOMER", html: "original" };
function device(db, spool) {
  return dispatcher({ db, ready: async () => true, render: async () => Buffer.from("test"), spool });
}
test("concurrent identical commands dispatch once and distinct copies retain origin scope", async () => {
  const db = journal(":memory:");
  let calls = 0;
  const submit = device(db, async () => {
    calls++;
  });
  await Promise.all([submit(origin, body), submit(origin, body)]);
  await submit(origin, { ...body, copy: "VENUE" });
  await submit("https://other.example", body);
  assert.equal(calls, 3);
  await assert.rejects(submit(origin, { ...body, html: "updated" }), { state: "conflict" });
  await assert.rejects(submit(origin, { ...body, billId: "another-bill" }), { state: "conflict" });
  db.close();
});
test("USB exception or restart preserves attempted copy and never retries", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bp-helper-test-")),
    file = path.join(dir, "queue.sqlite");
  try {
    let db = journal(file);
    await assert.rejects(
      device(db, async () => {
        throw Error();
      })(origin, body),
      { state: "uncertain" }
    );
    db.close();
    db = journal(file);
    let calls = 0;
    await assert.rejects(
      device(db, async () => {
        calls++;
      })(origin, body),
      { state: "uncertain" }
    );
    assert.equal(calls, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("disconnected printer returns unavailable before physical intent", async () => {
  const db = journal(":memory:");
  await assert.rejects(dispatcher({ db, ready: async () => false })(origin, body), {
    status: 503,
    state: "unavailable"
  });
  assert.equal(db.prepare("SELECT count(*) AS n FROM copies").get().n, 0);
  db.close();
});
test("render real HTML to 576-dot raster and a single cut", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const render = renderWith(browser);
    const html =
      '<html><head><style>.receipt-shell{width:72mm}</style></head><body><article class="receipt-shell" data-copy="CUSTOMER"><header>CUSTOMER COPY</header><div class="meta"><div>Bill: ' +
      number +
      "</div></div><div>₹0.55</div></article></body></html>";
    const packet = await render(html, number, "CUSTOMER");
    assert.deepEqual([...packet.subarray(0, 8)], [27, 64, 29, 118, 48, 0, 72, 0]);
    const height = packet.readUInt16LE(8);
    assert.equal(packet.length, 10 + height * 72 + 9);
    assert.deepEqual([...packet.subarray(-3)], [27, 105, 10]);
    await assert.rejects(render(html, number, "VENUE"), { state: "unsent" });
    await assert.rejects(
      render(html.replace("</body>", '<img src="https://untrusted.test"></body>'), number, "CUSTOMER"),
      { state: "unsent" }
    );
  } finally {
    await browser.close();
  }
});

test("batch exclusivity and accepted prefix survive a later failure", async () => {
  const db = journal(":memory:"),
    calls = [];
  const submit = device(db, async (_, name) => {
    calls.push(name);
    if (name.endsWith("VENUE")) throw Error("feed fault");
  });
  const other = { ...body, billId: "another", billNumber: "BILL-20261129-002" };
  await Promise.all([
    assert.rejects(submit(origin, [body, { ...body, copy: "VENUE" }, other]), { state: "uncertain", acceptedCount: 1 }),
    submit(origin, other)
  ]);
  assert.deepEqual(calls, [number + " CUSTOMER", number + " VENUE", other.billNumber + " CUSTOMER"]);
  db.close();
});
test("pre-dispatch rendering failure is reported as unsent", async () => {
  const db = journal(":memory:");
  let calls = 0;
  const submit = dispatcher({
    db,
    ready: async () => true,
    render: async () => {
      throw Error("Chrome not ready");
    },
    spool: async () => {
      calls++;
    }
  });
  await assert.rejects(submit(origin, [body]), { state: "unsent", status: 422, acceptedCount: 0 });
  assert.equal(calls, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM copies").get().n, 0);
  db.close();
});

test("HTTP origin, loopback Host, status, token and batch response", async () => {
  let ready = true,
    count = 0;
  const server = serverFor([origin], { printer: "simulated", ready: async () => ready }, async (_, copies) => {
    count += copies.length;
    return copies.length;
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const send = (url, extra = {}, data) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          path: url,
          method: data ? "POST" : "GET",
          headers: { Host: "127.0.0.1:18765", Origin: origin, ...extra }
        },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
        }
      );
      req.on("error", reject);
      req.end(data);
    });
  try {
    assert.equal((await send("/status", { Origin: "https://unknown.example" })).status, 403);
    assert.equal((await send("/status", { Host: "fake.example" })).status, 403);
    ready = false;
    assert.deepEqual((await send("/status")).body, { ready: false, printer: "simulated" });
    ready = true;
    const { token } = (await send("/status")).body;
    assert.equal((await send("/receipts", {}, "{}")).status, 403);
    assert.deepEqual(
      await send(
        "/receipts",
        { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        JSON.stringify({ copies: [body] })
      ),
      { status: 200, body: { accepted: true, acceptedCount: 1 } }
    );
    assert.equal(count, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("unpaid checks have distinct IDs and can never be venue originals", async () => {
  const db = journal(":memory:");
  let calls = 0;
  const submit = device(db, async () => { calls++; });
  const id = "CHECK-AABBCCDDEEFF0011";
  const check = { ...body, billId: id, billNumber: id };
  await Promise.all([submit(origin, check), submit(origin, check)]);
  await assert.rejects(submit(origin, {...check, copy: "VENUE"}), { state: "unsent" });
  await assert.rejects(submit(origin, {...check, billId: "wrong"}), { state: "unsent" });
  await assert.rejects(submit(origin, {...check, html: "changed"}), { state: "conflict" });
  assert.equal(calls, 1);
  db.close();
});

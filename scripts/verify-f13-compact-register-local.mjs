// Invoked by verify-f13-register-membership-local.mjs --compact on its loopback-only database.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function verifyCompactRegister({ admin, client, role, sqlDir }) {
  const org = "org-primary";
  const oldInfo = async () =>
    (
      await admin.query(
        "select oid,proacl,md5(pg_get_functiondef(oid)) as body from pg_proc where oid='read_peer_view(text,text,jsonb,text)'::regprocedure"
      )
    ).rows;
  const original = await oldInfo();
  await admin.query(
    await readFile(new URL("migrations/20261201171558_f13_compact_register_reads.sql", sqlDir), "utf8")
  );
  assert.deepEqual(await oldInfo(), original);
  const signatures = ["read_peer_register_list(text,jsonb,text)", "read_peer_bill_detail(text,text,text)"];
  for (const signature of signatures) {
    const {
      rows: [props]
    } = await admin.query(
      "select prosecdef as definer,provolatile as volatility,has_function_privilege('authenticated',oid,'EXECUTE') as staff,has_function_privilege('anon',oid,'EXECUTE') as anon from pg_proc where oid=$1::regprocedure",
      [signature]
    );
    assert.deepEqual(props, { definer: false, volatility: "s", staff: true, anon: false });
  }

  const read = async (sql, args) => (await client.query(sql, args)).rows[0].receipt;
  const list = (q, d = null, venue = org) => read("select read_peer_register_list($1,$2,$3) receipt", [venue, q, d]);
  const detail = (id, d = null, venue = org) => read("select read_peer_bill_detail($1,$2,$3) receipt", [venue, id, d]);
  const legacy = (q) => read("select read_peer_view($1,'register',$2,null) receipt", [org, q]);
  await role("cashier");
  const denied = async (fn) => assert.rejects(fn, (e) => e.code === "42501");
  await denied(() => list({ limit: 2 }, null, "org-other"));
  await denied(() => detail("mutator", null, "org-other"));
  for (const actor of ["inactiveMember", "missing", "anon"]) {
    await role(actor, actor === "anon" ? "anon" : "authenticated");
    await denied(() => list({ limit: 2 }));
    await denied(() => detail("b-177"));
  }
  await role("cashier");
  for (const [user, venue] of [
    ["cashier", org],
    ["other", "org-other"]
  ]) {
    await role(user);
    const sameId = await detail("mutator", null, venue);
    assert.deepEqual(
      sameId.projection.billRows.map((r) => r.organization_id),
      [venue]
    );
  }
  await role("cashier");
  await admin.query(
    "update bills set issued_at=(select issued_at from bills where organization_id=$1 and id='b-174') where organization_id=$1 and id='b-175'",
    [org]
  );
  await admin.query(
    "update organization_members set active=false where organization_id=$1 and user_id=(select id from profiles where username='cashier')",
    [org]
  );
  await denied(() => list({ limit: 2 }));
  await denied(() => detail("b-177"));
  await admin.query(
    "update organization_members set active=true where organization_id=$1 and user_id=(select id from profiles where username='cashier')",
    [org]
  );
  for (const limit of [null, 0, -1, 5001]) await assert.rejects(list({ limit }), /Unsupported visible register size/);
  await assert.rejects(detail(""), /Bill ID is required/);
  const b = "b-177";
  await admin.query(
    "update bills set raw_data=$2,station_id='qa-fixed',payment_mode='cash',customer_phone='QA-phone' where organization_id='org-primary' and id=$1",
    [
      b,
      {
        status: "pending",
        issuedAt: "2026-12-02T00:00:00Z",
        customerName: "legacy display",
        amountPaid: "11",
        amountDue: 9,
        ignoredReceiptObject: { details: "internal" },
        lines: [{ metadata: "secret" }],
        sessionId: "qa-session",
        customerId: { malformed: true }
      }
    ]
  );
  await admin.query("update payments set raw_data=$1 where organization_id='org-primary' and id='p-177'", [
    { billId: b, createdAt: "2026-12-01T15:00:00Z", memo: "ignored payment detail" }
  ]);
  const filters = [
    { limit: 1 },
    { limit: 50 },
    { limit: 51 },
    { limit: 5000 },
    { limit: 3, pattern: "%QA%linked%" },
    { limit: 2, status: "missing" },
    { limit: 8, stationId: "qa-fixed" },
    { limit: 4, customerTabOnly: true },
    { limit: 9, paymentMode: "cash" },
    { limit: 5, pattern: "%QA-phone%" },
    { limit: 11, fromIso: "2026-12-01T00:03:00Z", toIsoExclusive: "2026-12-01T00:04:00Z" }
  ];
  for (const q of filters) {
    const [{ projection: full }, compact] = await Promise.all([legacy(q), list(q)]);
    const { billRows, paymentRows, hasMore } = compact.projection;
    assert.deepEqual(
      billRows.map((r) => r.id),
      full.billRows.slice(0, q.limit).map((r) => r.id)
    );
    assert.equal(hasMore, full.billRows.length > q.limit);
    assert.deepEqual(
      paymentRows.map((r) => [r.bill_id, r.paid_at]),
      full.paymentRows.map((r) => [r.bill_id, r.paid_at])
    );
    assert.deepEqual(await list(q, compact.digest), { digest: compact.digest, projection: null });
  }
  const q = { limit: 50, pattern: "%QA%linked%" },
    compact = await list(q);
  const [row] = compact.projection.billRows;
  assert.deepEqual(row.raw_data, {
    status: "pending",
    issuedAt: "2026-12-02T00:00:00Z",
    customerName: "legacy display",
    amountPaid: "11",
    amountDue: 9,
    sessionId: "qa-session"
  });
  assert.deepEqual(compact.projection.paymentRows.find((r) => r.bill_id === b).raw_data, {
    billId: b,
    createdAt: "2026-12-01T15:00:00Z"
  });
  const firstDetail = await detail(b);
  assert.deepEqual(firstDetail.projection, (await legacy(q)).projection);
  assert.ok(firstDetail.projection.relatedBillRows.some((r) => r.id === "b-178"));
  assert.deepEqual(await detail(b, firstDetail.digest), { digest: firstDetail.digest, projection: null });
  await admin.query("update bill_lines set quantity=quantity+1 where organization_id=$1 and bill_id=$2", [org, b]);
  const lineEdit = await detail(b, firstDetail.digest);
  assert.notEqual(lineEdit.digest, firstDetail.digest);
  assert.deepEqual(lineEdit.projection, (await legacy(q)).projection);
  assert.equal((await list(q, compact.digest)).projection, null);
  await admin.query("update payments set amount=amount+1 where organization_id=$1 and bill_id=$2", [org, b]);
  const paymentEdit = await detail(b, lineEdit.digest);
  assert.notEqual(paymentEdit.digest, lineEdit.digest);
  await admin.query(
    "insert into bill_discounts(organization_id,bill_id,id,amount) values($1,$2,'qa-detail-change',1)",
    [org, b]
  );
  const discountEdit = await detail(b, paymentEdit.digest);
  assert.notEqual(discountEdit.digest, paymentEdit.digest);
  await admin.query(
    "update bills set raw_data=jsonb_set(raw_data,'{amountDue}','13') where organization_id=$1 and id=$2",
    [org, b]
  );
  assert.notEqual((await list(q, compact.digest)).digest, compact.digest);
  await admin.query("delete from bills where organization_id=$1 and id=$2", [org, b]);
  const deleted = await detail(b, discountEdit.digest);
  assert.deepEqual(
    Object.values(deleted.projection).map((rows) => rows.length),
    [0, 0, 0, 0, 0, 0]
  );
  const missing = await detail("irrelevant");
  assert.equal(missing.digest, deleted.digest);
  const page = { limit: 50 };
  const fullSize = Buffer.byteLength(JSON.stringify(await legacy(page)));
  const listSize = Buffer.byteLength(JSON.stringify(await list(page)));
  assert.ok(listSize < fullSize / 2, "Expected smaller initial payload on seeded history");
  console.log(
    JSON.stringify({
      previousFunctionUnchanged: true,
      filteredPages: filters.length,
      receiptChildChanges: true,
      roleIsolation: true,
      fullSize,
      listSize
    })
  );
}

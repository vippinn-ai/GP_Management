// Run from the repository root. F07_PG_DEPS points to a temporary directory
// with embedded-postgres@17.12.0-beta.19 installed. No remote connection is used.
// npm install --prefix /tmp/f07-local-pg embedded-postgres@17.12.0-beta.19
// F07_PG_DEPS=/tmp/f07-local-pg node scripts/verify-f07-session-rejection-local.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(resolve(process.env.F07_PG_DEPS || ".", "package.json"));
const { default: EmbeddedPostgres } = await import(pathToFileURL(require.resolve("embedded-postgres")));
const port = 48000 + Math.floor(Math.random() * 12000);
const dir = await mkdtemp(join(tmpdir(), "f07-reject-pg-"));
const pg = new EmbeddedPostgres({
  databaseDir: dir, port, user: "postgres", password: randomUUID(), persistent: false,
  postgresFlags: ["-c", "listen_addresses=localhost", "-c", "unix_socket_directories=", "-c", "timezone=UTC"],
  autoRehydrateSymlinks: true, onLog() {}
});
const clients = [];
async function connect() {
  const client = pg.getPgClient();
  await client.connect();
  clients.push(client);
  return client;
}
async function mustFail(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(JSON.parse(error.detail).code, code, error.message);
    return true;
  });
}
const org = "org-primary";
const actor = randomUUID(), secondActor = randomUUID();
let admin, operator, observer;
async function command(id, mutationId = "reject-" + id) {
  const { rows: [session] } = await admin.query("select updated_at::text as revision from sessions where organization_id=$1 and id=$2", [org, id]);
  return {organization_id: org, mutation_id: mutationId, mutation_kind: "rejectSession", entity_type: "session",
    entity_id: id, payload: {reason: "Operator correction", audit_log_id: "audit-" + mutationId, expected_revision: session.revision}};
}
const run = (client, cmd) => client.query("select commit_session_rejection($1) as result", [cmd]).then(r => r.rows[0].result);
async function checkoutCommand(sessionId) {
  const { rows: [session] } = await admin.query(
    "select started_at::text as start, (started_at + interval '10 minutes')::text as end from sessions where id=$1", [sessionId]);
  const billId = "bill-" + sessionId;
  const bill = {
    id: billId, billNumber: "LOCAL-" + sessionId, sessionId, stationId: "qa-floor", status: "issued",
    paymentMode: "cash", receiptType: "digital", amountPaid: 10, amountDue: 0, subtotal: 10,
    total: 10, totalDiscountAmount: 0, billDiscountAmount: 0, roundOffEnabled: false, roundOffAmount: 0,
    lines: [{id: "line-session-" + sessionId, type: "session_charge", description: "QA Floor session (10 min)",
      linkedSessionId: sessionId, quantity: 1, unitPrice: 10, subtotal: 10, discountAmount: 0, total: 10}]
  };
  return {
    organization_id: org, mutation_id: "checkout-" + sessionId, mutation_kind: "commitCheckoutBill",
    entity_type: "session", entity_id: sessionId, payload: {
      mode: "session", primary_bill: bill, bill_updates: [bill], source_session_ids: [sessionId],
      session_updates: [{id: sessionId, status: "closed", closeDisposition: "billed", closedBillId: billId,
        startedAt: session.start, endedAt: session.end}],
      payments: [{id: "payment-" + sessionId, billId, mode: "cash", amount: 10}],
      audit_logs: [
        {id: "issued-" + sessionId, action: "bill_issued", entityType: "bill", entityId: billId, message: "Bill issued"},
        {id: "timing-" + sessionId, action: "session_checkout_details_updated", entityType: "session",
          entityId: sessionId, message: "End time set during checkout"}
      ]
    }
  };
}
async function waitForBlock(client) {
  for (let i = 0; i < 100; i++) {
    const check = await admin.query("select cardinality(pg_blocking_pids($1)) as count", [client.processID]);
    if (check.rows[0].count > 0) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("The second connection did not encounter the planned row lock");
}
try {
  await pg.initialise();
  await pg.start();
  admin = await connect();
  operator = await connect();
  observer = await connect();
  // Supply the authentication primitives normally installed by Supabase.
  await admin.query(`create role authenticated; create role anon; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid$$;
    create publication supabase_realtime;`);
  for (const file of ["schema.sql", "phase1-normalized-schema.sql", "phase4-start-session-rpc.sql",
    "phase10-financial-v2-rpcs.sql", "f07-game-hop.sql", "f07-session-rejection.sql"]) {
    await admin.query(await readFile(new URL("../supabase/" + file, import.meta.url), "utf8"));
  }
  await admin.query("alter table public.app_state rename to unavailable_legacy_document");
  const grants = await admin.query(`select has_function_privilege('anon','commit_session_rejection(jsonb)','execute') as anonymous,
    has_function_privilege('authenticated','commit_session_rejection(jsonb)','execute') as authenticated`);
  assert.deepEqual(grants.rows[0], {anonymous:false,authenticated:true});
  await admin.query("insert into organizations(id,name) values ($1,'Local proof')", [org]);
  for (const [id, name, role] of [[actor,"operator","manager"],[secondActor,"observer","receptionist"]]) {
    await admin.query("insert into auth.users(id) values ($1)", [id]);
    await admin.query("insert into profiles(id,username,auth_email,name,role) values ($1,$2,$3,$2,$4)", [id,name,name+"@example.invalid",role]);
  }
  for (const [client, id] of [[operator,actor],[observer,secondActor]]) {
    await client.query("set role authenticated");
    await client.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
  }
  await admin.query(`insert into sessions(organization_id,id,started_at,status,continued_from_session_ids,close_disposition)
    values ('org-primary','paused',now()-interval '20 min','paused','["prior"]',null),
    ('org-primary','prior',now()-interval '30 min','closed','[]','hopped'),
    ('org-primary','race',now(),'active',null,null),
    ('org-primary','other',now()-interval '10 minutes','active',null,null),
    ('org-primary','checkout-wins',now()-interval '10 minutes','active',null,null);
    update sessions set station_name_snapshot='QA Floor', station_id='qa-floor',
      pricing_snapshot='[{"startMinute":0,"endMinute":0,"hourlyRate":60}]' where id in ('other','checkout-wins');
    insert into session_pause_logs(organization_id,id,session_id,paused_at) values ('org-primary','p1','paused',now()-interval '5 min');
    insert into inventory_items(organization_id,id,name,stock_qty) values ('org-primary','water','Water',10);
    insert into session_items(organization_id,session_id,id,inventory_item_id,name,quantity) values ('org-primary','paused','item1','water','Water',2);
    insert into operational_events(organization_id,event_type,entity_type,entity_id,metadata)
    values ('org-primary','reject_session','session','prior','{"mutation_id":"legacy-id"}');`);

  const first = await command("paused"), other = await command("other");
  const inventoryQuery = `select stock_qty::int as physical, stock_qty::int - (select coalesce(sum(i.quantity),0)::int
    from session_items i join sessions s on s.id=i.session_id and s.organization_id=i.organization_id
    where i.inventory_item_id='water' and s.status <> 'closed') as available from inventory_items where id='water'`;
  assert.deepEqual((await admin.query(inventoryQuery)).rows[0], {physical:10,available:8});
  await mustFail(run(operator, {...other, mutation_id:"legacy-id"}), "mutation_identity_mismatch");
  await mustFail(run(operator, {...other, organization_id:"other-venue"}), "organization_access_denied");
  await mustFail(run(operator, {...other, payload:{...other.payload, expected_revision:"2000-01-01T00:00:00Z"}}), "session_changed");
  await mustFail(run(operator, {...other, payload:{...other.payload, reason:" "}}), "invalid_payload");
  const accepted = await run(operator, first);
  assert.deepEqual((await admin.query(inventoryQuery)).rows[0], {physical:10,available:10});
  assert.deepEqual(accepted.changed_rows.session_pause_logs, ["p1"]);
  assert.deepEqual(accepted.released_continued_from_session_ids, ["prior"]);
  assert.deepEqual(await run(operator, first), {...accepted, idempotent:true});
  await mustFail(run(observer, first), "mutation_identity_mismatch");
  await mustFail(run(operator, {...first, payload:{...first.payload, reason:"Changed reason"}}), "mutation_identity_mismatch");
  await mustFail(run(operator, {...other, payload:{...other.payload, audit_log_id:first.payload.audit_log_id}}), "audit_id_conflict");
  const evidence = await admin.query(`select s.status, s.close_reason, s.close_disposition, s.continued_from_session_ids,
    p.resumed_at=s.ended_at as pause_closed, (p.raw_data->>'resumedAt')::timestamptz=s.ended_at as raw_pause_closed,
    s.raw_data->>'closeReason' as raw_reason, a.user_id, a.message, i.quantity::int, prior.close_disposition as source,
    (select count(*)::int from stock_movements) as stock_movements
    from sessions s join session_pause_logs p on p.session_id=s.id join audit_logs a on a.entity_id=s.id
    join session_items i on i.session_id=s.id join sessions prior on prior.id='prior' where s.id='paused'`);
  assert.deepEqual(evidence.rows, [{status:"closed", close_reason:"Operator correction",close_disposition:"rejected",
    continued_from_session_ids:[], pause_closed:true, raw_pause_closed:true,raw_reason:"Operator correction",user_id:actor,
    message:"Rejected session. Reason: Operator correction Released 1 prior game continuation.",quantity:2,source:"hopped",stock_movements:0}]);
  for (const edit of ["status='active'", "close_disposition='billed', closed_bill_id='bogus'",
      "raw_data=raw_data || jsonb_build_object('status','active')"]) {
    await mustFail(admin.query("update sessions set "+edit+" where id='paused'"), "session_not_open");
  }

  const race = await command("race"), competing = await command("race", "competing-rejection");
  await operator.query("begin");
  await run(operator, race);
  const losing = mustFail(run(observer, competing), "session_not_open");
  await waitForBlock(observer);
  await operator.query("commit");
  await losing;

  // Exercise the real checkout source-row lock and billability decision.
  const checkout = await checkoutCommand("other");
  await operator.query("begin");
  await run(operator, other);
  const checkoutLost = mustFail(observer.query("select commit_checkout_bill_v2($1)", [checkout]), "session_not_billable");
  await waitForBlock(observer);
  await operator.query("commit");
  await checkoutLost;
  const winningCheckout = await checkoutCommand("checkout-wins");
  const losingRejection = await command("checkout-wins");
  await operator.query("begin");
  await operator.query("select commit_checkout_bill_v2($1)", [winningCheckout]);
  const rejectionLost = mustFail(run(observer, losingRejection), "session_not_open");
  await waitForBlock(observer);
  await operator.query("commit");
  await rejectionLost;

  const winner = await admin.query(`select s.close_disposition, b.status, b.amount_paid::int as paid,
    p.amount::int as payment, l.total::int as line_total,
    (select count(*)::int from operational_mutations where entity_id=s.id) as rejection_mutations,
    (select count(*)::int from audit_logs where entity_id=s.id and action='session_rejected') as rejection_audits,
    (select count(*)::int from operational_events where entity_id=s.id and event_type='reject_session_v2') as rejection_events
    from sessions s join bills b on s.closed_bill_id=b.id join payments p on p.bill_id=b.id
    join bill_lines l on l.bill_id=b.id where s.id='checkout-wins'`);
  assert.deepEqual(winner.rows, [{close_disposition:"billed",status:"issued",paid:10,payment:10,line_total:10,
    rejection_mutations:0,rejection_audits:0,rejection_events:0}]);

  const counts = await admin.query(`select (select count(*)::int from operational_mutations) as mutations,
    (select count(*)::int from audit_logs where action='session_rejected') as audits,(select count(*)::int from operational_events where event_type='reject_session_v2') as events,
    (select count(*)::int from bills) as bills,(select count(*)::int from financial_mutations) as financial`);
  assert.deepEqual(counts.rows[0], {mutations:3,audits:3,events:3,bills:1,financial:1});
  console.log(JSON.stringify({postgres:(await admin.query("show server_version")).rows[0].server_version,
    snapshotTableUnavailable:true,pausedContinuationAndStock:true,replay:true,conflictRollback:true,legacyGuard:true,
    concurrentRejections:true,concurrentCheckoutLost:true,concurrentRejectionLost:true,...counts.rows[0]}, null, 2));
} finally {
  for (const client of clients) await client.end();
  await pg.stop();
}

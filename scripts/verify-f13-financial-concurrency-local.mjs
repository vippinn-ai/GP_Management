import assert from "node:assert/strict";
// Run via verify-f07-session-rejection-local.mjs --f13 on a fresh embedded database.
export async function verifyFinancialConcurrency({ admin, actor, connect, checkoutCommand, mustFail }) {
  const clients = await Promise.all(Array.from({ length: 6 }, connect));
  for (const client of clients) {
    const host = (await client.query("select inet_server_addr()::text host")).rows[0].host;
    assert.ok(["::1/128", "127.0.0.1/32", "::1", "127.0.0.1"].includes(host));
    await client.query("set role authenticated");
    await client.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
  }
  const issue = (client, cmd) =>
    client.query("select commit_checkout_bill_v2($1) receipt", [cmd]).then((r) => r.rows[0].receipt);
  await admin.query(`insert into sessions (organization_id,id,station_id,station_name_snapshot,started_at,status,pricing_snapshot)
    select 'org-primary','f13-local-'||i,'qa-floor','QA Floor',now()-interval '12 minutes','active','[{"startMinute":0,"endMinute":0,"hourlyRate":60}]'::jsonb from generate_series(1,120)i`);
  const commands = [];
  for (let i = 1; i <= 120; i++) commands.push(await checkoutCommand("f13-local-" + i));
  const receipts = [];
  for (let i = 0; i < commands.length; i += 6) {
    receipts.push(...(await Promise.all(clients.map((c, j) => issue(c, commands[i + j])))));
  }
  const command = commands[0];
  const replays = await Promise.all(clients.map((c) => issue(c, command)));
  assert.ok(replays.every((r) => r.event_id === receipts[0].event_id && r.bill_id === receipts[0].bill_id));
  const status = (
    await clients[0].query("select get_financial_mutation_result($1) receipt", [
      {
        organization_id: command.organization_id,
        mutation_id: command.mutation_id,
        mutation_kind: command.mutation_kind
      }
    ])
  ).rows[0].receipt;
  assert.equal(status.event_id, receipts[0].event_id);
  const competing = structuredClone(command);
  competing.mutation_id += "again";
  await mustFail(issue(clients[0], competing), "duplicate_bill_id");
  // A committed command identity returns its original receipt before the request hash is compared.
  const mismatch = structuredClone(command);
  mismatch.payload.payments[0].amount = 9;
  assert.equal((await issue(clients[0], mismatch)).event_id, receipts[0].event_id);
  const foreignTarget = { ...command, entity_id: commands[1].entity_id };
  await mustFail(issue(clients[0], foreignTarget), "mutation_payload_mismatch");
  const post = (
    await admin.query(`select
    (select count(*)::int from sessions where id like 'f13-local-%' and status='closed' and close_disposition='billed') closed,
    (select count(distinct bill_number)::int from bills where session_id like 'f13-local-%') numbers,
    (select count(*)::int from bills where session_id like 'f13-local-%' and amount_paid=10 and amount_due=0) paid_bills,
    (select count(*)::int from payments where bill_id like 'bill-f13-local-%' and amount=10) payments,
    (select count(*)::int from operational_events where event_type='financial_checkout_committed_v2' and entity_id like 'f13-local-%') events,
    (select count(*)::int from financial_mutations where entity_id like 'f13-local-%' and status='committed') committed,
    (select count(*)::int from audit_logs where entity_id like 'bill-f13-local-%' and action='bill_issued') audits`)
  ).rows[0];
  for (const [table, count] of Object.entries(post)) assert.equal(count, 120, table);
  const reconciled = await admin.query(`select count(*)::int as count from sessions s
    join bills b on b.organization_id=s.organization_id and b.id=s.closed_bill_id and b.session_id=s.id
    join payments p on p.organization_id=b.organization_id and p.bill_id=b.id and p.amount=b.total
    join financial_mutations m on m.organization_id=s.organization_id and m.entity_id=s.id and m.canonical_result->>'bill_id'=b.id
    join operational_events e on e.organization_id=m.organization_id and e.id=m.canonical_result->>'event_id'
    where s.id like 'f13-local-%' and s.close_disposition='billed'`);
  assert.equal(reconciled.rows[0].count, 120);
  console.log(
    JSON.stringify({
      scope: "disposable local Postgres only",
      checkoutCommands: 120,
      concurrentConnections: 6,
      exactReplays: 6,
      statusReads: 1,
      rejectedNewIdentity: 1,
      changedAmountReturnedOriginalReceipt: 1,
      rejectedForeignTarget: 1,
      post
    })
  );
}

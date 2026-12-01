import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

// F07_PG_DEPS is the same embedded-postgres dependency directory used by other local proofs.
const require = createRequire(resolve(process.env.F07_PG_DEPS || ".", "package.json"));
const { default: EmbeddedPostgres } = await import(pathToFileURL(require.resolve("embedded-postgres")));
const pg = new EmbeddedPostgres({
  databaseDir: await mkdtemp(join(tmpdir(), "f13-rls-proof-")),
  port: 49000 + Math.floor(Math.random() * 5000),
  user: "postgres",
  password: randomUUID(),
  persistent: false,
  postgresFlags: ["-c", "listen_addresses=localhost", "-c", "unix_socket_directories=", "-c", "jit=off"],
  onLog() {}
});
const sqlDir = new URL("../supabase/", import.meta.url);
const readSql = "select read_peer_view($1,'register',$2,$3) result";
const query = { limit: 50, pattern: "%QA%needle%" };
const rootOrg = "org-primary";
const actors = Object.fromEntries(
  ["admin", "cashier", "other", "inactiveMember", "inactiveProfile", "noVenue"].map((n) => [n, randomUUID()])
);
const orgs = [rootOrg, "org-other", "org-inactive"];
let admin, client;
const tables = ["bills", "payments"];
const hash = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const forward = await readFile(new URL("migrations/20261201162404_f13_register_membership_reads.sql", sqlDir), "utf8");
const rollback = await readFile(new URL("f13-rollback-register-membership-reads.sql", sqlDir), "utf8");
async function connect() {
  const c = pg.getPgClient();
  await c.connect();
  const {
    rows: [r]
  } = await c.query("select inet_server_addr()::text as host");
  assert.ok(["127.0.0.1/32", "::1/128"].includes(r.host));
  return c;
}
async function role(name, role = "authenticated") {
  await client.query("reset role");
  await client.query("set role " + role);
  await client.query("select set_config('request.jwt.claim.sub',$1,false)", [actors[name] ?? ""]);
}
async function select(sql, args) {
  return (await client.query(sql, args)).rows;
}
function expected(name, org) {
  return (
    {
      admin: [rootOrg, "org-inactive"],
      cashier: [rootOrg],
      other: ["org-other"],
      inactiveMember: [],
      inactiveProfile: ["org-other"],
      noVenue: []
    }[name] ?? []
  ).includes(org);
}
async function grants() {
  return (
    await admin.query(
      "select c.relname,c.relacl::text,c.relrowsecurity,c.relforcerowsecurity from pg_class c where c.relnamespace='public'::regnamespace and c.relname in ('organizations','organization_members','bills','payments') order by 1"
    )
  ).rows;
}
async function returned(sql, args) {
  await client.query("savepoint one_case");
  try {
    return { rows: (await client.query(sql, args)).rows };
  } catch (error) {
    return { sqlstate: error.code };
  } finally {
    await client.query("rollback to one_case");
    await client.query("release one_case");
  }
}
const denied = { sqlstate: "42501" };
const row = (org, id, value) => ({ rows: [{ organization_id: org, id, raw_data: value }] });
const empty = { rows: [] };
async function cases(name, org, t, admit, entries) {
  const cols = "organization_id,id,raw_data";
  const tag = { trial: "returning" };
  const col = t === "bills" ? "bill_number,status" : "mode";
  const val = t === "bills" ? "'UPSERT_'||$2::text,'issued'" : "'cash'";
  const ins = "insert into " + t + " (organization_id,id,raw_data," + col + ") values($1,$2,$3," + val + ")";
  const conflict = " on conflict (organization_id,id) do update set raw_data=excluded.raw_data";
  const tail = " returning " + cols;
  async function check(op, sql, args, want) {
    const got = await returned(sql, args);
    assert.deepEqual(got, want, [name, org, t, op].join("/"));
    entries.push({ name, org, t, op, got });
  }
  for (const [op, id, suffix] of [
    ["insert", "new", ""],
    ["upsertInsert", "new", conflict],
    ["upsertUpdate", "mutator", conflict]
  ]) {
    await check(op, ins + suffix + tail, [org, id, tag], admit ? row(org, id, tag) : denied);
  }
  await check(
    "update",
    "update " + t + " set raw_data=$2 where organization_id=$1 and id='mutator'" + tail,
    [org, tag],
    admit ? row(org, "mutator", tag) : empty
  );
  await check(
    "delete",
    "delete from " + t + " where organization_id=$1 and id='mutator'" + tail,
    [org],
    admit ? row(org, "mutator", {}) : empty
  );
  for (const dest of orgs.filter((x) => x !== org)) {
    const allowedTarget = expected(name, dest);
    const move = ",organization_id=$4,id='relocated'" + (t === "bills" ? ",bill_number='MOVED-FIXTURE'" : "");
    await check(
      "upsertMoveTo/" + dest,
      ins + conflict + move + tail,
      [org, "mutator", tag, dest],
      admit && allowedTarget ? row(dest, "relocated", tag) : denied
    );
  }
}
async function matrix() {
  const result = [];
  for (const n of [...Object.keys(actors), "missing", "anon"]) {
    await role(n, n === "anon" ? "anon" : "authenticated");
    await client.query("begin");
    try {
      for (const o of orgs) for (const t of tables) await cases(n, o, t, expected(n, o), result);
    } finally {
      await client.query("rollback");
    }
  }
  await role("cashier");
  await client.query("begin isolation level read committed");
  try {
    for (const t of tables) await cases("cashier", rootOrg, t, true, result);
    await admin.query("update organization_members set active=false where user_id=$1 and organization_id=$2", [
      actors.cashier,
      rootOrg
    ]);
    for (const t of tables) await cases("revoked-in-session", rootOrg, t, false, result);
  } finally {
    await client.query("rollback");
    await admin.query("update organization_members set active=true where user_id=$1 and organization_id=$2", [
      actors.cashier,
      rootOrg
    ]);
  }
  return result;
}
try {
  await pg.initialise();
  await pg.start();
  admin = await connect();
  client = await connect();
  await admin.query(
    "create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create publication supabase_realtime;"
  );
  for (const f of ["schema.sql", "phase1-normalized-schema.sql", "f13-peer-views.sql"])
    await admin.query(await readFile(new URL(f, sqlDir), "utf8"));
  await admin.query(
    "grant usage on schema public,auth to authenticated,anon,service_role;grant all privileges on table organizations,organization_members,bills,payments to anon,authenticated,service_role;grant select on bill_lines,bill_discounts,bill_line_discounts to authenticated;"
  );
  for (const org of orgs)
    await admin.query("insert into organizations(id,name,active) values($1,$1,$2)", [org, org !== "org-inactive"]);
  for (const [n, id] of Object.entries(actors)) {
    const role = n === "admin" ? "admin" : "receptionist";
    await admin.query("insert into auth.users values($1)", [id]);
    await admin.query("insert into profiles(id,username,auth_email,name,role,active) values($1,$2,$3,$2,$4,$5)", [
      id,
      n,
      n + "@local.invalid",
      role,
      n !== "inactiveProfile"
    ]);
  }
  await admin.query("delete from organization_members");
  for (const [n, org, active] of [
    ["admin", rootOrg, true],
    ["admin", "org-inactive", true],
    ["cashier", rootOrg, true],
    ["other", "org-other", true],
    ["inactiveMember", rootOrg, false],
    ["inactiveProfile", rootOrg, false],
    ["inactiveProfile", "org-other", true]
  ])
    await admin.query("insert into organization_members(organization_id,user_id,role,active) values($1,$2,$3,$4)", [
      org,
      actors[n],
      n === "admin" ? "admin" : "receptionist",
      active
    ]);
  await admin.query(
    "insert into bills(organization_id,id,bill_number,customer_name,status,issued_at,total) select 'org-primary','b-'||i,'B-'||i,case i when 176 then 'QA needle' when 177 then 'QA linked' else 'QA regular '||i end,'issued','2026-12-01'::date+i*interval '1 sec',10 from generate_series(1,2580)i; insert into payments(organization_id,id,bill_id,mode,amount,related_checkout_bill_id) select 'org-primary','p-'||i,'b-'||i,'cash',10,case when i=178 then 'b-177' end from generate_series(1,2480)i; insert into bill_lines(organization_id,bill_id,id,type,description,quantity,total) select 'org-primary','b-'||(i%2580+1),'l-'||i,'session_charge','QA line',1,10 from generate_series(1,6603)i;"
  );
  for (const org of orgs) {
    await admin.query(
      "insert into bills(organization_id,id,bill_number,status,issued_at) values($1,'mutator','MUTATOR','issued',now())",
      [org]
    );
    await admin.query("insert into payments(organization_id,id,mode) values($1,'mutator','cash')", [org]);
  }

  const snapshot = async () =>
    (
      await admin.query(
        "select (select md5(jsonb_agg(to_jsonb(b) order by organization_id,id)::text) from bills b) bills,(select md5(jsonb_agg(to_jsonb(p) order by organization_id,id)::text) from payments p) payments"
      )
    ).rows[0];
  const policyState = async () =>
    (
      await admin.query(
        "select tablename,policyname,permissive,roles,cmd,qual,with_check from pg_policies where schemaname='public' and tablename in ('bills','payments','organization_members') order by 1,2"
      )
    ).rows;
  async function projectionDigests() {
    await role("cashier");
    const digests = {};
    for (const [name, q] of Object.entries({
      filtered: query,
      unfiltered: { limit: 50 },
      linked: { limit: 50, pattern: "%QA%linked%" },
      empty: { limit: 50, pattern: "%unmatched%" }
    })) {
      const read = async (d) => (await select(readSql, [rootOrg, q, d]))[0].result;
      const first = await read(null);
      assert.deepEqual(await read(first.digest), { digest: first.digest, projection: null });
      if (name === "filtered") assert.equal(first.projection.billRows.length, 1);
      if (name === "linked") {
        assert.ok(first.projection.relatedBillRows.length >= 1);
        assert.ok(first.projection.paymentRows.length >= 2);
      }
      digests[name] = first.digest;
    }
    return digests;
  }
  async function requireDriftFailure(migration) {
    await assert.rejects(admin.query(migration), /Unexpected policies|prerequisites differ/);
    await admin.query("rollback");
  }
  const preData = await snapshot(),
    preAcl = await grants(),
    original = await policyState();
  const baseline = await matrix(),
    expectedDigests = await projectionDigests();
  // A change on the second table rolls back any earlier change on the first.
  await admin.query("create policy unexpected on payments for select to authenticated using (false)");
  await requireDriftFailure(forward);
  assert.deepEqual(
    (await policyState()).filter((p) => p.policyname !== "unexpected"),
    original
  );
  await admin.query("drop policy unexpected on payments");
  await admin.query("revoke select on organization_members from authenticated");
  await requireDriftFailure(forward);
  await admin.query("grant select on organization_members to authenticated");
  await admin.query(forward);
  const installed = await policyState();
  assert.equal(installed.filter((p) => p.tablename !== "organization_members").length, 8);
  await admin.query(forward);
  assert.deepEqual(await policyState(), installed);
  const candidate = await matrix();
  assert.deepEqual(candidate, baseline);
  assert.deepEqual(await projectionDigests(), expectedDigests);
  assert.deepEqual(await grants(), preAcl);
  assert.deepEqual(await snapshot(), preData);
  await admin.query("alter policy org_select_visible on payments using (false)");
  await requireDriftFailure(rollback);
  assert.deepEqual(
    (await policyState()).filter((p) => p.tablename === "bills"),
    installed.filter((p) => p.tablename === "bills")
  );
  await admin.query(
    "alter policy org_select_visible on payments using (organization_id in (select m.organization_id from organization_members m where m.user_id=(select auth.uid()) and m.active))"
  );
  await admin.query(rollback);
  await admin.query(rollback);
  assert.deepEqual(await policyState(), original);
  assert.deepEqual(await matrix(), baseline);
  assert.deepEqual(await projectionDigests(), expectedDigests);
  assert.deepEqual(await grants(), preAcl);
  assert.deepEqual(await snapshot(), preData);
  console.log(
    JSON.stringify({
      postgres: (await admin.query("show server_version")).rows[0].server_version,
      perPolicyDmlCases: baseline.length,
      comparisonDigest: hash(baseline),
      queryShapes: Object.keys(expectedDigests),
      grantsAndContentsPreserved: true,
      rollbackAndDriftGuards: true
    })
  );
  if (process.argv.includes("--compact")) {
    await admin.query(forward);
    const { verifyCompactRegister } = await import("./verify-f13-compact-register-local.mjs");
    await verifyCompactRegister({ admin, client, role, sqlDir });
  }
} finally {
  await client?.end();
  await admin?.end();
  await pg.stop();
}

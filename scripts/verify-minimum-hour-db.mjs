// MINIMUM_HOUR_DEPS points to a disposable installation of @electric-sql/pglite@0.6.1.
// No external connection string. Every run uses a fresh in-memory database.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const require = createRequire(resolve(process.env.MINIMUM_HOUR_DEPS ?? ".", "package.json"));
const { PGlite } = require("@electric-sql/pglite");
const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto");
const db = new PGlite({ extensions: { pgcrypto } });
const org = "org-primary",
  owner = uuid(),
  other = uuid();
const sql = async (q, p) => (await db.query(q, p)).rows;
const actor = (client, id) => client.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
const rpc = async (name, cmd, client = db) =>
  (await client.query("select public." + name + "($1) result", [cmd])).rows[0].result;
try {
  await db.exec(`create role authenticated; create role anon; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create publication supabase_realtime;`);
  for (const file of [
    "schema",
    "phase1-normalized-schema",
    "phase4-start-session-rpc",
    "phase4-customer-tab-rpcs",
    "phase4-session-item-rpcs",
    "phase10-financial-v2-rpcs",
    "f07-game-hop",
    "f07-session-rejection",
    "f07-customer-tab-rejection",
    "f131-order-ownership"
  ])
    await db.exec(await readFile(new URL("../supabase/" + file + ".sql", import.meta.url), "utf8"));
  await sql("insert into organizations(id,name) values ($1,'Local')", [org]);
  for (const id of [owner, other]) {
    await sql("insert into auth.users values ($1)", [id]);
    await sql(
      "insert into profiles(id,username,auth_email,name,role,active) values ($1,$2,$2,$2,'receptionist',true)",
      [id, id]
    );
  }
  await actor(db, owner);
  // Reproduce the F04 calculator prerequisite without installing unrelated combo RPCs.
  await db.exec(`alter table session_combo_applications add column food_package boolean not null default false;
    do $$ begin execute replace(pg_get_functiondef('public.calculate_financial_session_charge_v2(text,text,timestamptz,timestamptz)'::regprocedure),
      'coalesce(sum(included_minutes), 0), count(*)','coalesce(sum(included_minutes), 0), count(*) filter (where not food_package)'); end $$;`);
  const migration = await readFile(
    new URL("../supabase/migrations/20261227150000_minimum_gaming_hour.sql", import.meta.url),
    "utf8"
  );
  await db.exec(migration);
  await db.exec(migration);
  await sql(
    "insert into sessions(organization_id,id,mode,started_at,pricing_snapshot) values ($1,'legacy','timed',now(),$2::jsonb)",
    [org, JSON.stringify([{ hourlyRate: 600 }])]
  );
  const [old] = await sql(
    "select calculate_financial_session_charge_v2($1,'legacy',now(),now()+interval '10 minutes') result",
    [org]
  );
  assert.equal(old.result.charge, 100);
  for (const rate of [300, 600]) {
    const id = "game-" + rate;
    await sql("insert into stations(organization_id,id,name,mode,active) values ($1,$2,$2,'timed',true)", [org, id]);
    const startedAt = "2026-12-01T18:25:00Z";
    const start = (rule) =>
      rpc("start_session", {
        organization_id: org,
        mutation_id: uuid(),
        mutation_kind: "startSession",
        user_id: owner,
        entity_type: "session",
        entity_id: id,
        payload: {
          session: {
            id,
            stationId: id,
            startedAt,
            mode: "timed",
            pricingSnapshot: [{ stationId: id, startMinute: 0, endMinute: 0, hourlyRate: rate, ...rule }],
            items: [],
            pauseLogIds: []
          }
        }
      });
    await assert.rejects(start({}), /Refresh the till|invalid_payload/);
    await start({ minimumMinutes: 60 });
    const charge = async (minutes) =>
      (
        await sql(
          `select calculate_financial_session_charge_v2($1,$2,$3::timestamptz,
      $3::timestamptz + $4::numeric * interval '1 minute') result`,
          [org, id, startedAt, minutes]
        )
      )[0].result;
    for (const min of [0, 10, 59.99, 60, 60.5, 61, 90]) {
      const result = await charge(min);
      assert.equal(result.billed_minutes, Math.max(min, 60));
      assert.ok(Math.abs(result.charge - (Math.max(min, 60) * rate) / 60) < 1e-7);
    }
    await sql(
      "insert into session_pause_logs(organization_id,id,session_id,paused_at,resumed_at) values ($1,$2,$2,$3::timestamptz+interval '30 min',$3::timestamptz+interval '50 min')",
      [org, id, startedAt]
    );
    assert.equal((await charge(75)).charge, rate);
    assert.equal((await charge(95)).charge, rate * 1.25);
    await sql(
      "insert into session_combo_applications(organization_id,session_id,id,combo_name,food_package) values ($1,$2,'food','Food',true)",
      [org, id]
    );
    assert.equal((await charge(10)).charge, rate);
    await sql(
      "insert into session_combo_applications(organization_id,session_id,id,combo_name,included_minutes) values ($1,$2,'game','Game',30)",
      [org, id]
    );
    assert.equal((await charge(10)).charge, 0);
    assert.equal((await charge(60)).charge, rate / 6);
  }
  console.log("Minimum hour start and calculator checks passed");
} finally {
  await db.close();
}

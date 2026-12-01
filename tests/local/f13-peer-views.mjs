import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const { PGlite } = await import(process.env.F13_PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
try {
  await db.exec(`create role anon; create role authenticated; create schema auth; create type public.app_role as enum ('admin','manager','receptionist');
    create function auth.uid() returns uuid language sql stable as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
    create table public.profiles(id uuid primary key, role public.app_role, active boolean);`);
  await db.exec((await readFile("supabase/phase1-normalized-schema.sql","utf8")).replace("create extension if not exists pgcrypto;",""));
  await db.exec(await readFile("supabase/f13-peer-views.sql","utf8"));
  await db.exec(`insert into organizations(id,name) values('org-primary','One'),('org-two','Two');
    insert into profiles values(auth.uid(),'receptionist',true);
    insert into sessions(organization_id,id) values('org-primary','x'),('org-two','secret');
    insert into bills(organization_id,id,bill_number,status,issued_at) values
      ('org-primary','b','BP1','pending','2026-12-01'),('org-primary','a','BP2','pending','2026-12-01'),('org-two','x','other','pending','2026-12-01');
    grant usage on schema auth to authenticated;
    grant select on all tables in schema public to authenticated;
    set role authenticated;`);
  const check = async (view, query, digest=null, org="org-primary") =>
    (await db.query("select public.read_peer_view($1,$2,$3,$4) as result",[org,view,JSON.stringify(query),digest])).rows[0].result;
  const floor = {sessions:["x"], tabs:[]};
  const initial = await check("floor",floor);
  assert.deepEqual(initial.projection.sessions.map(s=>s.id),["x"]);
  assert.equal((await check("floor",floor,initial.digest)).projection,null);
  await assert.rejects(check("floor",floor,null,"org-two"), /Venue access required/);
  const register = {limit:1,status:"pending",pattern:"%BP%"};
  const bills = await check("register",register);
  assert.deepEqual(bills.projection.billRows.map(b=>b.id),["b","a"]);
  await db.exec(`reset role; update sessions set status='closed' where id='x' and organization_id='org-primary';
    insert into payments(organization_id,id,bill_id,mode,amount) values('org-primary','p','b','cash',1); set role authenticated;`);
  assert.equal((await check("floor",floor,initial.digest)).projection.sessions[0].status,"closed");
  const paymentChange = await check("register",register,bills.digest);
  assert.equal(paymentChange.projection.paymentRows[0].id,"p");
  await db.exec("reset role; update bills set status='paid' where id='b' and organization_id='org-primary'; set role authenticated;");
  assert.deepEqual((await check("register",register,paymentChange.digest)).projection.billRows.map(b=>b.id),["a"]);
  await db.exec("reset role; set role anon;");
  await assert.rejects(check("floor",floor), /permission denied/);
  console.log("PASS floor/closure, unchanged digest, register membership/order, child-only payment, tenant isolation, anon denial");
} finally { await db.close(); }

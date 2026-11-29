import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { assertStagingSupabaseEnvironment,parseEnvFile,STAGING_MUTATION_CONFIRMATION } from "./playwright-staging-env.mjs";

export async function inventoryRaceSessions(directory,org) {
  const config=parseEnvFile(join(directory,".env.staging"));
  assertStagingSupabaseEnvironment(config,true);
  const roles=parseEnvFile(join(directory,".env.e2e.roles.local"));
  assert.equal(roles.E2E_CONFIRM_STAGING_MUTATIONS,STAGING_MUTATION_CONFIRMATION);
  assert.equal(roles.E2E_ROLE_ACCOUNT_STATE,"active");
  const client=()=>createClient(config.VITE_SUPABASE_URL,config.VITE_SUPABASE_ANON_KEY,
    {auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  async function signIn(role) {
    const db=client();
    const email=await db.functions.invoke("resolve-login-email",{body:{username:roles["E2E_"+role+"_USER"]}});
    assert.ok(!email.error && email.data?.email,"Unable to resolve staging test account");
    const login=await db.auth.signInWithPassword({email:email.data.email,password:roles["E2E_"+role+"_PASSWORD"]});
    assert.ok(!login.error && login.data?.user,"Unable to sign in staging test account");
    const member=await db.rpc("current_user_org_role",{target_organization_id:org});
    assert.equal(member.data,role.toLowerCase());
    return [db,login.data.user.id];
  }
  const [[admin,adminId],[cashier,cashierId]]=await Promise.all([signIn("ADMIN"),signIn("RECEPTIONIST")]);
  assert.notEqual(adminId,cashierId);
  return {admin,adminId,cashier,cashierId};
}
export async function awaitInventoryRaceGate({admin,adminId,cashierId},directory,run,order,org) {
  const checkpoint=join(directory,run+"-"+order);
  writeFileSync(checkpoint+".ready",JSON.stringify({org,order,adminId,cashierId}),{flag:"wx"});
  for(let attempt=0;;attempt++){
    assert.ok(attempt<600,"Coordinator did not arm this fixture in time");
    const gate=await admin.from("organizations").select("business_profile").eq("id",org).single();
    if(gate.error)throw Error("Unable to read fixture gate: "+gate.error.code);
    if(gate.data.business_profile?.[order]===true)break;
    await delay(750);
  }
  return checkpoint;
}

// Arguments originate from the staging-only generators, which validate run and account IDs.
export function inventoryRaceGateSql({org,name,phase,firstName,secondName,firstRpc,secondRpc}) {
  return `begin;
update public.organizations set business_profile=business_profile||jsonb_build_object('${phase}',true)
where id='${org}' and name='${name}';
commit;
begin;
set local lock_timeout='2s';
set local statement_timeout='28s';
do $gate$
declare
  root_pid integer := pg_backend_pid();
  observed jsonb;
  deadline timestamptz:=clock_timestamp()+interval '24 seconds';
begin
  perform 1 from public.inventory_items where organization_id='${org}' and id='race-item-${phase}' and stock_qty=10
    and catalog_row_version=0 and name='Tab water' for update;
  if not found then raise exception 'Missing or previously used stock race fixture'; end if;
  loop
    perform pg_stat_clear_snapshot();
    with recursive queue(pid) as (
      select pid from pg_stat_activity where root_pid=any(pg_blocking_pids(pid))
      union select a.pid from pg_stat_activity a join queue q on q.pid=any(pg_blocking_pids(a.pid))
    )
    select jsonb_agg(jsonb_build_object('pid',a.pid,'rpc',case when position('${firstRpc}' in a.query)>0 then '${firstName}'
      when position('${secondRpc}' in a.query)>0 then '${secondName}' else 'unknown' end,
      'wait_event',a.wait_event,'query_start',a.query_start,'blockers',pg_blocking_pids(a.pid)) order by a.query_start)
    into observed from queue join pg_stat_activity a using(pid) where a.wait_event_type='Lock';
    if jsonb_array_length(observed)>=2 then exit; end if;
    if clock_timestamp()>deadline then raise exception 'Two RPC waiters were not observed (%).',observed; end if;
    perform pg_sleep(0.025);
  end loop;
  if observed->0->>'rpc'<> '${firstName}' or observed->1->>'rpc'<>'${secondName}' then raise exception 'Wrong RPC arrival order %',observed; end if;
  perform set_config('f07.queue_observation',jsonb_build_object('coordinator',root_pid,'waiters',observed)::text,true);
end;
$gate$;
select current_setting('f07.queue_observation')::jsonb as queue_observation;
commit;
`;
}

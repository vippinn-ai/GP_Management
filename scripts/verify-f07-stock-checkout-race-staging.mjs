// Uses dedicated synthetic fixtures under one staging-only organization. The
// coordinator holds that fixture's item row until pg_blocking_pids sees both RPCs.
// Run after the fixture SQL creates both items/tabs and authorizes these two test roles.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { checkout } from "./verify-f07-customer-tab-rejection-local.mjs";
import { assertStagingSupabaseEnvironment,parseEnvFile,sanitizeRunId,STAGING_MUTATION_CONFIRMATION } from "./playwright-staging-env.mjs";

const [directory,runInput,order] = process.argv.slice(2);
assert.ok(directory && runInput && ["sale-first","stock-first"].includes(order));
const run=sanitizeRunId(runInput);
const config=parseEnvFile(join(directory,".env.staging"));
assertStagingSupabaseEnvironment(config,true);
const roles=parseEnvFile(join(directory,".env.e2e.roles.local"));
assert.equal(roles.E2E_CONFIRM_STAGING_MUTATIONS,STAGING_MUTATION_CONFIRMATION);
assert.equal(roles.E2E_ROLE_ACCOUNT_STATE,"active");
const org="f07-stock-race-"+run;
const tab="race-tab-"+order, item="race-item-"+order;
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
const financial={...checkout(tab,item),organization_id:org,mutation_id:run+"-"+order+"-checkout"};
const stock={organization_id:org,mutation_id:run+"-"+order+"-stock",entity_type:"inventory_item",entity_id:item,mutation_kind:"recordInventoryStockMovement",
  payload:{movement_type:order==="sale-first"?"restock":"adjustment",quantity:order==="sale-first"?4:2,reason:"F07 staging checkout overlap",
    stock_movement_id:"manual-"+order,audit_log_id:"audit-"+order,expected_catalog_revision:0}};
const checkpoint=join(directory,run+"-"+order);
writeFileSync(checkpoint+".ready",JSON.stringify({org,order,adminId,cashierId}),{flag:"wx"});
for(let attempt=0;;attempt++){
  assert.ok(attempt<600,"Coordinator did not arm this fixture in time");
  const gate=await admin.from("organizations").select("business_profile").eq("id",org).single();
  if(gate.error)throw Error("Unable to read fixture gate: "+gate.error.code);
  if(gate.data.business_profile?.[order]===true)break;
  await delay(750);
}
async function execute(db,name,cmd){
  const {data,error}=await db.rpc(name,{payload:cmd});
  if(error)throw Error(name+" failed: "+error.code+" "+error.message);
  return data;
}
const commands=[()=>execute(cashier,"commit_checkout_bill_v2",financial),()=>execute(admin,"commit_inventory_stock_movement",stock)];
if(order==="stock-first")commands.reverse();
const first=commands[0]();
await delay(1500);
const second=commands[1]();
const results=await Promise.all([first,second]);
const sale=order==="sale-first"?results[0]:results[1], moved=order==="sale-first"?results[1]:results[0];
assert.equal(sale.mutation_id,financial.mutation_id);
assert.equal(moved.mutation_id,stock.mutation_id);
assert.deepEqual([moved.stock_before,moved.stock_after],order==="sale-first"?[9,13]:[10,8]);
const replay=await execute(admin,"commit_inventory_stock_movement",stock);
assert.deepEqual(replay,{...moved,idempotent:true});
const output={org,order,adminId,cashierId,stockBefore:moved.stock_before,stockAfter:moved.stock_after,
  stockEvent:moved.event_id,checkoutEvent:sale.event_id,stockServerMs:moved.server_duration_ms,checkoutServerMs:sale.server_duration_ms,replay:true};
writeFileSync(checkpoint+".result.json",JSON.stringify(output,null,2),{flag:"wx"});
console.log(JSON.stringify(output));

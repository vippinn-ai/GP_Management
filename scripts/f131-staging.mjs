import {randomUUID} from "node:crypto";
// Explicit staging-only test. Do not log credentials, tokens or customer records.
import {createClient} from "@supabase/supabase-js";
import {assertLiveCredentials,parseEnvFile,assertStagingSupabaseEnvironment,STAGING_PROJECT_REF} from "./playwright-staging-env.mjs";
import {join} from "node:path";
import assert from "node:assert/strict";
const dir=process.argv[2],config=parseEnvFile(join(dir,".env.staging")),env=parseEnvFile(join(dir,".env.e2e.local"));
assertStagingSupabaseEnvironment(config,true);
assertLiveCredentials(env);
const url='https://'+STAGING_PROJECT_REF+'.supabase.co';
assert.ok(config.VITE_SUPABASE_URL.replace(/\/$/,'')===url);
async function login(key){
  const client=createClient(url,config.VITE_SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const lookup=await client.functions.invoke("resolve-login-email",{body:{username:env["E2E_USER_"+key]}});
  if(!lookup.data?.email) throw Error("Staging test account lookup failed for "+key+" "+lookup.error?.name+" "+lookup.error?.context?.status+" "+lookup.error?.context?.cause?.code);
  const auth=await client.auth.signInWithPassword({email:lookup.data.email,password:env["E2E_PASSWORD_"+key]});
  if(auth.error)throw Error("Staging sign-in failed for "+key);
  return {client,id:auth.data.user.id};
}
const roles=parseEnvFile(join(dir,"test-artifacts/worktrees/lifecycle-v2-role-harness/.env.e2e.roles.local"));
assert.equal(roles.E2E_ROLE_ACCOUNT_STATE,"active");
assert.equal(roles.E2E_CONFIRM_STAGING_MUTATIONS,env.E2E_CONFIRM_STAGING_MUTATIONS);
for(const [key,role] of [["B","RECEPTIONIST"],["M","MANAGER"],["O","OBSERVER_ADMIN"]]){
  env["E2E_USER_"+key]=roles["E2E_"+role+"_USER"];
  env["E2E_PASSWORD_"+key]=roles["E2E_"+role+"_PASSWORD"];
}
const [a,b,m]=await Promise.all(["A","B","M"].map(login));
assert.equal(new Set([a.id,b.id,m.id]).size,3);
const org=process.argv[3];
assert.match(org,/^f131-qa-[0-9-]+$/);
const key=process.argv[4];
assert.match(key,/^r[0-9]+$/);
const id=s=>key+"-"+s;
const now=()=>Math.round(performance.now());
async function call(who,name,cmd,deny){
  const start=now();
  const {data,error}=await who.client.rpc(name,{payload:cmd});
  console.log(name,cmd.entity_id,now()-start,"ms",error?.code??"ok");
  if(deny){assert.ok(error && deny.test(error.message),error?.message??"unexpected success");return;}
  if(error)throw Error(name+" "+error.message);
  return data;
}
async function floor(who){
  const {data,error}=await who.client.rpc("read_floor_versions",{p_org:org});
  assert.ok(!error&&data,error?.message??"No floor");
  return data;
}
for(const who of [a,b,m]){
  const {data}=await who.client.rpc("current_user_org_role",{target_organization_id:org});
  assert.equal(data,who===m?"manager":"receptionist");
}
const game=id("first"),tab=id("food"),restart=id("restart");
function begin(who,target,station="qa-floor",deny){
 return call(who,"start_session",{organization_id:org,mutation_kind:"startSession",entity_type:"session",
 user_id:who.id,entity_id:target,mutation_id:"open-"+target,payload:{session:{id:target,stationId:station,
 stationNameSnapshot:station==="qa-floor"?"QA Floor":"QA Second",startedAt:new Date(Date.now()-605000).toISOString(),
 status:"active",mode:"timed",playMode:"group",pricingSnapshot:[{startMinute:0,endMinute:0,hourlyRate:60}]},
 auditLogs:[{id:"started-"+target,action:"session_started",userId:who.id,entityType:"session",entityId:target,message:"Start"}]}},deny);
}
function reject(target,rev,food=false){
 return {organization_id:org,mutation_id:"reject-"+target,entity_type:food?"customer_tab":"session",entity_id:target,
 mutation_kind:food?"rejectCustomerTab":"rejectSession",payload:{expected_revision:rev,reason:"QA duplicate",audit_log_id:"audit-"+target}};
}
const close=(who,cmd,deny)=>call(who,cmd.entity_type==="session"?"commit_session_rejection":"commit_customer_tab_rejection",cmd,deny);
const move=(target,rev)=>call(m,"transfer_order",{organization_id:org,mutation_id:"transfer-"+target,entity_type:"session",entity_id:target,expected_revision:rev,recipient:b.id});
async function checkoutCommand(sessionId) {
  const {data}=await b.client.from("sessions").select("started_at").eq("organization_id",org).eq("id",sessionId).single();
  const session={start:data.started_at,end:new Date(Date.parse(data.started_at)+600000).toISOString()};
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
if(process.argv[5]==="contention"){
  const first=await Promise.allSettled([begin(a,game),begin(b,restart)]);
  assert.equal(first.filter(r=>r.status==="fulfilled").length,1);
  assert.match(first.find(r=>r.status==="rejected").reason.message,/started on another device/);
  const [who,target,next]=first[0].status==="fulfilled"?[a,game,b]:[b,restart,a];
  const version=(await floor(m)).sessions[target];
  const results=await Promise.allSettled([call(m,"transfer_order",{organization_id:org,entity_type:"session",entity_id:target,
    recipient:next.id,mutation_id:id("transfer"),expected_revision:version}),close(who,reject(target,version))]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.match(results.find(r=>r.status==="rejected").reason.message,/changed|another cashier|no longer open/i);
  const after=(await floor(m)).sessions[target];
  if(results[0].status==="fulfilled"){
    assert.ok(after && after!==version);
    await close(next,{...reject(target,after),mutation_id:id("new-close")});
  }else assert.ok(!after);
  const final=await floor(a);
  assert.ok(!final.sessions[game]&&!final.sessions[restart]);
  console.log("PASS contested start, transfer versus rejection and final free table");
} else if(process.argv[5]==="mixed"){
  const observer=await login("O");
  assert.ok(observer.id===roles.E2E_OBSERVER_ADMIN_ACTOR_ID && ![a,b,m].some(w=>w.id===observer.id));
  const other=id("second");
  const openTab={organization_id:org,mutation_kind:"openCustomerTab",entity_type:"customer_tab",user_id:m.id,
    entity_id:tab,mutation_id:"open-"+tab,payload:{auditLog:{id:"opened-"+tab,action:"customer_tab_opened",entityType:"customer_tab",
    entityId:tab,message:"QA open",createdAt:new Date().toISOString(),userId:m.id},tab:{id:tab,customerName:"QA drinks",status:"open",createdAt:new Date().toISOString()}}};
  await Promise.all([begin(a,game),begin(b,other,"qa-second"),call(m,"open_customer_tab",openTab)]);
  const initial=await floor(observer);
  assert.ok(initial.sessions[game]&&initial.sessions[other]&&initial.tabs[tab]);
  const bill=await checkoutCommand(game);
  const t=now();
  await Promise.all([call(a,"commit_checkout_bill_v2",bill),
    close(b,reject(other,initial.sessions[other])),close(m,reject(tab,initial.tabs[tab],true))]);
  const final=await floor(observer);
  assert.ok(!final.sessions[game]&&!final.sessions[other]&&!final.tabs[tab]);
  console.log("PASS three staff actions through separate observer",now()-t,"ms");
} else if(process.argv[5]==="parallel"){
  const other=id("second");
  await Promise.all([begin(a,game),begin(b,other,"qa-second")]);
  const [left,right]=await Promise.all([checkoutCommand(game),checkoutCommand(other)]);
  right.payload.primary_bill.stationId="qa-second";
  right.payload.primary_bill.lines[0].description="QA Second session (10 min)";
  const t=now();
  const results=await Promise.allSettled([call(a,"commit_checkout_bill_v2",left),call(b,"commit_checkout_bill_v2",right)]);
  for(const r of results)if(r.status==="rejected")throw r.reason;
  const check=await floor(m);
  assert.ok(!check.sessions[game]&&!check.sessions[other]);
  console.log("Both checkouts to manager read",now()-t,"ms");
  const bills=await m.client.from("bills").select("id,bill_number,total").eq("organization_id",org).in("id",[left.payload.primary_bill.id,right.payload.primary_bill.id]);
  assert.equal(new Set(bills.data.map(row=>row.bill_number)).size,2);
  assert.ok(bills.data.every(row=>Number(row.total)===10));
  console.log("PASS independent simultaneous billing and unique numbers");
} else if(process.argv[5]==="catalog"){
  const rpc=(name,cmd)=>call(m,name,cmd);
  const create={organization_id:org,mutation_id:randomUUID(),mutation_kind:'createInventoryItem',entity_type:'inventory_item',entity_id:'drink',
    payload:{audit_log_id:randomUUID(),item:{name:'Water',category:'Drinks',price:40,stockQty:6,lowStockThreshold:1,
      unit:'piece',isReusable:false,sellBaseItem:true,saleVariants:[]}}};

  await call(b,"commit_inventory_item_creation",create,/administrator/i);

  await rpc("commit_inventory_item_creation",create);
  const stock={...create,mutation_id:randomUUID(),mutation_kind:'recordInventoryStockMovement',
    payload:{quantity:2,movement_type:'restock',reason:'Delivery',stock_movement_id:randomUUID(),audit_log_id:randomUUID(),expected_catalog_revision:1}};
  await rpc('commit_inventory_stock_movement',stock);
  assert.equal((await rpc('commit_inventory_stock_movement',stock)).idempotent,true);
  async function read(table,target){
    const {data,error}=await m.client.from(table).select("*").eq("organization_id",org).eq("id",target).single();
    assert.ok(!error && data);
    return data;
  }
  const itemRevision=async()=>Number((await read("inventory_items","drink")).catalog_revision);
  assert.equal((await read("inventory_items","drink")).stock_qty,8);
  const edit={...create,mutation_id:randomUUID(),mutation_kind:"editInventoryItem",payload:{expected_revision:await itemRevision(),
    audit_log_id:randomUUID(),item:{name:"Water",category:"Drinks",price:45,lowStockThreshold:2,isReusable:false,sellBaseItem:true,saleVariants:[]}}};
  const assign=async()=>{
    const {data,error}=await m.client.rpc("commit_tax_inventory_change",{payload:edit,p_item:"drink",p_category:"food",p_revision:0});
    if(error)throw Error(error.message);
    return data;
  };
  await assign();
  assert.ok((await assign()).idempotent);
  assert.equal((await m.client.rpc("read_tax_catalog",{p_org:org})).data.assignments.drink,"food");
  for(const action of ["archive","restore"]) {
    const change={...create,mutation_kind:"setInventoryItemAvailability",mutation_id:randomUUID(),
      payload:{action,expected_catalog_revision:await itemRevision(),audit_log_id:randomUUID()}};
    await rpc("commit_inventory_item_availability",change);
  }
  const bundle={organization_id:org,entity_type:"combo",entity_id:"drinks",user_id:m.id};
  for(const [index,action] of ["create","edit","archive","restore"].entries()) {
    const defining=index<2;
    const change={...bundle,mutation_kind:defining?"saveComboDefinition":"setComboAvailability",mutation_id:randomUUID(),
      payload:{action,audit_log_id:randomUUID(),...(index?{expected_revision:index}:{}),
        ...(defining?{combo:{name:"Drinks pair",type:"consumables",active:true,price:70+index,includedMinutes:0,
          stationIds:[],fixedItems:[{id:"fixed",sellableOptionId:"drink",quantity:2}],choiceGroups:[]}}:{})}};
    const fn=defining?"commit_combo_definition":"commit_combo_availability";
    await rpc(fn,change);
    assert.equal((await rpc(fn,change)).idempotent,true);
  }
  const saved=await read("combos","drinks");
  assert.ok(saved.active && saved.price===71);
  console.log("PASS inventory, tax assignment and combo lifecycle");
} else if(process.argv[5]==="hop"){
  const versions=await floor(m);
  if(!versions.sessions[game])await begin(a,game);
  const {data:session}=await a.client.from("sessions").select("started_at,status,updated_at").eq("organization_id",org).eq("id",game).single();
  const ended=new Date(Date.parse(session.started_at)+600000).toISOString();
  if(session.status!=="closed")await call(a,"commit_game_hop",{organization_id:org,mutation_id:id("hop"),mutation_kind:"hopSession",
    entity_type:"session",entity_id:game,payload:{expected_revision:session.updated_at,effective_ended_at:ended,audit_log_id:id("hop-log")}});
  if(!versions.tabs[tab]){
    await call(a,"open_customer_tab",{organization_id:org,mutation_kind:"openCustomerTab",entity_type:"customer_tab",
      user_id:a.id,entity_id:tab,mutation_id:"open-"+tab,payload:{auditLog:{id:"opened-"+tab,action:"customer_tab_opened",entityType:"customer_tab",
      entityId:tab,message:"QA continuation",createdAt:new Date().toISOString(),userId:a.id},tab:{id:tab,status:"open",
      continuedFromSessionIds:[game],createdAt:new Date().toISOString()}}});
    await call(m,"transfer_order",{organization_id:org,mutation_id:id("transfer"),entity_type:"customer_tab",entity_id:tab,
      expected_revision:(await floor(m)).tabs[tab],recipient:b.id});
  }
  for(const [table,target] of [["sessions",game],["customer_tabs",tab]]){
    const {data}=await b.client.from(table).select("order_owner").eq("organization_id",org).eq("id",target).single();
    assert.equal(data.order_owner,b.id);
  }
  const issue=await checkoutCommand(game);
  issue.entity_type="customer_tab";issue.entity_id=tab;
  const d=issue.payload;
  d.audit_logs[1].action="session_hop_billed";d.audit_logs[1].message="Hop billed";
  d.mode="customer_tab";d.source_customer_tab_ids=[tab];
  delete d.primary_bill.sessionId;delete d.primary_bill.stationId;
  d.customer_tab_updates=[{id:tab,status:"closed",closedAt:new Date().toISOString(),closeDisposition:"billed",closedBillId:d.primary_bill.id}];

  const ticket=await call(b,"commit_checkout_bill_v2",issue);
  assert.deepEqual(await call(b,"commit_checkout_bill_v2",issue),ticket);
  console.log("PASS hop, linked owner transfer and one bill");
} else if(process.argv[5]==="race"){
  const {race}=await import("./f131-staging-race.mjs");
  await race({a,b,m,org,id,call,floor,close,reject});
} else if(process.argv[5]==="screens"){
  const {checkScreens}=await import("./f131-staging-browser.mjs");
  await checkScreens({users:[b,m,a],org,config,url,prepare:async()=>{
    if(!(await floor(b)).sessions[game])await begin(b,game);
  }});
} else {
const before=await floor(a);
await Promise.all([before.sessions[game]?null:begin(a,game),call(b,"open_customer_tab",{organization_id:org,mutation_kind:"openCustomerTab",entity_type:"customer_tab",
  user_id:b.id,entity_id:tab,mutation_id:"open-"+tab,payload:{auditLog:{id:"opened-"+tab,action:"customer_tab_opened",entityType:"customer_tab",entityId:tab,message:"QA",createdAt:new Date().toISOString(),userId:b.id},tab:{id:tab,customerName:"F131 QA",status:"open",createdAt:new Date().toISOString()}}})]);
const initial=await floor(m);
assert.ok(initial.sessions[game]&&initial.tabs[tab]);
const first=reject(game,initial.sessions[game]);
await close(b,{...first,mutation_id:id("not-owner")},/cashier|another/i);
const t=now();
await Promise.all([close(a,first),close(b,reject(tab,initial.tabs[tab],true)),begin(a,id("second"),"qa-second")]);
const seen=await floor(m);
assert.ok(!seen.sessions[game]&&!seen.tabs[tab]&&seen.sessions[id("second")]);
console.log("3 concurrent actions through manager read",now()-t,"ms");
await Promise.all([begin(a,restart),close(a,reject(id("second"),seen.sessions[id("second")]))]);
assert.equal((await close(a,first)).idempotent,true);
const rev=(await floor(a)).sessions[restart];
assert.ok(rev);
await move(restart,rev);
const latest=(await floor(b)).sessions[restart];
await close(a,reject(restart,latest),/cashier|another/i);
const issue=await checkoutCommand(restart);
await call(a,"commit_checkout_bill_v2",issue,/cashier|another/i);
const ticket=await call(b,"commit_checkout_bill_v2",issue);
assert.deepEqual(await call(b,"commit_checkout_bill_v2",issue),ticket);
assert.ok(!(await floor(m)).sessions[restart]);
console.log("PASS authenticated cashier, manager, receipt replay, transfer and bill");
}

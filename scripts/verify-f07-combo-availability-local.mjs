// Run the disposable PostgreSQL proof with --combo-availability [--older-admin].
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {checkout} from "./verify-f07-customer-tab-rejection-local.mjs";

const org="org-primary";
const call=async(client,name,payload)=>(await client.query("select public."+name+"($1) as result",[payload])).rows[0].result;

export async function verifyComboAvailability({admin,operator,observer,actor,secondActor,mustFail,waitForBlock}) {
  const sql=await readFile(new URL("../supabase/f07-combo-availability.sql",import.meta.url),"utf8");
  await admin.query(sql);
  await admin.query(sql);
  assert.deepEqual((await admin.query("select has_function_privilege('authenticated','commit_combo_availability(jsonb)','EXECUTE') member,has_function_privilege('anon','commit_combo_availability(jsonb)','EXECUTE') anon")).rows,[{member:true,anon:false}]);

  const first="availability-sale-first",second="availability-archive-first",inactive="availability-already-inactive";
  await admin.query(`insert into combos(organization_id,id,name,type,price,active,definition_revision,raw_data)
    select $1,id,'Legacy Bundle','consumables',25,id<>$4,0,'{"legacyField":"keep"}'::jsonb from unnest(array[$2,$3,$4]::text[]) id`,[org,first,second,inactive]);
  await admin.query(`insert into combo_fixed_items(organization_id,combo_id,id,sellable_option_id,quantity)
    select $1,id,'water','combo-a',1 from unnest(array[$2,$3,$4]::text[]) id`,[org,first,second,inactive]);
  const historicalTab="availability-open-tab",freshTab="availability-restored-tab",deniedTab="availability-refused-tab";
  await admin.query("insert into customer_tabs(organization_id,id,customer_name) select $1,id,'Availability QA' from unnest($2::text[]) id",[org,[historicalTab,freshTab,deniedTab]]);
  const command=(id,key,action,revision)=>({organization_id:org,user_id:actor,entity_id:id,entity_type:"combo",mutation_id:key,mutation_kind:"setComboAvailability",
    payload:{action,expected_revision:revision,audit_log_id:"audit-"+key}});
  const run=c=>call(operator,"commit_combo_availability",c);
  const apply=(id,key,tab,revision)=> {
    const selection={inventoryItemId:"combo-a",name:"Water",sourceName:"Water",unitPrice:12,quantity:1,stockUnitsPerSale:1};
    const comboApplication={id:"app-"+key,comboId:id,comboName:"Legacy Bundle",price:25,includedMinutes:0,appliedAt:"2026-11-29T10:00:00Z",
      fixedItems:[selection],choices:[],...(revision===undefined?{}:{definitionRevision:revision})};
    return {organization_id:org,user_id:secondActor,entity_type:"customer_tab",entity_id:tab,mutation_id:key,mutation_kind:"applyCustomerTabCombo",
      payload:{customerTabId:tab,comboApplication,items:[{...selection,id:"line-"+key,unitPrice:0,comboId:id,comboApplicationId:comboApplication.id}]}};
  };
  const use=c=>call(observer,"apply_customer_tab_combo",c);
  const recipe=async()=> (await admin.query("select combo_id,xmin::text row_version,to_jsonb(f) contents from combo_fixed_items f where organization_id=$1 and combo_id=any($2::text[]) order by combo_id",[org,[first,second,inactive]])).rows;
  const children=await recipe();
  const original=apply(first,"avail-apply-first",historicalTab);
  const archive=command(first,"avail-archive","archive",0),restore=command(first,"avail-restore","restore",1);
  const baseline=(await admin.query("select to_jsonb(s) document from app_state s where id='primary'")).rows;
  assert.equal(baseline.length,1);
  await admin.query("alter table app_state rename to unavailable_combo_availability_snapshot");
  await mustFail(use(apply(inactive,"avail-legacy-inactive",deniedTab)),"combo_definition_changed");
  await mustFail(call(observer,"commit_combo_availability",{...archive,user_id:secondActor}),"organization_access_denied");
  await mustFail(run({...archive,user_id:secondActor}),"organization_access_denied");
  await mustFail(run({...archive,organization_id:"missing-venue"}),"organization_access_denied");
  await mustFail(run({...archive,entity_id:"missing-combo"}),"combo_definition_changed");
  await mustFail(run(command(first,"avail-wrong-state","restore",0)),"combo_definition_changed");
  await mustFail(run({...archive,payload:{...archive.payload,expected_revision:"0"}}),"invalid_payload");
  await mustFail(run({...archive,mutation_id:"combo-use-old"}),"mutation_identity_mismatch");
  await mustFail(run({...archive,payload:{...archive.payload,audit_log_id:"audit-combo-create"}}),"audit_id_conflict");

  // Apply obtains the actual deferred shared lock before archival takes the exclusive lock.
  await observer.query("begin");
  const historicalReceipt=await use(original);
  await observer.query("set constraints all immediate");
  const archiving=run(archive);
  await waitForBlock(operator);
  await observer.query("commit");
  const archived=await archiving;
  assert.deepEqual([archived.active,archived.definition_revision,Object.keys(archived.changed_rows).sort()],[false,1,["audit_logs","combos","operational_events"]]);
  assert.equal((await use(original)).event_id,historicalReceipt.event_id);

  // A prior commit can still be billed from the original application snapshot while archived.
  const billCmd=checkout(historicalTab,"combo-a");
  const bill=billCmd.payload.primary_bill;
  const link={comboApplicationId:original.payload.comboApplication.id,comboId:first};
  Object.assign(bill,{subtotal:25,total:25,amountPaid:25,lines:[
    {...bill.lines[0],...link,description:"Water (included in Legacy Bundle)",stockUnitsPerSale:1,unitPrice:0,subtotal:0,total:0},
    {id:"combo-charge-"+historicalTab,...link,type:"combo_package",description:"Legacy Bundle",quantity:1,unitPrice:25,subtotal:25,total:25}
  ]});
  billCmd.payload.payments[0].amount=25;
  await call(observer,"commit_checkout_bill_v2",billCmd);
  const history=async()=> (await admin.query(`select to_jsonb(a) application,(select jsonb_agg(to_jsonb(l) order by l.id) from bill_lines l where l.organization_id=a.organization_id and l.bill_id=$3) lines,
    (select total::int from bills where organization_id=a.organization_id and id=$3) total
    from customer_tab_combo_applications a where a.organization_id=$1 and a.customer_tab_id=$2`,[org,historicalTab,bill.id])).rows;
  const saleHistory=await history();
  assert.equal(saleHistory[0].total,25);
  assert.equal(saleHistory[0].lines.length,2);
  await mustFail(run(command(first,"avail-stale-restore","restore",0)),"combo_definition_changed");
  assert.equal((await run(restore)).definition_revision,2);
  assert.equal((await run(restore)).idempotent,true);
  const replay=await run(archive);
  assert.deepEqual([replay.idempotent,replay.event_id,replay.active],[true,archived.event_id,false]);
  await mustFail(run({...archive,payload:{...archive.payload,action:"restore"}}),"mutation_identity_mismatch");
  await mustFail(use(apply(first,"avail-old-after-restore",deniedTab,0)),"combo_definition_changed");
  await mustFail(use(apply(first,"avail-untagged-after-restore",deniedTab)),"combo_definition_changed");
  await use(apply(first,"avail-current-after-restore",freshTab,2));
  assert.deepEqual(await history(),saleHistory);

  // Archive an untouched legacy combo in the opposite order. The pending tab RPC
  // must roll back its application, zero-price line and event when archive commits.
  await operator.query("begin");
  await run(command(second,"avail-archive-first","archive",0));
  const losing=mustFail(use(apply(second,"avail-waiting-application",deniedTab)),"combo_definition_changed");
  await waitForBlock(observer);
  await operator.query("commit");
  await losing;
  assert.deepEqual((await admin.query(`select (select count(*)::int from customer_tab_combo_applications where customer_tab_id=$1) apps,
    (select count(*)::int from customer_tab_items where customer_tab_id=$1) lines,
    (select count(*)::int from operational_events where metadata->>'mutation_id'='avail-waiting-application') events`,[deniedTab])).rows,[{apps:0,lines:0,events:0}]);
  assert.deepEqual(await recipe(),children);
  assert.deepEqual((await admin.query("select active,definition_owned,availability_owned,definition_revision::int rev,raw_data-'active'-'updatedAt' preserved from combos where organization_id=$1 and id=$2",[org,first])).rows,[{active:true,definition_owned:false,availability_owned:true,rev:2,preserved:{legacyField:"keep"}}]);
  assert.deepEqual((await admin.query("select to_jsonb(s) document from unavailable_combo_availability_snapshot s where id='primary'")).rows,baseline);
  await admin.query("alter table unavailable_combo_availability_snapshot rename to app_state");

  const legacy=(id,key,revision)=>call(operator,"commit_admin_data_change",{organization_id:org,user_id:actor,entity_id:"admin_data",entity_type:"admin_data",mutation_kind:"commitAdminDataChange",
    mutation_id:key,payload:{combos:[{id,name:"Legacy Bundle",type:"consumables",active:true,price:25,includedMinutes:0,stationIds:[],choiceGroups:[],
      fixedItems:[{id:"water",sellableOptionId:"combo-a",quantity:1}],definitionRevision:revision}]}});
  await mustFail(legacy(second,"avail-legacy-stale",0),"combo_definition_changed");
  await mustFail(legacy(second,"avail-legacy-unversioned",undefined),"combo_definition_changed");
  await legacy(second,"avail-legacy-current",1);
  assert.equal((await admin.query("select active from combos where organization_id=$1 and id=$2",[org,second])).rows[0].active,true);

  // Definition-owned combos keep their recipe contract when archived and restored.
  const game="qa-game-combo";
  const openSession="qa-combo-session",freeStation="qa-avail-station",newSession="qa-avail-new-session";
  await admin.query("insert into stations(organization_id,id,name) values ($1,$2,'Archive test station')",[org,freeStation]);
  const readGame=async()=> (await admin.query("select raw_data,definition_revision::int rev from combos where organization_id=$1 and id=$2",[org,game])).rows[0];
  const originalGame=await readGame();
  const {name,type,active,price,includedMinutes,stationIds,fixedItems,choiceGroups}=originalGame.raw_data;
  await call(operator,"commit_combo_definition",{organization_id:org,user_id:actor,entity_id:game,entity_type:"combo",mutation_id:"avail-game-station",mutation_kind:"saveComboDefinition",
    payload:{action:"edit",expected_revision:originalGame.rev,audit_log_id:"audit-avail-game-station",combo:{name,type,active,price,includedMinutes,
      stationIds:[...stationIds,freeStation],fixedItems,choiceGroups}}});
  const gamePrior=await readGame();
  const {rows:[sample]}=await admin.query(`select a.raw_data application,i.raw_data line from session_combo_applications a join session_items i
    on a.organization_id=i.organization_id and a.session_id=i.session_id and a.id=i.combo_application_id
    where a.organization_id=$1 and a.session_id=$2 and a.id='application-combo-repeat-current'`,[org,openSession]);
  function gameApplication(key,revision,start) {
    const comboApplication={...sample.application,id:"app-"+key,definitionRevision:revision};
    const items=[{...sample.line,id:"line-"+key,comboApplicationId:comboApplication.id}];
    const payload=start?{session:{id:newSession,stationId:freeStation,mode:"timed",startedAt:comboApplication.appliedAt,items,comboApplications:[comboApplication]}}:
      {sessionId:openSession,comboApplication,items,stockMovements:[]};
    return call(observer,start?"start_session":"repeat_session_combo",{organization_id:org,user_id:secondActor,entity_type:"session",
      entity_id:start?newSession:openSession,mutation_id:key,mutation_kind:start?"startSession":"repeatSessionCombo",payload});
  }
  const gameArchive=await run(command(game,"avail-game-archive","archive",gamePrior.rev));
  await mustFail(gameApplication("avail-archived-start",gameArchive.definition_revision,true),"combo_definition_changed");
  await mustFail(gameApplication("avail-archived-repeat",gameArchive.definition_revision,false),"combo_definition_changed");
  assert.deepEqual((await admin.query(`select (select count(*)::int from sessions where organization_id=$1 and id=$2) sessions,
    (select count(*)::int from session_combo_applications where organization_id=$1 and id in ('app-avail-archived-start','app-avail-archived-repeat')) applications,
    (select count(*)::int from session_items where organization_id=$1 and id in ('line-avail-archived-start','line-avail-archived-repeat')) lines,
    (select count(*)::int from operational_events where organization_id=$1 and metadata->>'mutation_id' in ('avail-archived-start','avail-archived-repeat')) events`,[org,newSession])).rows,
    [{sessions:0,applications:0,lines:0,events:0}]);
  const gameRestore=await run(command(game,"avail-game-restore","restore",gameArchive.definition_revision));
  await gameApplication("avail-restored-repeat",gameRestore.definition_revision,false);
  await gameApplication("avail-restored-start",gameRestore.definition_revision,true);
  // Historical/imported open sessions may have no associated station.
  await admin.query("update sessions set station_id=null where organization_id=$1 and id=$2",[org,openSession]);
  await mustFail(gameApplication("avail-stationless-repeat",gameRestore.definition_revision,false),"combo_definition_changed");
  assert.deepEqual((await admin.query("select price::int price from session_combo_applications where organization_id=$1 and session_id=$2 order by price",[org,openSession])).rows,
    [{price:45},{price:50},{price:50}]);
  const gameNow=(await admin.query("select raw_data,definition_owned from combos where organization_id=$1 and id=$2",[org,game])).rows[0];
  assert.equal(gameNow.definition_owned,true);
  for(const key of ["choiceGroups","fixedItems","stationIds","price","includedMinutes"]) assert.deepEqual(gameNow.raw_data[key],gamePrior.raw_data[key]);
  // A sparse legacy recipe exceeds the default per-relationship read cap.
  // Also exercise the independent parent/group raw fallbacks used by historical rows.
  const bulky="availability-many-lines",rawOnly="availability-raw-only";
  const rawFixed=[{id:"fixed-water",sellableOptionId:"combo-a",quantity:1}];
  const rawGroup={id:"snack",label:"Pick one",requiredQuantity:1,optionIds:["archived-historical-option","combo-a"]};
  await admin.query(`insert into combos(organization_id,id,name,type,price,raw_data) values
    ($1,$2,'Bulk','consumables',25,$4::jsonb),($1,$3,'Legacy Bundle','consumables',25,$5::jsonb)`,
    [org,bulky,rawOnly,JSON.stringify({stationIds:["legacy-station"],fixedItems:rawFixed,choiceGroups:[rawGroup]}),
     JSON.stringify({stationIds:null,fixedItems:[{id:"fixed-water",sellableOptionId:"combo-a"},null,{}],choiceGroups:[]})]);
  await admin.query(`insert into combo_fixed_items(organization_id,combo_id,id,sellable_option_id,quantity)
    select $1,$2,lpad(n::text,5,'0'),'combo-a',1 from generate_series(1,1101) n`,[org,bulky]);
  await admin.query(`insert into combo_choice_groups(organization_id,combo_id,id,label,required_quantity,raw_data)
    values ($1,$2,'snack','Normalized choice',1,$3::jsonb)`,[org,bulky,JSON.stringify(rawGroup)]);
  const readRecipes=(client,venue,ids)=>client.query("select id,definition_revision::int rev,raw_data from read_combo_availability_recipes($1,$2)",[venue,ids]);
  const readRows=(await readRecipes(observer,org,[bulky,rawOnly,game])).rows;
  assert.equal(readRows.length,3);
  const bulk=readRows.find(r=>r.id===bulky).raw_data;
  assert.equal(bulk.fixedItems.length,1101);
  assert.deepEqual([bulk.fixedItems[0].id,bulk.fixedItems.at(-1).id],["00001","01101"]);
  assert.deepEqual(bulk.choiceGroups,[{...rawGroup,label:"Normalized choice"}]);
  assert.deepEqual(bulk.stationIds,["legacy-station"]);
  const oldShape=(await observer.query("select f07_combo_legacy_recipe($1) recipe",[JSON.stringify({choiceGroups:[{id:"choose",optionIds:[" water ",null,""]}],
    fixedItems:[{id:"old",sellableOptionId:"combo-a",quantity:"2.9"}]})])).rows[0].recipe;
  assert.deepEqual(oldShape,{stationIds:[],fixedItems:[{id:"old",sellableOptionId:"combo-a",quantity:2}],
    choiceGroups:[{id:"choose",label:"Choice group",requiredQuantity:1,optionIds:["water"]}]});
  assert.deepEqual(readRows.find(r=>r.id===rawOnly).raw_data.fixedItems,rawFixed);
  assert.deepEqual(readRows.find(r=>r.id===game).raw_data,gameNow.raw_data);
  await mustFail(readRecipes(observer,"missing-venue",[bulky]),"organization_access_denied");
  await mustFail(readRecipes(observer,org,Array(101).fill(bulky)),"invalid_payload");
  assert.deepEqual((await admin.query("select has_function_privilege('anon','read_combo_availability_recipes(text,text[])','EXECUTE') anon")).rows,[{anon:false}]);
  await run(command(rawOnly,"avail-raw-archive","archive",1));
  await run(command(rawOnly,"avail-raw-restore","restore",2));
  const incomplete=apply(rawOnly,"avail-partial-snapshot",deniedTab,3);
  incomplete.payload.comboApplication.fixedItems=[];
  incomplete.payload.items=[];
  await mustFail(use(incomplete),"combo_definition_changed");
  const missingPhysicalLine=apply(rawOnly,"avail-partial-lines",deniedTab,3);
  missingPhysicalLine.payload.items=[];
  await mustFail(use(missingPhysicalLine),"combo_definition_changed");
  await use(apply(rawOnly,"avail-complete-raw",freshTab,3));
  const counts=(await admin.query(`select (select count(*)::int from operational_mutations where mutation_kind='setComboAvailability') receipts,
    (select count(*)::int from audit_logs where action in ('combo_archived','combo_restored') and combo_definition_mutation_id is not null) audits,
    (select count(*)::int from operational_events where event_type='combo_availability_changed') events`)).rows[0];
  assert.deepEqual(counts,{receipts:7,audits:7,events:7});
  console.log(JSON.stringify({comboAvailability:true,unownedApplyArchiveBothLockOrders:true,archivedCheckout:25,archiveReplayAfterRestore:true,legacyFence:true,recipeRetained:true,snapshotRows:baseline.length,completeRecipeLines:bulk.fixedItems.length,archivedGameStartRepeatRejected:true,restoredGameStartRepeatSucceeded:true,...counts}));
}

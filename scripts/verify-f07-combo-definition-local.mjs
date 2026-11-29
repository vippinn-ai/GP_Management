// Run with verify-f07-session-rejection-local.mjs --combo-definition [--older-admin].
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

const org = "org-primary";
const source = file => readFile(new URL("../supabase/"+file,import.meta.url),"utf8");
const rpc = async (client,name,command) => (await client.query("select public."+name+"($1) receipt",[command])).rows[0].receipt;

export async function verifyComboDefinition({admin,operator,observer,actor,secondActor,mustFail,waitForBlock}) {
  const gameId="qa-game-combo", station="qa-combo-station", sessionId="qa-combo-session";
  const tables = ["combos","combo_fixed_items","combo_station_targets","combo_choice_groups","combo_choice_options","session_combo_applications","customer_tab_combo_applications"];
  await admin.query(await source("phase4-combo-rpcs.sql"));
  await admin.query("grant select,insert,update,delete,truncate on "+tables.join(",")+" to authenticated,anon");
  const sql = await source("f07-combo-definition.sql");
  await admin.query(sql);
  await admin.query(sql);
  assert.ok((await admin.query(`select has_table_privilege(r,t,'SELECT') and not has_table_privilege(r,t,'INSERT,UPDATE,DELETE,TRUNCATE') ok
    from unnest($1::text[]) t cross join unnest(array['anon','authenticated']) r`,[tables])).rows.every(x=>x.ok));
  await admin.query("insert into inventory_items(organization_id,id,name,category,price,stock_qty) values ($1,'combo-a','Water','Drinks',12,30),($1,'combo-b','Juice','Drinks',15,30)",[org]);
  await admin.query("insert into customer_tabs(organization_id,id,customer_name) select $1,t,'Combo QA' from unnest(array['combo-old','combo-new','combo-stale']) t",[org]);
  const cid = "qa-combo";
  const def = (price,item,quantity) => ({name:"Lounge Special",type:"consumables",active:true,price,includedMinutes:0,stationIds:[],
    fixedItems:[{id:"fixed",sellableOptionId:item,quantity}],choiceGroups:[]});
  const first = def(25,"combo-a",1), next = def(35,"combo-b",2);
  const command = (key,combo,revision) => ({organization_id:org,user_id:actor,mutation_kind:"saveComboDefinition",mutation_id:key,entity_type:"combo",entity_id:cid,
    payload:{action:revision===undefined?"create":"edit",...(revision===undefined?{}:{expected_revision:revision}),combo,audit_log_id:"audit-"+key}});
  const save = c=>rpc(operator,"commit_combo_definition",c);
  const apply = (key,tab,combo,revision,overrides={}) => {
    const f=combo.fixedItems[0], name=f.sellableOptionId==="combo-a"?"Water":"Juice";
    const selected={inventoryItemId:f.sellableOptionId,name,sourceName:name,unitPrice:name==="Water"?12:15,stockUnitsPerSale:1,quantity:f.quantity};
    const app={id:"app-"+key,comboId:cid,comboName:combo.name,price:combo.price,includedMinutes:0,definitionRevision:revision,
      appliedAt:"2026-11-29T08:00:00Z",fixedItems:[selected],choices:[],...overrides};
    return {organization_id:org,mutation_kind:"applyCustomerTabCombo",mutation_id:key,user_id:secondActor,entity_type:"customer_tab",entity_id:tab,
      payload:{customerTabId:tab,comboApplication:app,items:[{id:"line-"+key,inventoryItemId:selected.inventoryItemId,name,quantity:f.quantity,
        unitPrice:0,stockUnitsPerSale:1,addedAt:app.appliedAt,comboApplicationId:app.id,comboId:app.comboId}]}};
  };
  const use = c => rpc(observer,"apply_customer_tab_combo",c);
  const create = command("combo-create",first);
  await mustFail(rpc(observer,"commit_combo_definition",create),"organization_access_denied");
  await mustFail(save({...create,user_id:secondActor}),"organization_access_denied");
  await admin.query("alter table app_state rename to unavailable_combo_snapshot");
  const created = await save(create);
  assert.equal(created.definition_revision,1);
  assert.equal((await save(create)).event_id,created.event_id);
  await mustFail(save(command("combo-duplicate",first)),"combo_definition_changed");
  await mustFail(save({...create,payload:{...create.payload,combo:next}}),"mutation_identity_mismatch");
  await mustFail(save(command("combo-bad-ref",def(20,"missing-sku",1),1)),"invalid_combo_reference");
  const historical = apply("combo-use-old","combo-old",first,1);
  await observer.query("begin");
  const sale = await use(historical);
  await observer.query("set constraints all immediate");
  const editing=save(command("combo-edit-next",next,1));
  await waitForBlock(operator);
  await observer.query("commit");
  assert.equal((await editing).definition_revision,2);
  assert.equal((await use(historical)).event_id,sale.event_id);
  await mustFail(use(apply("combo-wrong-venue","combo-stale",next,2,{comboId:"missing-combo"})),"combo_definition_changed");
  await mustFail(use(apply("combo-old-fields","combo-stale",first,2)),"combo_definition_changed");
  const fresh = apply("combo-use-new","combo-new",next,2);
  await use(fresh);
  await operator.query("begin");
  assert.equal((await save(command("combo-edit-third",{...next,price:40},2))).definition_revision,3);
  const stale = mustFail(use(apply("combo-use-stale","combo-stale",next,2)),"combo_definition_changed");
  await waitForBlock(observer);
  await operator.query("commit");
  await stale;
  assert.deepEqual((await admin.query(`select a.customer_tab_id tab,a.price::int price,i.inventory_item_id item,i.quantity::int quantity
    from customer_tab_combo_applications a join customer_tab_items i on i.organization_id=a.organization_id and i.customer_tab_id=a.customer_tab_id and i.combo_application_id=a.id
    where a.organization_id=$1 and a.combo_id=$2 order by a.customer_tab_id`,[org,cid])).rows,
    [{tab:"combo-new",price:35,item:"combo-b",quantity:2},{tab:"combo-old",price:25,item:"combo-a",quantity:1}]);
  assert.equal((await admin.query("select count(*)::int n from operational_events where metadata->>'mutation_id' in ('combo-use-stale','combo-wrong-venue','combo-old-fields')")).rows[0].n,0);
  // A timed combo with a variant choice exercises both ordering patterns in real RPCs.
  await admin.query("insert into stations(organization_id,id,name) values ($1,$2,'Combo station')",[org,station]);
  await admin.query("insert into sale_variants(organization_id,inventory_item_id,id,name,price,stock_units_per_sale) values ($1,'combo-b','pair','Juice Pair',22,2)",[org]);
  const game={name:"Timed bundle",type:"game",active:true,price:45,includedMinutes:30,stationIds:[station],fixedItems:[],
    choiceGroups:[{id:"drink",label:"Drink",requiredQuantity:1,optionIds:["combo-b::variant::pair"]}]};
  const gameCommand=(key,definition,rev)=>({...command(key,definition,rev),entity_id:gameId});
  await save(gameCommand("combo-game-create",game));
  const choose=(key,price,rev)=> {
    const option={inventoryItemId:"combo-b",saleVariantId:"pair",name:"Juice Pair",sourceName:"Juice",quantity:1,unitPrice:22,stockUnitsPerSale:2};
    const comboApplication={id:"application-"+key,comboId:gameId,comboName:game.name,price,includedMinutes:30,definitionRevision:rev,
      appliedAt:"2026-11-29T08:00:00Z",fixedItems:[],choices:[{groupId:"drink",groupLabel:"Drink",selections:[option]}]};
    const line={...option,id:"line-"+key,comboId:gameId,comboApplicationId:comboApplication.id,unitPrice:0,addedAt:comboApplication.appliedAt};
    return {comboApplication,items:[line]};
  };
  const start=choose("combo-game-start",45,1);
  const sessionCmd=(key,kind,payload)=>({organization_id:org,user_id:secondActor,entity_id:sessionId,entity_type:"session",mutation_kind:kind,mutation_id:key,payload});
  await rpc(observer,"start_session",sessionCmd("combo-game-start","startSession",{session:{id:sessionId,stationId:station,startedAt:start.comboApplication.appliedAt,
    mode:"timed",items:start.items,comboApplications:[start.comboApplication]}}));
  await save(gameCommand("combo-game-edit",{...game,price:50},1));
  const repeat=(key,details)=>rpc(observer,"repeat_session_combo",sessionCmd(key,"repeatSessionCombo",{sessionId,...details,stockMovements:[]}));
  await mustFail(repeat("combo-repeat-stale",choose("combo-repeat-stale",45,1)),"combo_definition_changed");
  const mismatched=choose("combo-repeat-wrong-line",50,2);
  mismatched.items[0].stockUnitsPerSale=1;
  await mustFail(repeat("combo-repeat-wrong-line",mismatched),"combo_definition_changed");
  const wrongChoice=choose("combo-repeat-wrong-choice",50,2);
  wrongChoice.comboApplication.choices[0].selections[0].quantity=2;
  await mustFail(repeat("combo-repeat-wrong-choice",wrongChoice),"combo_definition_changed");
  await repeat("combo-repeat-current",choose("combo-repeat-current",50,2));
  assert.deepEqual((await admin.query("select price::int price from session_combo_applications where session_id=$1 order by price",[sessionId])).rows,[{price:45},{price:50}]);
  await admin.query("alter table unavailable_combo_snapshot rename to app_state");
  const generic=(key,combo)=>rpc(operator,"commit_admin_data_change",{organization_id:org,entity_type:"admin_data",entity_id:"admin_data",user_id:actor,
    mutation_kind:"commitAdminDataChange",mutation_id:key,payload:{combos:[{...combo,id:cid}]}});
  await mustFail(generic("combo-legacy-stale",{...first,definitionRevision:1}),"combo_definition_changed");
  await mustFail(generic("combo-legacy-no-token",first),"combo_definition_changed");
  await generic("combo-legacy-fresh",{...next,price:40,active:false,definitionRevision:3});
  assert.deepEqual((await admin.query("select active,definition_revision::int rev from combos where organization_id=$1 and id=$2",[org,cid])).rows,[{active:false,rev:4}]);
  assert.equal((await save(create)).definition_revision,1);
  const counts=(await admin.query(`select (select count(*)::int from operational_mutations where entity_id=$1) mutations,
    (select count(*)::int from audit_logs where entity_id=$1 and combo_definition_mutation_id is not null) audits,
    (select count(*)::int from operational_events where entity_id=$1 and event_type='combo_definition_saved') events`,[cid])).rows[0];
  assert.deepEqual(counts,{mutations:3,audits:3,events:3});
  console.log(JSON.stringify({comboDefinition:true,gameStartRepeat:true,variantChoices:true,applyBeforeEdit:true,editBeforeApply:true,historyAndReplay:true,legacyFence:true,snapshotUnavailable:true,...counts}));
}

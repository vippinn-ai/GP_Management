// F26_DEPS points to a disposable installation of @electric-sql/pglite@0.6.1.
// No external connection string. Every run uses a fresh in-memory database.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID as uuid } from "node:crypto";
import assert from "node:assert/strict";
const require = createRequire(resolve(process.env.F26_DEPS ?? ".", "package.json"));
const {PGlite} = require("@electric-sql/pglite");
const {pgcrypto} = require("@electric-sql/pglite/contrib/pgcrypto");
const db = new PGlite({extensions:{pgcrypto}});
// PGlite serializes requests. Exercise conflicting snapshots, not real lock contention.
const peer = db;
const org = "org-primary", owner = uuid(), other = uuid();
const sql = async (q,p) => (await db.query(q,p)).rows;
const actor = (client,id) => client.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
const rpc = async (name,cmd,client=db) => (await client.query("select public."+name+"($1) result",[cmd])).rows[0].result;
const command = (kind,payload) => ({organization_id:org,mutation_id:uuid(),mutation_kind:kind,user_id:owner,
  entity_type:payload.sessionId?"session":"customer_tab",entity_id:payload.sessionId ?? payload.customerTabId,payload});
const audit = () => ({id:uuid(),userId:owner,createdAt:new Date().toISOString(),message:"Local test"});
const movement = quantity => ({...audit(),itemId:"pack",quantity});
const line = () => ({id:uuid(),inventoryItemId:"pack",name:"Pack",unitPrice:80,quantity:1,soldAsPackOf:10});
try {
  await db.exec(`create role authenticated; create role anon; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create publication supabase_realtime;`);
  for (const file of ["schema","phase1-normalized-schema","phase4-start-session-rpc","phase4-customer-tab-rpcs",
    "phase4-session-item-rpcs","phase10-financial-v2-rpcs","f07-game-hop","f07-session-rejection","f07-customer-tab-rejection","f131-order-ownership"])
    await db.exec(await readFile(new URL("../supabase/"+file+".sql",import.meta.url),"utf8"));
  await sql("insert into organizations(id,name) values ($1,'Local')",[org]);
  for (const id of [owner,other]) {
    await sql("insert into auth.users values ($1)",[id]);
    await sql("insert into profiles(id,username,auth_email,name,role,active) values ($1,$2,$2,$2,'receptionist',true)",[id,id]);
  }
  await actor(db,owner);
  await actor(peer,owner);
  await sql("insert into sessions(organization_id,id,started_at) values ($1,'game',now())",[org]);
  await sql("insert into customer_tabs(organization_id,id,customer_name,opened_at) values ($1,'food','Test',now())",[org]);
  await sql("insert into inventory_items(organization_id,id,name,stock_qty) values ($1,'pack','Pack',30)",[org]);
  const item={...line(),quantity:3};
  const add=command("addSessionItem",{sessionId:"game",item,stockMovement:movement(-30),auditLog:audit()});
  await rpc("add_session_item",add);
  assert.equal((await rpc("add_session_item",add)).idempotent,true);
  const remove = () => command("removeSessionItem",{sessionId:"game",decrementItemId:item.id,expectedQuantity:3,
    stockMovement:movement(10),auditLog:audit()});
  await actor(peer,other);
  const foreign=remove();
  foreign.user_id=other;
  await assert.rejects(rpc("remove_session_item",foreign,peer),/cashier|another/);
  await actor(peer,owner);
  const collision=remove();
  collision.payload.stockMovement.id=add.payload.stockMovement.id;
  await assert.rejects(rpc("remove_session_item",collision),/duplicate key/);
  assert.equal((await sql("select quantity::int q from session_items"))[0].q,3);
  const requests=[remove(),remove()];
  const results=await Promise.allSettled(requests.map((cmd,i)=>rpc("remove_session_item",cmd,i?peer:db)));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1,JSON.stringify(results));
  assert.match(results.find(r=>r.status==="rejected").reason.message,/changed/);
  assert.equal((await rpc("remove_session_item",requests[results.findIndex(r=>r.status==="fulfilled")])).idempotent,true);
  const ledger=async()=> (await sql("select sum(quantity)::int net,count(*)::int n from stock_movements"))[0];
  assert.deepEqual(await ledger(),{net:-20,n:2});
  assert.equal((await sql("select count(*)::int n from audit_logs"))[0].n,2);
  assert.equal((await sql("select count(*)::int n from operational_events where event_type='remove_session_item'"))[0].n,1);
  assert.deepEqual((await sql(`select quantity::int q,(i.raw_data->>'quantity')::numeric::int snap,
    (s.raw_data#>>'{items,0,quantity}')::numeric::int parent from session_items i join sessions s on i.session_id=s.id`))[0],{q:2,snap:2,parent:2});
  const food = (l) => command("addCustomerTabItem",{customerTabId:"food",line:l,quantityDelta:1,auditLog:audit()});
  const first=line();
  await rpc("add_customer_tab_item",food(first));
  await assert.rejects(rpc("add_customer_tab_item",food(line())),/enough/);
  await rpc("remove_session_item",command("removeSessionItem",{sessionId:"game",sessionItemId:item.id,stockMovement:movement(30),auditLog:audit()}));
  assert.deepEqual(await ledger(),{net:0,n:3});
  const more=food(line());
  Object.assign(more.payload,{expectedQuantity:1,expectedLineId:first.id});
  await rpc("add_customer_tab_item",more);
  assert.equal((await rpc("add_customer_tab_item",more)).idempotent,true);
  await assert.rejects(rpc("add_customer_tab_item",{...more,mutation_id:uuid()}),/changed/);
  await rpc("add_customer_tab_item",food({...line(),unitPrice:90}));
  assert.deepEqual(await sql("select quantity::int q,unit_price::int price from customer_tab_items order by price"),[{q:2,price:80},{q:1,price:90}]);
  const update=()=>command("updateCustomerTabItemQuantity",{customerTabId:"food",lineId:first.id,quantity:1,expectedQuantity:2});
  await sql("update inventory_items set stock_qty=0");
  await rpc("update_customer_tab_item_quantity",update());
  await assert.rejects(rpc("update_customer_tab_item_quantity",update(),peer),/changed/);
  await assert.rejects(rpc("remove_customer_tab_item",command("removeCustomerTabItem",{customerTabId:"food",lineId:first.id,expectedQuantity:2})),/changed/);
  console.log("Passed PostgreSQL owner, competing decrements, retry, pack ledger, older till, availability, price separation and stale tab checks");
} finally {
  await db.close();
}

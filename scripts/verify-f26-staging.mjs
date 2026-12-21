// Staging only. Each phase runs once per fresh fixture, with independent Chrome contexts.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { env, url, login } from "./f131-actors.mjs";
import { STAGING_APP_URL, assertStagingBaseUrl } from "./playwright-staging-env.mjs";
assertStagingBaseUrl(env.E2E_BASE_URL);
const [run,phase]=process.argv.slice(3);
assert.match(run,/^F26[0-9]{8}$/);
const org="org-primary", station="8 Ball Pool", guest="QA "+run, food=guest+" Food";
const qa="Codex Save Test 20260511102817 Edited", mag="Maggie";
const qaId="inventory-5f6d8326-d071-420f-95b1-fbdd2d50a002", magId="inventory-795722c4-7f53-4ff4-a486-5315d535863a";
const {client}=await login("B");
const rows=async(table,fields,key,value)=>{
  const {data,error}=await client.from(table).select(fields).eq("organization_id",org).eq(key,value);
  if(error) throw Error(table+" "+error.code);
  return data;
};
const sources=async()=>[...await rows("sessions","id,status","customer_name",guest),...await rows("customer_tabs","id,status","customer_name",food)];
const allowed=new Set((await sources()).map(x=>x.id));
const browser=await chromium.launch({channel:"chrome"});
const btn=(p,name)=>p.getByRole("button",{name,exact:true});
const card=(p,name)=>p.locator(".pos-card").filter({hasText:name});
const lines=p=>p.locator(".pos-lines");
const log=(...msg)=>console.log(new Date().toISOString().slice(11,23),...msg);
const menu=(p,name)=>p.locator(".pos-products button").filter({has:p.getByText(name,{exact:true})});
const sync=async p=>await expect.poll(()=>p.evaluate(()=>JSON.parse(localStorage.getItem("game-parlour-management-system/pending-operations/v1")||"[]").length),{timeout:25000}).toBe(0);
const scope=new Map();
let dropped, barrier, commands=[];
async function till(label,role="B"){
 const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:phase==="receipts"?"allow":"block"});
 scope.set(page,label);
 page.setDefaultTimeout(20000);
 page.on("pageerror",e=>log(label,"page error",e.name,e.message.slice(0,180),e.stack?.slice(0,250)));
 page.on("dialog",async d=>{log(label,d.type(),d.message().slice(0,75));await d.accept()});
 await page.route("**/*", async r=>{
  const req=r.request(),u=new URL(req.url());
  if(u.origin===new URL(STAGING_APP_URL).origin && req.method()==="GET")return r.continue();
  if(u.origin!==url)return r.abort();
  if(["GET","HEAD","OPTIONS"].includes(req.method())||["/auth/v1/token","/functions/v1/resolve-login-email"].includes(u.pathname)||/^\/rest\/v1\/rpc\/(get_|read_|current_user_)/.test(u.pathname))return r.continue();
  const fn=u.pathname.split("/").pop(), cmd=req.postDataJSON()?.payload,body=cmd?.payload;
  const id=cmd?.entity_id;
  const create=(fn==="start_session" && body?.session?.customerName===guest && body.session.stationId==="station-pool-8")||
    (fn==="open_customer_tab" && body?.tab?.customerName===food);
  if(create && phase==="create" && id)allowed.add(id);
  const item=["add_session_item","remove_session_item","add_customer_tab_item","remove_customer_tab_item","update_customer_tab_item_quantity"].includes(fn);
  if(fn==="commit_checkout_bill_v2"){
    const sources=[...body.source_session_ids,...body.source_customer_tab_ids];
    if(phase!=="checkout" || sources.length!==1 || sources[0]!==id || body.bill_updates.length!==1 ||
      body.settlement_expectations.length || body.primary_bill.customerName!==(body.mode==="session"?guest:food) ||
      body.stock_movements.some(m=>m.itemId!==magId))return r.abort();
  }
  if(phase.startsWith("receipts")||cmd?.organization_id!==org || role!=="B" || !allowed.has(id) || !(create||item||fn==="commit_checkout_bill_v2")){
    log(label,"blocked",fn,cmd?.entity_type);return r.abort();
  }
  const entry={label,fn,id,op:cmd.mutation_id};commands.push(entry);
  log(label,fn,id,entry.op);
  if(barrier && item) await barrier();
  if(dropped===true && item){
    dropped=entry;
    const result=await r.fetch({maxRetries:0, maxRedirects:0});
    log("lost response",result.status());
    await page.context().setOffline(true);
    return r.abort("internetdisconnected");
  }
  return r.continue();
 });
 page.on("response",async res=>{
  if(res.url().includes("/rpc/")&&res.status()>=400)log(label,res.url().split("/").pop(),res.status(),(await res.json().catch(()=>({})))?.message?.slice(0,120));
 });
 await sign(page,role);
 return page;
}
async function sign(p,role="B"){
 await p.goto(STAGING_APP_URL);
 assert.ok(await p.locator('script[src*="/assets/index-T3gKnz1F.js"]').count());
 await p.getByLabel("Username").or(btn(p,"POS")).first().waitFor();
 if(await p.getByLabel("Username").isVisible()){
  await p.getByLabel("Username").fill(env["E2E_USER_"+role]);
  await p.getByLabel("Password",{exact:true}).fill(env["E2E_PASSWORD_"+role]);
  await btn(p,"Sign In").click();
 }
 await btn(p,"POS").click({timeout:45000});
 await p.locator(".pos-floor").waitFor({timeout:45000});
 log(scope.get(p),"signed in");
}
async function select(p,game){
 await card(p,game?station:food).click();
 await expect(p.locator(".pos-session-banner")).toContainText(game?guest:food,{timeout:15000});
}
async function check(p,name,q){
 const row=lines(p).locator("p").filter({hasText:name});
 await expect(row).toHaveCount(q?1:0,{timeout:18000});
 if(q)await expect(row).toContainText(name+" × "+q,{timeout:18000});
 await sync(p);
 log(scope.get(p),name,q);
}
async function step(p,name,action,q){
 if(action==="menu"){
  await p.getByLabel("Search POS menu").fill(name);
  await menu(p,name).click();
 }else await btn(p,action+" "+name).click();
 await check(p,name,q);
}
try{
 const a=await till("A");
 if(phase==="create"){
  assert.equal(allowed.size,0);
  await expect(card(a,station)).toContainText("Start game");
  await card(a,station).click();
  const form=a.getByRole("dialog");
  await form.getByLabel("Customer Name",{exact:true}).fill(guest);
  await btn(form,"Start Session").click();
  await expect(a.locator(".pos-session-banner")).toContainText(guest,{timeout:20000});
  await sync(a);
  await btn(a,"← Tables & sessions").click();
  await a.getByRole("button",{name:/New food tab/}).first().click();
  await form.getByLabel("Customer Name").fill(food);
  await btn(form,"Open food tab").click();
  await expect(a.locator(".pos-session-banner")).toContainText(food,{timeout:20000});
  await sync(a);
  log("sources",await sources());
 } else await runChecks(a);
 log("PASS",phase);
}catch(e){
 log("FAIL",e.message.split("\n").slice(0,6).join(" ").slice(0,360),e.stack?.split("\n").filter(x=>x.includes("verify-f26")).slice(0,3));
 for(const [p,label] of scope) log(label,await p.locator(".pos-session-banner,.pos-lines,[role=alert],.modal-header,.sync-status").allTextContents().catch(()=>[]));
 process.exitCode=1;
}finally{await browser.close()}
async function runChecks(a){
 const [game,tab]=await sources();
 assert.equal(allowed.size,2);
 const units=async(g,i)=> (await rows(g?"session_items":"customer_tab_items","inventory_item_id,quantity",g?"session_id":"customer_tab_id",g?game.id:tab.id)).filter(l=>l.inventory_item_id===i).reduce((n,l)=>n+Number(l.quantity),0);
 const count=async i=>Promise.all([units(true,i),units(false,i)]);
 if(phase==="race"){
  const b=await till("B");
  await Promise.all([select(a,true),select(b,false)]);
  assert.deepEqual(await count(qaId),[0,0]);
  await Promise.all([step(a,qa,"menu",1),step(b,qa,"menu",1)]);
  assert.deepEqual(await count(qaId),[1,1]);
  let release;
  const gate=new Promise(resolve=>release=resolve);
  let ready=0;
  barrier=async()=>{if(++ready===2)release();await gate};
  const responses=[a,b].map(p=>p.waitForResponse(r=>r.request().method()==="POST"&&/\/(add_session_item|update_customer_tab_item_quantity)$/.test(r.url())));
  await Promise.all([a,b].map(p=>btn(p,"Increase "+qa).click()));
  const results=await Promise.all(responses);
  barrier=null;
  log("race",results.map(r=>r.status()),await count(qaId));
  assert.equal(ready,2);
  assert.equal(results.filter(r=>r.ok()).length,1);
  assert.match((await results.find(r=>!r.ok()).json()).message,/stock/i);
  const totals=await count(qaId);
  assert.equal(totals[0]+totals[1],3);
  const loser=[a,b][results.findIndex(r=>!r.ok())];
  await expect.poll(()=>loser.evaluate(()=>JSON.parse(localStorage.getItem("game-parlour-management-system/pending-operations/v1")||"[]").map(m=>m.status)),{timeout:15000}).toEqual(["conflict"]);
  await expect(lines(loser)).toContainText(qa+" × 1");
  await btn(loser,"Clear").click();
  await Promise.all([check(a,qa,totals[0]),check(b,qa,totals[1])]);
  return;
 }
 if(["release","cleanup"].includes(phase)){
  const b=await till("B");
  await Promise.all([select(a,true),select(b,false)]);
  const totals=await count(qaId);
  for(const [index,p] of [a,b].entries()){
   for(let q=totals[index];q>0;q--)await step(p,qa,"Decrease",q-1);
  }
  assert.deepEqual(await count(qaId),[0,0]);return;
 }
 if(phase==="reset"){
  const b=await till("B");
  await Promise.all([select(a,true),select(b,false)]);
  assert.deepEqual(await count(magId),[2,1]);
  await step(a,mag,"Decrease",1);
  await Promise.all([step(a,mag,"Decrease",0),step(b,mag,"Decrease",0)]);
  assert.deepEqual(await count(magId),[0,0]);return;
 }
 if(phase==="quantities"){
  const b=await till("B");
  await Promise.all([select(a,true),select(b,false)]);
  assert.deepEqual(await count(magId),[0,0]);
  for(const [action,q] of [["menu",1],["menu",2],["Increase",3],["Decrease",2]]){
    await Promise.all([step(a,mag,action,q),step(b,mag,action,q)]);
    assert.deepEqual(await count(magId),[q,q]);
  }
  return;
 }
 await extra(a,game,tab,count);
}
async function extra(a,game,tab,count){
 if(phase.startsWith("receipts")){
  await btn(a,"Bill Register").click();
  for(const customer of [guest,food]){
   const bills=await rows("bills","bill_number,total","customer_name",customer);
   assert.equal(bills.length,1);
   const bill=bills[0].bill_number;
   const frame=a.locator('iframe[title="Receipt preview for '+bill+'"]');
   if(!await frame.count())await a.getByText(bill,{exact:true}).first().click();
   const preview=frame.contentFrame();
   for(const copy of ["CUSTOMER","VENUE"]){
    const article=preview.locator('article[data-copy="'+copy+'"]');
    await article.waitFor();
    const matches=article.locator("tbody tr").filter({hasText:mag});
    await expect(matches).toHaveCount(1);
    const text=await matches.innerText();
    log(bill,copy,text);
    assert.match(text,/Maggie[\s\S]*2[\s\S]*200[\s\S]*400/);
    await expect(article.locator(".receipt-total")).toContainText(String(bills[0].total));
   }
  }
  return;
 }
 if(phase==="reconnect" || phase==="gameReconnect"){
  const isGame=phase==="gameReconnect";
  const b=await till("B");
  await Promise.all([select(a,isGame),select(b,isGame)]);
  await Promise.all([check(a,mag,2),check(b,mag,2)]);
  dropped=true;
  await btn(a,"Increase "+mag).click();
  await expect.poll(()=>a.evaluate(()=>navigator.onLine),{timeout:12000}).toBe(false);
  await expect.poll(()=>count(magId),{timeout:12000}).toEqual(isGame?[3,2]:[2,3]);
  await check(b,mag,3);
  await step(b,mag,"Decrease",2);
  assert.deepEqual(await count(magId),[2,2]);
  log("offline till lost acknowledgement and peer reversed",dropped.op);
  await a.context().setOffline(false);
  await expect.poll(()=>commands.filter(c=>c.op===dropped.op).length,{timeout:20000}).toBe(2);
  await sync(a);
  await check(a,mag,2);
  assert.deepEqual(await count(magId),[2,2]);
  assert.equal(new Set(commands.filter(c=>c.label==="A").map(c=>c.op)).size,1);
  log("same identity submissions",commands.filter(c=>c.op===dropped.op).length);
  return;
 }
 if(phase==="sameLine"){
  const b=await till("B");
  await Promise.all([select(a,false),select(b,false)]);
  await Promise.all([check(a,mag,2),check(b,mag,2)]);
  let release;
  const gate=new Promise(resolve=>release=resolve);
  let ready=0;
  barrier=async()=>{if(++ready===2)release();await gate};
  const responses=[a,b].map(p=>p.waitForResponse(r=>r.request().method()==="POST"&&r.url().endsWith("/update_customer_tab_item_quantity")));
  await Promise.all([a,b].map(p=>btn(p,"Increase "+mag).click()));
  const results=await Promise.all(responses);
  barrier=null;
  log("competing quantity updates",results.map(r=>r.status()),await count(magId));
  assert.equal(results.filter(r=>r.ok()).length,1);
  assert.match((await results.find(r=>!r.ok()).json()).message,/changed/);
  assert.deepEqual(await count(magId),[2,3]);
  const loser=[a,b][results.findIndex(r=>!r.ok())];
  await btn(loser,"Clear").click();
  await Promise.all([check(a,mag,3),check(b,mag,3)]);
  await step(a,mag,"Decrease",2);
  await check(b,mag,2);
  assert.deepEqual(await count(magId),[2,2]);
  return;
 }
 if(phase==="checkout"){
  const b=await till("B");
  await Promise.all([select(a,true),select(b,false)]);
  await Promise.all([check(a,mag,2),check(b,mag,2)]);
  assert.deepEqual(await count(magId),[2,2]);
  assert.deepEqual(await count(qaId),[0,0]);
  for(const p of [a,b]){
    await btn(p,p===a?"Review & issue bill →":"Close bill").click();
    const method=p.getByRole("combobox",{name:/^Payment Mode/});
    await method.selectOption("cash");
    const response=p.waitForResponse(r=>r.request().method()==="POST"&&r.url().endsWith("/commit_checkout_bill_v2"));
    await btn(p,"Issue Bill").click();
    const result=await response;
    assert.ok(result.ok());
    await p.getByRole("dialog",{name:/Saved bill/}).waitFor({timeout:25000});
    log(scope.get(p),"bill saved");
  }
  log(await sources());
  return;
 }
 throw Error("Unknown phase");
}

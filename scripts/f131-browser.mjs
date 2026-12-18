// Exercise App in independent Chrome contexts. The adapter deliberately controls
// delivery. No Supabase host, production data, or external requests are used.
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import assert from "node:assert/strict";
import { fixture } from "./f17-fixture.mjs";

const flags = Object.fromEntries(["NORMALIZED_BOOTSTRAP","NORMALIZED_LIVE_READS","NORMALIZED_REALTIME",
  "NORMALIZED_CUSTOMER_SEARCH_READS","NORMALIZED_BILL_HISTORY_READS","NORMALIZED_REPORT_READS",
  "INVENTORY_REPORT_READS","RPC_FINANCIAL_WRITES","RPC_OPERATIONAL_WRITES","FINANCIAL_RPC_V2"].map(k=>["VITE_BACKEND_"+k,"true"]));
flags.VITE_BACKEND_TRANSACTION_PROFILE="f13.1";
const server = await createServer({
  envDir:false,
  server:{host:"127.0.0.1",port:4719,strictPort:true},
  plugins:[{ name:"test-only-venue", enforce:"pre", transform(code,id){
    if (id.endsWith("/src/backend.ts")) return code
      .replace("return getSupabase();","return {rpc:window.mockRpc};")
      .replace("return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);","return true;")
      .replace("export async function resolveRemoteSessionProfile()", "export async function resolveRemoteSessionProfile(){return {status:'active', profile:window.actor}} async function unused()");
    if(id.endsWith("/src/dataGateway/featureFlags.ts")) return code.replaceAll("import.meta.env",JSON.stringify(flags));
    if(id.endsWith("/src/dataGateway/index.ts")) return code + `
      import {hydrateAppData as hydrateFixture} from '../storage';
      import {OperationalRpcError as TestTransportError} from './rpcClient';
      Object.assign(defaultRemoteDataGateway,{
        async loadAppDataSnapshot(){
          return {appData:hydrateFixture(await window.readFixture()),version:1,organizationId:"venue",source:"normalized_bootstrap"};
        },
        subscribeToAppData(update){
          window.deliver=async()=>update(await defaultRemoteDataGateway.loadAppDataSnapshot());
          return ()=>{delete window.deliver};
        },
        async commitOperationalMutation(entry){
          const result=await window.submitFixture(entry);
          if(result.readFailed) throw new Error("Readback interrupted");
          if(result.lost) throw new TestTransportError({message:"Lost reply",rpcName:"commit_session_rejection",mutationId:entry.id});
          return result;
        }
      });`;
  }}]
});
const url = 'http://127.0.0.1:4719';
const users = ['A','B','Manager'].map(id=>({id,name:id,username:id,role:id==='Manager'?'manager':'receptionist',active:true}));
const state = structuredClone(fixture);
state.users=users;
const revision=new Date().toISOString();
Object.assign(state.sessions[0],{orderOwnerId:'A',remoteRevision:revision});
Object.assign(state.customerTabs[0],{orderOwnerId:'B',remoteRevision:revision});
const commands=[], receipts=new Map(), errors=[];
let release;
const stalled=new Promise(resolve=>{release=resolve});
let browser;
async function open(actor){
  const context=await browser.newContext({viewport:{width:1366,height:768}});
  await context.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(6500);
  page.on('pageerror',err=>errors.push(err.message));
  page.on('dialog',async d=>{if(d.type()==='alert') errors.push(d.message()); await d.accept('Duplicate')});
  await page.addInitScript(user=>{window.actor=user},actor);
  await page.exposeFunction("readFixture",()=>state);
  await page.exposeFunction("mockRpc",(name,args)=>{
    if(name==="read_order_receipt"){
      const receipt=receipts.get(args.p_id);
      const audit=receipt?.canonicalChange.auditLogs[0];
      return {data:Boolean(audit && audit.userId===actor.id && audit.id===args.p_audit && audit.entityId===args.p_entity)};
    }
    if(name==="transfer_order"){
      const {payload}=args;
      const row=state.sessions.find(row=>row.id===payload.entity_id);
      assert.equal(actor.role,"manager");
      assert.equal(row.remoteRevision,payload.expected_revision);
      row.orderOwnerId=payload.recipient;
      row.remoteRevision=new Date(Date.parse(revision)+1000).toISOString();
      return {data:payload};
    }
    return {error:{message:"No remote service in local fixture"}};
  });
  await page.exposeFunction("submitFixture",async entry=>{
    commands.push(entry);
    if(receipts.has(entry.id)) return receipts.get(entry.id);
    const game=entry.kind==='rejectSession';
    if(game) await stalled;
    const order=game?state.sessions[0]:state.customerTabs[0];
    assert.equal(entry.userId,order.orderOwnerId);
    assert.equal(entry.rejectionRevision,revision);
    Object.assign(order,{status:"closed",closeDisposition:"rejected"});
    state.auditLogs.push(entry.payload.auditLog);
    const result={mutationId:entry.id,organizationId:'venue',canonicalChange:{
      [game?'sessions':'customerTabs']:[order],auditLogs:[entry.payload.auditLog]}};
    receipts.set(entry.id,result);
    return game?{lost:true}:{readFailed:true};
  });
  await page.goto(url);
  await expect(page.locator('.station-card').first()).toBeVisible();
  return page;
}
const card=(page,text)=>page.locator('.station-card').filter({hasText:text});
const reject=target=>target.getByRole('button',{name:'Reject',exact:true});
try{
  await server.listen();
  browser=await chromium.launch({channel:'chrome',headless:true});
  const [a,b,manager]=await Promise.all(users.map(open));
  await expect(reject(card(b,'Pool 03'))).toBeDisabled();
  await a.context().setOffline(true);
  await expect(a.getByText("Internet connection lost. Reconnect before making changes.",{exact:true})).toBeVisible();
  await a.context().setOffline(false);
  await expect(a.getByText("Internet connection lost. Reconnect before making changes.",{exact:true})).not.toBeVisible();
  await expect(reject(card(manager,'Pool 03'))).toBeEnabled();
  await expect(reject(card(a,'Sara'))).toBeDisabled();
  await reject(card(a,'Pool 03')).click();
  await expect(card(a,'Pool 03')).toContainText("Confirming rejection");
  await card(a,'Pool 02').getByRole("button",{name:"Start"}).click();
  await expect(a.getByRole("dialog")).toBeVisible();
  await a.getByRole("dialog").getByRole("button",{name:"Cancel",exact:true}).click();
  await reject(card(b,'Sara')).click();
  await expect(card(b,'Sara')).toHaveCount(0);
  assert.equal(state.sessions[0].status,"active");
  release();
  await expect(card(a,'Pool 03').getByRole("button",{name:"Start"})).toBeEnabled();
  await Promise.all([b,manager].map(page=>page.evaluate(()=>window.deliver())));
  await expect(card(b,'Pool 03')).toContainText("Available");
  await expect(card(manager,'Sara')).toHaveCount(0);
  const attempts=commands.filter(c=>c.kind==='rejectSession');
  assert.equal(attempts.length,2);assert.equal(attempts[0].id,attempts[1].id);
  assert.equal(receipts.size,2);assert.equal(state.auditLogs.filter(l=>l.action.endsWith('_rejected')).length,2);
  await b.reload();
  await expect(card(b,'Pool 03')).toContainText("Available");
  state.sessions.push({...state.sessions[0],id:"restart",orderOwnerId:"A",status:"active",closeDisposition:undefined});
  await Promise.all([a,b,manager].map(page=>page.evaluate(()=>window.deliver())));
  await expect(reject(card(a,'Pool 03'))).toBeEnabled();
  await manager.getByText("Transfer a game or food tab").click();
  await manager.getByLabel("Order and current owner").selectOption("session/restart");
  await manager.getByLabel("Transfer to",{exact:false}).selectOption("B");
  state.sessions.at(-1).remoteRevision=new Date(Date.parse(revision)+500).toISOString();
  await manager.evaluate(()=>window.deliver());
  await expect(manager.getByRole("button",{name:"Transfer including linked games"})).toBeDisabled();
  await manager.getByLabel("Order and current owner").selectOption("");
  await manager.getByLabel("Order and current owner").selectOption("session/restart");
  await manager.getByLabel("Transfer to",{exact:false}).selectOption("B");
  await manager.getByRole("button",{name:"Transfer including linked games"}).click();
  await expect(manager.getByText("Transfer confirmed.")).toBeVisible();
  await Promise.all([a,b].map(page=>page.evaluate(()=>window.deliver())));
  await expect(reject(card(a,'Pool 03'))).toBeDisabled();
  await expect(reject(card(b,'Pool 03'))).toBeEnabled();
  await a.getByRole("button",{name:"POS",exact:true}).click();
  await expect(a.locator(".pos-card").filter({hasText:"Pool 03"})).toContainText("Owned by B");
  assert.deepEqual(errors,[]);
  console.log("PASS independent receptionists and manager, delayed game, unrelated table, food rejection, lost reply, recovery and observer refresh");
} catch(e) { console.error(errors);throw e; }
finally {release();await browser?.close();await server.close();}

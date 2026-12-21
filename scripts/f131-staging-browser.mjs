import { chromium, webkit, expect } from "@playwright/test";
import { createServer } from "vite";
import assert from "node:assert/strict";
import {STAGING_PROJECT_REF,STAGING_APP_URL} from "./playwright-staging-env.mjs";

// Pin the test venue on the organization's discovery read. All data and
// commands go to the real staging backend. Abort any unscoped order write.
export async function checkScreens({users,org,config,url,prepare}){
  const flags=Object.fromEntries(["NORMALIZED_BOOTSTRAP","NORMALIZED_LIVE_READS","NORMALIZED_REALTIME",
    "NORMALIZED_CUSTOMER_SEARCH_READS","NORMALIZED_BILL_HISTORY_READS","NORMALIZED_REPORT_READS",
    "INVENTORY_REPORT_READS","RPC_FINANCIAL_WRITES","RPC_OPERATIONAL_WRITES","FINANCIAL_RPC_V2"].map(k=>["VITE_BACKEND_"+k,"true"]));
  Object.assign(flags,{VITE_BACKEND_TRANSACTION_PROFILE:"f13.1",VITE_SUPABASE_URL:url,VITE_SUPABASE_ANON_KEY:config.VITE_SUPABASE_ANON_KEY});
  const instant=async(page,test,label,epoch)=>{
    const tick=await page.evaluate(({test})=>new Promise(resolve=>{
      const check=()=>{
        const station=[...document.querySelectorAll(".station-card")].find(el=>el.textContent.includes("QA Floor"));
        const button=name=>[...station?.querySelectorAll("button")??[]].find(el=>el.textContent.trim()===name);
        const observed=test==="free"?button("Start")?.disabled===false:
          test==="cleared"?![...document.querySelectorAll(".pos-card small")].some(el=>el.textContent.trim()==="Food tab"):
          test==="pos"?[...document.querySelectorAll(".pos-free")].some(el=>el.textContent.includes("QA Floor")):
          test==="confirmed"?document.body.textContent.includes("Transfer confirmed."):
          button("Reject")?.disabled===(test==="disabled");
        if(observed){watch.disconnect();resolve(Date.now());}
      };
      const watch=new MutationObserver(check);
      watch.observe(document.body,{childList:true,attributes:true,subtree:true,characterData:true});
      check();
      setTimeout(()=>{watch.disconnect();resolve(null);},12000);
    }),{test});
    assert.ok(tick,label);
    console.log(label,tick-epoch,"ms");
  };
  const hosted=process.argv[7]==="hosted";
  const origin=hosted?new URL(STAGING_APP_URL).origin:"http://127.0.0.1:4722";
  const server=hosted?null:await createServer({envDir:false,server:{host:"127.0.0.1",port:4722,strictPort:true},
    define:Object.fromEntries(Object.entries(flags).map(([k,v])=>["import.meta.env."+k,JSON.stringify(v)])),
    plugins:[{name:"staging-flags",enforce:"pre",transform(code,id){
      if(id.endsWith("/src/dataGateway/featureFlags.ts"))return code.replaceAll("import.meta.env",JSON.stringify(flags));
    }}]});
  let browser,apple;
  const acceptance=process.argv[5]==="accept";
  const pendingKey="game-parlour-management-system/pending-operations/v1";
  let refreshes=0;
  const six=process.argv[5]==="six", faults=new Set(), probes=[];
  const partial=process.argv[6]==="partial";
  const outage=process.argv[6]==="outage" || partial;
  const deniedLookup=new Set();
  let lookups=0, mark=0;
  const reload=process.argv[6]==="reload";
  let acknowledge;
  const saved=new Promise(resolve=>{acknowledge=resolve;});
  const recovery=process.argv[6]==="recover";
  const attempts=[],blocked=[],errors=[];
  let receipts=0,misses=0,dropped=0;let metadata=0;
  const card=p=>p.locator(".station-card").filter({hasText:"QA Floor"});
  const start=p=>card(p).getByRole("button",{name:"Start",exact:true});
  const reject=p=>card(p).getByRole("button",{name:"Reject",exact:true});
  async function open(who,index){
    let drop=index===0?(recovery?2:process.argv[6]==="interrupt"?1:0):0;
    const context=await (six && [3,5].includes(index)?apple:browser).newContext({viewport:{width:1366,height:768}});
    const {data:{session}}=await who.client.auth.getSession();
    await context.addInitScript(({origin,k,session})=>{if(location.origin===origin)localStorage.setItem(k,JSON.stringify(session));},
      {origin,k:"sb-"+STAGING_PROJECT_REF+"-auth-token",session});
    const p=await context.newPage();
    if(acceptance){
      await context.addInitScript(({origin,key,actor,other})=>{
        if(location.origin!==origin || localStorage.getItem(key))return;
        const old={kind:"rejectSession",status:"pending",entityType:"session",entityId:"earlier",label:"Earlier rejection",payload:{sessionId:"earlier"}};
        localStorage.setItem(key,JSON.stringify([{...old,id:"earlier-command",userId:actor},
          {...old,id:"other-command",userId:other,label:"Other QA cashier"}]));
      },{origin,key:pendingKey,actor:users[0].id,other:users[2].id});
    }
    if((acceptance && index===1) || ((recovery || process.argv[6]==="interrupt") && index===2) || (six && ((process.argv[6]==="settle" && index===1) || (process.argv[6]==="fallback" && index===4) || (outage && [1,4].includes(index)))))
      await p.routeWebSocket("**/realtime/v1/websocket**",ws=>{misses++;ws.close()});
    p.on("websocket",ws=>ws.on("framereceived",({payload})=>{
      if(!six && typeof payload==="string" && payload.includes("postgres_changes") && payload.includes(org))console.log("QA live event",index);
    }));
    p.on("console",message=>{
      if(message.type()==="error")console.log("Browser error",message.text().includes("127.0.0.1:18765")?"printer helper":message.text().split("?")[0].slice(0,95));
    });
    if(acceptance)p.on("requestfailed",r=>console.log("Interrupted read",index,r.method(),new URL(r.url()).pathname));
    p.on("pageerror",e=>{
      console.log("Web error",e.message.includes("127.0.0.1:18765")?"printer helper":e.message.split("?")[0].slice(0,80));
      const http=(e.message+" "+e.name).match(/https?:\/\/[^? #]+/);
      if(http)console.log("Fetch failure",new URL(http[0]).pathname);
      errors.push(e.name);
    });
    p.on("dialog",async d=>{if(d.type()==="alert")errors.push("alert");await d.accept("QA duplicate")});
    await p.route("**/*",async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin===origin)return route.continue();
      if(u.origin==="http://127.0.0.1:18765" && u.pathname==="/status"){
        console.log("Simulating unavailable printer");
        return route.fulfill({status:200,headers:{"access-control-allow-origin":origin},json:{ready:false}});
      }
      if(u.origin!==url){console.log("Denied external endpoint",u.pathname);return route.abort();}
      if(acceptance && index===1 && u.pathname.endsWith("/organization_members") && req.method()==="GET")refreshes++;
      if(u.pathname.endsWith("/organizations")){u.searchParams.set("id","eq."+org);return route.continue({url:u.href});}
      if(u.pathname.endsWith("/app_state")){if(req.method()==="GET" && u.searchParams.get("select")==="id,version,updated_at"){metadata++;return route.continue();}
        blocked.push("app_state");return route.abort();}
      if(req.method()==="POST" && u.pathname.startsWith("/rest/")){
        const args=req.postDataJSON();
        if(u.pathname.endsWith("/read_order_receipt"))receipts++;
        if(u.pathname.endsWith("/commit_session_rejection"))attempts.push(args.payload.mutation_id);
        if(six && u.pathname.endsWith("/commit_checkout_bill_v2")){
          const items=args.payload.payload.primary_bill.lines.filter(l=>l.inventoryItemId);
          console.log("Submitted item quantities",index,items.map(l=>[l.inventoryItemId,l.quantity]));
        }
        if((args.payload?.organization_id??args.p_org??args.organization_id)!==org){
          blocked.push(u.pathname);return route.abort();
        }
      }
      if(acceptance && req.method()==="POST" && u.pathname.includes("/rpc/") && !/\/(read_|get_)/.test(u.pathname)){
        blocked.push(u.pathname);return route.abort();
      }
      if(six && req.method()==="POST"){
        const op=u.pathname.split("/").pop();
        if(op==="read_pos_versions")probes.push(Date.now());
        if(op==="get_financial_mutation_result"){
          lookups++;
          if(outage && !deniedLookup.has(index)){deniedLookup.add(index);return route.abort("failed");}
        }
        if(((index===0 && op==="commit_checkout_bill_v2") || (index===2 && op==="commit_financial_adjustment_v2")) && !faults.has(op)){
          const result=await route.fetch();
          if(!result.ok())console.log("Failed QA command",(await result.json()).message?.slice(0,220));
          if(result.ok()){faults.add(op);console.log("Dropped",op);return route.abort("failed");}
          return route.fulfill({response:result});
        }
      }
      if(reload && index===0 && attempts.length===1 && u.pathname.endsWith("/commit_session_rejection")){
        const result=await route.fetch();
        if(result.ok()){
          acknowledge();
          await p.waitForEvent("framenavigated",{timeout:12000}).catch(()=>{});
          return route.abort().catch(()=>{});
        }
        return route.fulfill({response:result});
      }
      if(drop && u.pathname.endsWith("/commit_session_rejection")){
        drop--;
        const result=await route.fetch();
        if(result.ok()){dropped++;console.log("Dropped successful rejection response");return route.abort("failed");}
        return route.fulfill({response:result});
      }
      return route.continue();
    });
    p.on("response",r=>{if(r.status()>=400 || r.url().includes("/rpc/") && !r.url().includes("read_pos_versions"))console.log(r.status(),new URL(r.url()).pathname)});
    if(six)p.on("response",r=>{
      if(!mark || r.request().method()==="OPTIONS")return;
      const path=new URL(r.url()).pathname.split("/").pop();
      if((index===4 && ["read_pos_versions","customer_tabs","sessions","bills","audit_logs"].includes(path)) || path.startsWith("commit_"))
        console.log(index,path,Date.now()-mark);
    });
    await p.goto(origin);
    await card(p).waitFor({timeout:30000}).catch(async e=>{
      console.log("station cards",await p.locator(".station-card").count(),await p.locator("h1").allTextContents());throw e;
    });
    return p;
  }
  try{
    await server?.listen();
    browser=process.argv[8]==="webkit"?await webkit.launch({headless:true}):await chromium.launch({channel:"chrome",headless:true});
    if(six)apple=await webkit.launch({headless:true});
    const pages=await Promise.all(users.map(open));
    let owner=pages[0];
    if(acceptance){
      const [cashier,manager,second]=pages;
      const checkQueue=async()=>{
        for(const [i,page] of pages.entries()){
          const rows=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),pendingKey);
          assert.equal(rows.length,2);
          assert.ok(rows.every(r=>r.requiresReview && r.status==="failed" && !r.optimistic));
          await expect(page.getByText("Earlier rejection · Review required",{exact:true})).toHaveCount(i===0?1:0);
          await expect(page.getByText("Other QA cashier · Review required",{exact:true})).toHaveCount(i===2?1:0);
        }
      };
      await checkQueue();
      // Exercise a routine refresh after subscription as well as the immediate startup case.
      if(process.argv[6]==="ready")await cashier.waitForResponse(r=>r.url().endsWith("/read_pos_versions") && r.ok(),{timeout:10000});
      console.log("Reloading cashier",process.argv[6]);
      await cashier.reload();await card(cashier).waitFor();
      await checkQueue();
      console.log("PASS legacy queue preserved and isolated after reload");
      const button=(p,name)=>p.getByRole("button",{name,exact:true});
      if(process.argv[6]==="startup"){
        await cashier.waitForResponse(r=>r.url().endsWith("/read_pos_versions") && r.ok(),{timeout:10000});
        await expect(start(cashier)).toBeEnabled();
        await button(cashier,"Bill Register").click();
        await expect(cashier.locator(".bill-status-badge.issued").first()).toBeVisible();
        console.log("PASS resumed floor and register after immediate reload");
        assert.deepEqual(attempts,[]);assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
        return;
      }
      await button(manager,"Inventory").click();
      const cell=manager.locator(".inventory-table-wrap tbody tr").filter({hasText:"Water"}).locator("td").nth(4);
      const before=await prepare("stock");
      await expect(cell).toHaveText(String(before));
      await manager.evaluate(()=>Object.defineProperty(document,"hidden",{configurable:true,value:true}));
      await manager.waitForTimeout(2200);
      const count=refreshes;
      const sales=await prepare("rotate");
      await expect(cell).toHaveText(String(before));
      const t=Date.now();
      await manager.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event("visibilitychange"));});
      await expect(cell).toHaveText(String(before+14),{timeout:15000});
      console.log("Stock rebuilt after missing 17 changes by",Date.now()-t,"ms");
      assert.ok(misses && refreshes>count);
      for(const p of [cashier,second])await expect(start(p)).toBeEnabled({timeout:10000});
      await button(manager,"Bill Register").click();
      for(const number of sales)await expect(manager.getByRole("row").filter({hasText:number})).toHaveCount(1);
      await checkQueue();
      assert.deepEqual(attempts,[]);assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);
      console.log("PASS normalized recovery, three bills, both tills free and no old submissions");
      return;
    }
    if(six){
      const [b,m,a,c,o,d]=pages;
      for(const p of pages)p.setDefaultTimeout(9000);
      const button=(p,name)=>p.getByRole("button",{name,exact:true});
      const mode=process.argv[6];
      async function recover(p,index){
        await expect.poll(()=>deniedLookup.has(index),{timeout:9000}).toBe(true);
        const stored=()=>p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("gp/financial-recovery/v1/")).length);
        assert.equal(await stored(),1);
        await p.reload();
        await p.getByText(/Server confirmed .*Check Bill Register/).first().waitFor({state:"attached",timeout:18000});
        assert.equal(await stored(),0);
        if(partial && index===0)await expect(p.locator("html")).toHaveAttribute("data-theme","ocean");
        console.log("Recovered after reload",index);
      }
      if(mode==="linked"){
        await button(b,"POS").click();
        await b.locator(".pos-card").filter({has:b.getByText("Food tab",{exact:true})}).click();
        await button(b,"Close bill").click();
        await button(b,"Issue Bill").click();
        await b.getByRole("dialog",{name:/Saved bill/}).waitFor();
      }else if(mode!=="settle"){
        if(partial){
          await b.locator(".sidebar-appearance select").selectOption("ocean");
          await expect(b.locator("html")).toHaveAttribute("data-theme","ocean");
          await expect(o.locator("html")).toHaveAttribute("data-theme","brand");
        }
        await prepare();
        for(const p of [o,b,c])await button(p,"POS").click();
        const tab=p=>p.locator(".pos-card").filter({has:p.getByText("Food tab",{exact:true})});
        await tab(b).first().click();
        if(mode==="normal" || mode==="fallback" || outage){
          await c.getByRole("button",{name:/New food tab/}).click();
          const form=c.getByRole("dialog",{name:"New food tab"});
          await form.locator("input").first().fill("QA Guest "+process.argv[4]);
          await button(form,"Open food tab").click();
        }else await tab(c).filter({hasText:"QA Guest"}).click();
        await expect(tab(o)).toHaveCount(2);
        async function order(p,name){
          const line=p.locator(".pos-lines").getByText(name+" × 1",{exact:false}).first();
          const item=p.locator(".pos-products button").filter({has:p.getByText(name,{exact:true})});
          await item.waitFor();
          if(await line.isVisible())return;
          await item.click();await line.waitFor();
        }
        await Promise.all([order(b,"Water"),order(c,"Fries")]);
        await order(b,"Fries");
        await Promise.all([b,c].map(async p=>{
          const started=Date.now();
          await button(p,"Close bill").click();
          await button(p,"Issue Bill").waitFor();
          console.log("Order verification and preview",Date.now()-started);
        }));
        await c.getByRole("combobox",{name:"Payment Mode",exact:true}).selectOption("deferred");
        for(const p of [b,c])await expect(button(p,"Issue Bill")).toBeEnabled();
        await expect(reject(a)).toBeEnabled();
        for(const p of [m,d])await expect(reject(p)).toBeVisible();
        const epoch=Date.now();
        mark=epoch;
        async function issue(p){
          await button(p,"Issue Bill").click();
          if(outage && p===b)return recover(p,0);
          await p.getByRole("dialog",{name:/Saved bill/}).waitFor();
          console.log("Saved",p===b?"linked":"deferred",Date.now()-epoch);
        }
        await Promise.all([instant(o,"cleared","POS tabs cleared",epoch),issue(b),issue(c),reject(a).click(),...[a,m,o,d].map((p,i)=>instant(p,p===o?"pos":"free","free "+i,epoch))]);
        await expect(tab(o)).toHaveCount(0,{timeout:20000});
        console.log("Observer both tabs cleared by",Date.now()-epoch);
      }
      const {data}=await users[1].client.from("bills").select("bill_number").eq("organization_id",org).eq("status","pending").single();
      assert.ok(data);
      const observe=mode==="fallback" || outage || mode==="settle";
      const register=o??m;
      const observerRow=observe?register.getByRole("row").filter({hasText:data.bill_number}):null;
      if(observe){
        await button(register,"Bill Register").click();
        if(mode==="settle")await expect(observerRow.locator(".pending-amount")).toContainText("50");
        await observerRow.locator(".bill-status-badge.pending").waitFor();
      }
      await button(a,"Bill Register").click();
      const row=a.getByRole("row").filter({hasText:data.bill_number});
      await button(row,"Settle").click();
      const modal=a.getByRole("dialog");
      if(partial)await modal.getByLabel("Cash Amount").fill("25");
      else await modal.getByRole("button",{name:/Pay Full Amount/}).click();
      const epoch=Date.now();
      const seen=observe?register.evaluate(({number,partial})=>new Promise(resolve=>{
        const check=()=>{
          const row=[...document.querySelectorAll("tr")].find(r=>r.textContent.includes(number));
          if(partial?row?.querySelector(".pending-amount")?.textContent.includes("50"):row?.querySelector(".bill-status-badge.issued")){
            watch.disconnect();resolve(Date.now());
          }
        };
        const watch=new MutationObserver(check);
        watch.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
        check();
        setTimeout(()=>{watch.disconnect();resolve(null);},12000);
      }),{number:data.bill_number,partial}):null;
      await button(modal,"Confirm Settlement").click();
      if(outage)await recover(a,2);
      else await a.getByRole("dialog",{name:/Saved bill/}).waitFor();
      console.log("Settlement",Date.now()-epoch);
      if(observe){
        assert.ok(misses>0);
        const time=await seen;
        assert.ok(time,"Observer register failed to update");
        console.log("Observer register updated",time-epoch);
        if(partial){
          await button(o,"POS").click();
          await button(a,"Bill Register").click();
          await button(row,"Settle").click();
          await modal.getByRole("button",{name:/Pay Full Amount/}).click();
          await button(modal,"Confirm Settlement").click();
          await a.getByRole("dialog",{name:/Saved bill/}).waitFor();
          console.log("Remaining balance settled after partial recovery");
        }
      }
      if(outage){
        assert.equal(deniedLookup.size,2);
        await button(m,"Inventory").click();
        const cell=m.locator(".inventory-table-wrap tbody tr").filter({hasText:"Water"}).locator("td").nth(4);
        const {data:item}=await users[1].client.from("inventory_items").select("stock_qty,catalog_revision").eq("organization_id",org).eq("id","drink").single();
        await expect(cell).toHaveText(String(item.stock_qty));
        const id=process.argv[4]+"-delivery", t=Date.now();
        const payload={organization_id:org,mutation_id:id,mutation_kind:"recordInventoryStockMovement",
          entity_type:"inventory_item",entity_id:"drink",payload:{quantity:2,movement_type:"restock",reason:"Delivery",
          stock_movement_id:id+"-stock",audit_log_id:id+"-audit",expected_catalog_revision:item.catalog_revision}};
        const result=await users[1].client.rpc("commit_inventory_stock_movement",{payload});
        assert.ifError(result.error);
        await expect(cell).toHaveText(String(item.stock_qty+2),{timeout:10000});
        console.log("Missed restock recovered in",Date.now()-t);
      }
      assert.equal(faults.size,mode==="settle"?1:2);assert.ok(lookups>=faults.size);
      assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);
      return;
    }
    if(process.argv[6]==="register"){
      await owner.getByRole("button",{name:"Bill Register",exact:true}).click();
      const receipt=owner.frameLocator(".bill-register-preview-scroll iframe");
      for(const copy of ["CUSTOMER","VENUE"])
        await expect(receipt.locator('article[data-copy="'+copy+'"]')).toContainText("Water",{timeout:8000});
      console.log("Read-only register previews verified");
      return;
    }
    if(process.argv[6]==="food"){
      const name="QA Guest "+process.argv[4];
      const action=(p,name)=>p.getByRole("button",{name,exact:true});
      owner.setDefaultTimeout(10000);
      await action(owner,"POS").click();
      await owner.getByRole("button",{name:/New food tab/}).click();
      const form=owner.getByRole("dialog",{name:"New food tab"});
      await form.locator("input").first().fill(name);
      const opened=Date.now();
      await action(form,"Open food tab").click();
      const water=owner.locator(".pos-products button").filter({has:owner.getByText("Water",{exact:true})});
      await water.waitFor();console.log("Tab to products",Date.now()-opened);
      await water.click();
      await expect(owner.locator(".pos-lines").getByText(/Water × 1/).first()).toBeVisible({timeout:8000});
      await action(owner,"Close bill").click();
      const submit=action(owner,"Issue Bill");
      await expect(submit).toBeEnabled({timeout:9000});
      const issued=Date.now();
      await submit.click();
      await owner.getByRole("dialog",{name:/Saved bill/}).waitFor();
      console.log("Issue to saved bill",Date.now()-issued);
      const notice=owner.getByRole("dialog",{name:/Saved bill/});
      await expect(notice.frameLocator("iframe").locator("article").first()).toContainText("Water");
      await action(notice,"Close").click();
      await action(owner,"Bill Register").click();
      const receipt=owner.frameLocator(".bill-register-preview-scroll iframe");
      for(const copy of ["CUSTOMER","VENUE"])
        await expect(receipt.locator('article[data-copy="'+copy+'"]')).toContainText("Water",{timeout:8000});
      console.log("Both receipt previews verified");
      assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);
      return;
    }
    await prepare();
    await Promise.all(pages.map(p=>expect(reject(p)).toBeVisible({timeout:12000})));
    await expect(reject(owner)).toBeEnabled();
    await expect(reject(pages[2])).toBeDisabled();
    const manager=pages[1];
    await manager.getByRole("button",{name:"POS",exact:true}).click();
    const pos=manager.locator(".pos-card").filter({hasText:"QA Floor"});
    await expect(pos).toBeVisible();await expect(pos).not.toHaveClass(/pos-free/);
    if(process.argv[6]==="transfer"){
      await manager.getByText("Transfer a game or food tab").click();
      await manager.getByLabel("Order and current owner").selectOption({index:1});
      await manager.getByLabel("Transfer to",{exact:false}).selectOption(users[2].id);
      const transferAt=Date.now();
      await Promise.all([instant(manager,"confirmed","transfer manager",transferAt),
        instant(owner,"disabled","previous owner",transferAt),instant(pages[2],"enabled","new owner",transferAt),
        manager.getByRole("button",{name:"Transfer including linked games"}).click()]);
      owner=pages[2];
    }
    const t=Date.now();
    const observations=pages.map((p,i)=>reload && i===0 ? (async()=>{
      await Promise.race([saved,new Promise((_,fail)=>setTimeout(()=>fail(Error("No successful commit")),12000))]);
      await owner.reload();
      await expect(start(owner)).toBeEnabled({timeout:18000});
      console.log("Confirmed free after full page reload",Date.now()-t,"ms");
    })():instant(p,i===1?"pos":"free","reusable screen "+i,t));
    await Promise.all([reject(owner).click(),...observations]);
    await owner.waitForFunction(()=>JSON.parse(localStorage.getItem("game-parlour-management-system/pending-operations/v1")??"[]").length===0,null,{timeout:15000});
    assert.equal(new Set(attempts).size,1);
    if(reload)assert.ok(attempts.length>1 || receipts>0);
    if(recovery){assert.equal(dropped,2);assert.ok(receipts>0);assert.ok(misses>0);}
    assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);
    console.log("PASS actual staging screens");
  }finally{console.log({blocked,errors,metadata,receipts,dropped,misses,requests:attempts.length});if(six)console.log({lookups,probes:probes.length,span:probes.at(-1)-probes[0]});await apple?.close();await browser?.close();await server?.close();}
}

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
  let browser;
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
    const context=await browser.newContext({viewport:{width:1366,height:768}});
    const {data:{session}}=await who.client.auth.getSession();
    await context.addInitScript(({origin,k,session})=>{if(location.origin===origin)localStorage.setItem(k,JSON.stringify(session));},
      {origin,k:"sb-"+STAGING_PROJECT_REF+"-auth-token",session});
    const p=await context.newPage();
    if((recovery || process.argv[6]==="interrupt") && index===2)
      await p.routeWebSocket("**/realtime/v1/websocket**",ws=>{misses++;ws.close()});
    p.on("websocket",ws=>ws.on("framereceived",({payload})=>{
      if(typeof payload==="string" && payload.includes("postgres_changes") && payload.includes(org))console.log("QA live event",index);
    }));
    p.on("console",message=>{
      if(message.type()==="error")console.log("Browser error",message.text().includes("127.0.0.1:18765")?"printer helper":message.text().split("?")[0].slice(0,95));
    });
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
      if(u.pathname.endsWith("/organizations")){u.searchParams.set("id","eq."+org);return route.continue({url:u.href});}
      if(u.pathname.endsWith("/app_state")){if(req.method()==="GET" && u.searchParams.get("select")==="id,version,updated_at"){metadata++;return route.continue();}
        blocked.push("app_state");return route.abort();}
      if(req.method()==="POST" && u.pathname.startsWith("/rest/")){
        const args=req.postDataJSON();
        if(u.pathname.endsWith("/read_order_receipt"))receipts++;
        if(u.pathname.endsWith("/commit_session_rejection"))attempts.push(args.payload.mutation_id);
        if((args.payload?.organization_id??args.p_org??args.organization_id)!==org){
          blocked.push(u.pathname);return route.abort();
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
    p.on("response",r=>{if(r.status()>=400 || r.url().includes("/rpc/") && !r.url().includes("read_floor_versions"))console.log(r.status(),new URL(r.url()).pathname)});
    await p.goto(origin);
    await card(p).waitFor({timeout:12000}).catch(async e=>{
      console.log("station cards",await p.locator(".station-card").count(),await p.locator("h1").allTextContents());throw e;
    });
    return p;
  }
  try{
    await server?.listen();
    browser=process.argv[8]==="webkit"?await webkit.launch({headless:true}):await chromium.launch({channel:"chrome",headless:true});
    const pages=await Promise.all(users.map(open));
    let owner=pages[0];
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
      await expect(owner.locator(".pos-lines").getByText(/1 × Water/).first()).toBeVisible({timeout:8000});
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
  }finally{console.log({blocked,errors,metadata,receipts,dropped,misses,requests:attempts.length});await browser?.close();await server?.close();}
}

// Real staging login and venue discovery. Never submit a transaction.
import {chromium,webkit,expect} from "@playwright/test";
import {join} from "node:path";
import assert from "node:assert/strict";
import {STAGING_APP_URL, STAGING_PROJECT_REF,parseEnvFile,STAGING_MUTATION_CONFIRMATION} from "./playwright-staging-env.mjs";
const role=parseEnvFile(join(process.argv[2],"test-artifacts/worktrees/lifecycle-v2-role-harness/.env.e2e.roles.local"));
assert.equal(role.E2E_ROLE_ACCOUNT_STATE,"active");
assert.equal(role.E2E_CONFIRM_STAGING_MUTATIONS,STAGING_MUTATION_CONFIRMATION);
async function smoke(engine){
 const browser=await engine.launch(engine===chromium?{channel:"chrome"}:{});
 const denied=[],errors=[];
 try{
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(18000);
  let phase="login";
  const endpoint=s=>s.match(/https?:\/\/[^/]+\/[^? ]+/)?.[0].split("/").pop()?.slice(0,55);
  page.on("pageerror",e=>errors.push([phase,e.name.split(":")[0],endpoint(e.name+" "+e.message)]));
  page.on("requestfailed",r=>console.log("Request failed",phase,endpoint(r.url())));
  await page.route("**/*",async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===new URL(STAGING_APP_URL).origin)return route.continue();
    if(u.origin==="http://127.0.0.1:18765" && u.pathname==="/status")
      return route.fulfill({status:200,headers:{"access-control-allow-origin":new URL(STAGING_APP_URL).origin},json:{ready:false}});
    if(u.origin==="https://"+STAGING_PROJECT_REF+".supabase.co"){
      if(u.pathname.endsWith("/app_state") && u.searchParams.get("select")!=="id,version,updated_at") {denied.push("document");return route.abort();}
      if(["GET","OPTIONS","HEAD"].includes(req.method()) || (req.method()==="POST" &&
        (/^\/rest\/v1\/rpc\/(read_|get_)/.test(u.pathname)||["/auth/v1/token","/functions/v1/resolve-login-email"].includes(u.pathname))))return route.continue();
    }
    denied.push(u.pathname);return route.abort();
  });
  await page.goto(STAGING_APP_URL);
  await page.getByLabel("Username").fill(role.E2E_RECEPTIONIST_USER);
  await page.getByLabel("Password",{exact:true}).fill(role.E2E_RECEPTIONIST_PASSWORD);
  await page.evaluate(()=>{
    const watch=new MutationObserver(()=>{
      if([...document.querySelectorAll("button")].some(el=>el.textContent.trim()==="POS" && !el.disabled && el.getClientRects().length)){
        window.qaPosReady=Date.now();watch.disconnect();
      }
    });
    watch.observe(document.body,{childList:true,subtree:true,attributes:true,characterData:true});
  });
  const time=Date.now();
  if(process.env.F131_TRACE==="yes"){
    const started=new WeakMap();
    page.on("request",r=>started.set(r,Date.now()));
    page.on("requestfinished",r=>{
      const path=new URL(r.url()).pathname.split("/").pop();
      if(started.has(r))console.log(path,started.get(r)-time,Date.now()-started.get(r));
    });
  }
  await page.getByRole("button",{name:"Sign In",exact:true}).click();
  const pos=page.getByRole("button",{name:"POS",exact:true});
  await pos.waitFor();
  const ready=await page.evaluate(()=>window.qaPosReady);
  assert.ok(ready>=time);
  console.log(engine.name(),"login to POS navigation",ready-time);
  await pos.click();
  await page.locator(".pos-floor").waitFor();
  phase="disconnect";
  await page.context().setOffline(true);
  const warning=page.getByText("Internet connection lost. Reconnect before making changes.",{exact:true});
  await expect(warning).toBeVisible();
  if(process.argv[4]!=="brief")await page.waitForTimeout(2100);
  phase="reconnect";
  await page.context().setOffline(false);
  await expect(warning).not.toBeVisible();
  await page.waitForResponse(r=>r.url().endsWith("/read_floor_versions") && r.ok());
  phase="reload";
  await page.reload();
  await pos.waitFor();
  assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
  console.log("PASS hosted login, POS, offline warning, reconnect and reload");
 }finally{console.log({denied,errors});await browser.close();}
}
await smoke(process.argv[3]==="webkit"?webkit:chromium);

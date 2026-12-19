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
  let phase="login", summaryFailures=0, profileFailures=0, retries=0;
  const endpoint=s=>s.match(/https?:\/\/[^/]+\/[^? ]+/)?.[0].split("/").pop()?.slice(0,55);
  page.on("pageerror",e=>errors.push([phase,e.name.split(":")[0],endpoint(e.name+" "+e.message)]));
  page.on("requestfailed",r=>console.log("Request failed",phase,endpoint(r.url())));
  await page.route("**/*",async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===new URL(STAGING_APP_URL).origin)return route.continue();
    if(u.origin==="http://127.0.0.1:18765" && u.pathname==="/status")
      return route.fulfill({status:200,headers:{"access-control-allow-origin":new URL(STAGING_APP_URL).origin},json:{ready:false}});
    if(u.origin==="https://"+STAGING_PROJECT_REF+".supabase.co"){
      if(req.method()==="POST"){
        const fail=()=>route.fulfill({status:500,headers:{"access-control-allow-origin":new URL(STAGING_APP_URL).origin},json:{code:"57014",message:"simulated timeout"}});
        if(u.pathname.endsWith("/load_analytics_summary")&&summaryFailures>0){summaryFailures--;retries++;return fail()}
        if(u.pathname.endsWith("/read_customer_profile_history")&&profileFailures>0){profileFailures--;return fail()}
      }
      if(u.pathname.endsWith("/app_state") && u.searchParams.get("select")!=="id,version,updated_at") {denied.push("document");return route.abort();}
      if(["GET","OPTIONS","HEAD"].includes(req.method()) || (req.method()==="POST" &&
        (/^\/rest\/v1\/rpc\/(read_|get_|load_analytics_summary)/.test(u.pathname)||["/auth/v1/token","/functions/v1/resolve-login-email"].includes(u.pathname))))return route.continue();
    }
    denied.push(u.pathname);return route.abort();
  });
  await page.goto(STAGING_APP_URL,{waitUntil:"domcontentloaded",timeout:60000});
  await page.getByLabel("Username").fill(role.E2E_OBSERVER_ADMIN_USER);
  await page.getByLabel("Password",{exact:true}).fill(role.E2E_OBSERVER_ADMIN_PASSWORD);
  await page.getByRole("button",{name:"Sign In",exact:true}).click();
  const btn=name=>page.getByRole('button',{name,exact:true});
  await btn('POS').waitFor();
  let reads=0;
  page.on('request',r=>{if(r.url().includes('/rest/v1/')&&r.method()!=='OPTIONS')reads++});
  const measure=async (label,action,target)=>{
    phase=label;
    reads=0;
    const t=Date.now();
    await action();
    await target.waitFor({timeout:100000});
    console.log(engine.name(),label,Date.now()-t,reads);
  };
  const ready=page.getByText('Report range is loaded from backend report data.',{exact:true});
  await measure('Analytics',()=>btn('Analytics').click(),ready);
  await measure('Profiles',()=>btn('Customer Profiles').click(),page.getByPlaceholder('Search by name or phone'));
  const directory=page.locator(".customer-profile-directory .tab-chip");
  const search=page.getByPlaceholder('Search by name or phone');
  const count=await directory.count();
  assert.ok(count>0 && Number(await page.locator(".reports-kpi-grid strong").first().innerText())===count);
  await directory.nth(1).click();
  const selected=await directory.nth(1).locator("strong").innerText();
  await search.fill(selected);
  assert.ok(await directory.count()>0);
  await search.fill("");
  await page.locator("select").filter({has:page.locator("option[value=total_spend]")}).selectOption("total_spend");
  assert.ok(await page.locator('.customer-profile-directory .is-active strong').innerText()===selected);
  summaryFailures=1;
  await measure("recover single timeout",()=>btn("Analytics").click(),ready);
  assert.equal(retries,1);
  for(const range of ["yesterday","last_7_days","this_month","last_month","today"]){
    const selector=page.locator(".report-filter-inline select").first();
    const t=Date.now();
    await selector.selectOption(range);
    await ready.waitFor({timeout:45000});
    await expect(selector).toHaveValue(range);
    console.log(range,Date.now()-t);
  }
  await measure("return Profiles",()=>btn("Customer Profiles").click(),search);
  assert.ok(await page.locator('.customer-profile-directory .is-active strong').innerText()===selected);
  summaryFailures=2;
  await btn("Analytics").click();
  await expect(btn("Retry")).toBeEnabled({timeout:30000});
  assert.equal(retries,3);
  assert.equal(await ready.count(),0);
  await btn("Retry").click();
  await ready.waitFor();
  profileFailures=1;
  await btn("Customer Profiles").click();
  await btn("Retry").waitFor();
  assert.equal(await directory.count(),0);
  await btn("Retry").click();
  await search.waitFor();
  assert.ok(await page.locator('.customer-profile-directory .is-active strong').innerText()===selected);
  await btn("POS").click();
  await page.locator(".pos-floor").waitFor();
  console.log("PASS",count,"profiles, selection, retry and POS");
  assert.deepEqual(denied,[]);assert.deepEqual(errors,[]);
 }finally{console.log({denied,errors});await browser.close()}
}
await smoke(process.argv[3]==='webkit'?webkit:chromium);

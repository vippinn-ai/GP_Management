import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {parseEnvFile,assertStagingBaseUrl,assertStagingSupabaseEnvironment,STAGING_APP_URL} from './playwright-staging-env.mjs';
const roles=parseEnvFile('.env.e2e.roles.local'), run=process.env.F03_RUN_ID;
if(!run || !/^f03-[a-z0-9-]+$/.test(run)||roles.E2E_RUN_ID!=='f03-20261129-repro-01'||roles.E2E_ROLE_ACCOUNT_STATE!=='active')throw Error('Run or QA provenance');
assertStagingBaseUrl(STAGING_APP_URL);assertStagingSupabaseEnvironment(parseEnvFile('.env.staging'),true);
const dir=`test-artifacts/${run}`;if(fs.existsSync(dir))throw Error('Evidence directory exists');fs.mkdirSync(dir);
const dist=path.resolve('test-artifacts/f03-candidate/dist'),receipt=JSON.parse(fs.readFileSync('test-artifacts/f03-candidate/build-receipt.json'));
const evidence={run,started:new Date().toISOString(),build:receipt,requests:[],snapshots:[],checks:[]}; const save=()=>fs.writeFileSync(`${dir}/evidence.json`,JSON.stringify(evidence,null,2));
const browser=await chromium.launch({channel:'chrome',headless:true});let step='login',headers;
const contexts=[],pages=[];
async function synced(p){await expect(p.getByText(/^Synced(?:\s|$)/).first()).toBeVisible({timeout:25000});}
async function login(role){const c=await browser.newContext({baseURL:STAGING_APP_URL,timezoneId:'Asia/Calcutta'});contexts.push(c);await c.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===new URL(STAGING_APP_URL).origin){if(process.env.F03_HOSTED==='true')return r.continue();const f=path.resolve(dist,'.'+(u.pathname==='/'?'/index.html':u.pathname));return f.startsWith(dist+'/')&&fs.existsSync(f)?r.fulfill({path:f}):r.abort();}return u.hostname==='tkbdyzxwwbhkpztgjjxh.supabase.co'?r.continue():r.abort();});const p=await c.newPage();p.setDefaultTimeout(25000);await p.goto('/');const entry=await p.locator('script[type="module"]').getAttribute('src');const bytes=process.env.F03_HOSTED==='true'?await(await p.request.get(entry)).body():fs.readFileSync(path.join(dist,entry));assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),receipt.sha256);await p.getByLabel('Username',{exact:true}).fill(roles[`E2E_${role}_USER`]);await p.getByLabel('Password',{exact:true}).fill(roles[`E2E_${role}_PASSWORD`]);await p.getByRole('button',{name:'Sign In',exact:true}).click();await synced(p);return p;}
let a,b;
const card=(p,station)=>p.locator('article.station-card').filter({has:p.getByRole('heading',{name:station,exact:true})});
const select=(m,label)=>m.getByText(label,{exact:true}).locator('xpath=ancestor::label').locator('select');
async function rows(name){const r=await a.request.get(`https://tkbdyzxwwbhkpztgjjxh.supabase.co/rest/v1/sessions?select=*&customer_name=eq.${encodeURIComponent(name)}`,{headers});assert(r.ok());return await r.json();}
async function snap(label,name){const sessions=await rows(name);evidence.snapshots.push({label,sessions});save();await a.screenshot({path:`${dir}/${label}.png`,fullPage:true});return sessions;}
async function checkout(station){await card(a,station).getByRole('button',{name:'Manage',exact:true}).click();await a.getByRole('dialog',{name:station,exact:true}).getByRole('button',{name:'Proceed to Checkout',exact:true}).click();return a.getByRole('dialog',{name:'Close Session Bill',exact:true});}
try{
 [a,b]=await Promise.all([login('MANAGER'),login('RECEPTIONIST')]);
 a.on('request',r=>{if(r.url().includes('tkbdyzxwwbhkpztgjjxh.supabase.co/rest/v1/'))headers=r.headers();});
 a.on('dialog',async d=>{evidence.checks.push({unexpectedDialog:d.message()});save();await d.dismiss();});
 a.on('response',async r=>{if(r.request().method()==='POST'&&/\/rpc\/(commit_game_hop|hop_session|start_session|pause_session|open_customer_tab|add_customer_tab_item|commit_checkout_bill_v2)$/.test(r.url())){evidence.requests.push({rpc:r.url().split('/').at(-1),status:r.status(),request:r.request().postDataJSON(),body:await r.text()});save();}});
 const cases=process.env.F03_CASES?JSON.parse(process.env.F03_CASES):[
 {id:'lost-gaming',outcome:'lost',destination:'gaming'}, {id:'won-gaming-paused',outcome:'won',destination:'gaming',paused:true},
 {id:'lost-tab',outcome:'lost',destination:'consumables'}, {id:'won-tab',outcome:'won',destination:'consumables'},
 {id:'group',mode:'group',destination:'gaming'}, {id:'nonltp',station:'Playstation',mode:'group',destination:'gaming'}];
 for(const c of cases){const station=c.station||'8 Ball Pool',name=`F03 ${process.env.F03_FIXTURE_RUN || run} ${c.id}`;step=c.id+' start';await a.getByRole('button',{name:'Live Dashboard',exact:true}).click();if(process.env.F03_RESUME_CASE===c.id){await expect(card(a,station)).toContainText(name,{timeout:25000});}else{await expect(card(a,station)).toContainText('Available',{timeout:25000});await card(a,station).getByRole('button',{name:'Start',exact:true}).click();let m=a.getByRole('dialog',{name:'Start New Session',exact:true});await m.getByLabel('Customer Name',{exact:true}).fill(name);if(!c.station)await select(m,'Play Mode').selectOption(c.mode||'solo');await m.getByRole('button',{name:'Start Session',exact:true}).click();await expect(card(a,station)).toContainText(name,{timeout:25000});await synced(a);}
 let m;await a.reload();await synced(a);
 if(c.paused){await card(a,station).getByRole('button',{name:'Manage',exact:true}).click();await a.getByRole('dialog',{name:station,exact:true}).getByRole('button',{name:/Pause Session/}).click();await synced(a);await a.reload();await synced(a);}
 step=c.id+' missing result guard';m=await checkout(station);await m.getByLabel(/Game hop - close station without billing/).check();const before=await snap(c.id+'-before-hop',name);
 if(c.outcome){assert.equal(await select(m,'LTP Result').inputValue(),'');const requestCount=evidence.requests.length;const queue=await a.evaluate(()=>localStorage.getItem('game-parlour-management-system/pending-operations/v1'));await m.getByRole('button',{name:'Save Result & Hop',exact:true}).click();await expect(m.getByText('Select the LTP result before saving it and hopping.',{exact:true})).toBeVisible();assert.deepEqual(await rows(name),before);assert.equal(evidence.requests.length,requestCount);assert.equal(await a.evaluate(()=>localStorage.getItem('game-parlour-management-system/pending-operations/v1')),queue);evidence.checks.push({case:c.id,missingResultNoRequestNoQueueNoSessionChange:true});await select(m,'LTP Result').selectOption(c.outcome);}
 step=c.id+' hop';let hop;
 if(c.lostAck){
  let originalResponse,originalRequest;
  await a.route('**/rest/v1/rpc/commit_game_hop',async route=>{
   if(route.request().method()!=='POST'||originalRequest)return route.continue();
   originalRequest=route.request(); originalResponse=await route.fetch();
   evidence.checks.push({case:c.id,discardedHopResponse:originalResponse.status()});save();await route.abort('failed');
  });
  await m.getByRole('button',{name:'Save Result & Hop',exact:true}).click();
  const retry=a.getByRole('button',{name:'Retry Game Hop',exact:true});
  await expect(retry.or(a.getByRole('dialog',{name:'Continue Customer',exact:true}))).toBeVisible({timeout:30000});
  if(await retry.isVisible())await retry.click();
  await a.getByRole('dialog',{name:'Continue Customer',exact:true}).waitFor();
  assert(originalResponse?.ok());
  hop={ok:()=>originalResponse.ok(),text:()=>originalResponse.text(),json:()=>originalResponse.json(),url:()=>originalRequest.url(),request:()=>originalRequest};
  await a.unroute('**/rest/v1/rpc/commit_game_hop');
  await a.reload();await synced(a);
  if(!(await a.getByRole('dialog',{name:'Continue Customer',exact:true}).isVisible()))await a.getByRole('button',{name:'Continue',exact:true}).click();
  evidence.checks.push({case:c.id,reloadedAfterLostAcknowledgment:true});
 }else{[hop]=await Promise.all([a.waitForResponse(r=>r.url().endsWith('/rpc/commit_game_hop')&&r.request().method()==='POST'),m.getByRole('button',{name:c.outcome?'Save Result & Hop':'Confirm Game Hop',exact:true}).click()]);}
assert(hop.ok(),await hop.text());const hopBody=hop.request().postDataJSON(),hopResult=await hop.json();await a.getByRole('dialog',{name:'Continue Customer',exact:true}).waitFor();await expect(card(b,station)).toContainText('Available',{timeout:25000});const after=await snap(c.id+'-after-hop',name);assert.equal(after[0].ltp_outcome,c.outcome||null);assert.equal(after[0].close_disposition,'hopped');
 const replay=await a.request.post(hop.url(),{headers:await hop.request().allHeaders(),data:hopBody});assert(replay.ok(),await replay.text());assert.equal((await replay.json()).event_id,hopResult.event_id);assert.deepEqual(await rows(name),after);
 if(c.outcome){const altered=structuredClone(hopBody);altered.payload.payload.ltp_outcome=c.outcome==='won'?'lost':'won';const rejected=await a.request.post(hop.url(),{headers:await hop.request().allHeaders(),data:altered});assert(!rejected.ok());assert((await rejected.text()).includes('mutation_identity_mismatch'));assert.deepEqual(await rows(name),after);}
 evidence.checks.push({case:c.id,hopReplaySameEvent:true,changedOutcomeRejected:!!c.outcome});
 step=c.id+' continuation';m=a.getByRole('dialog',{name:'Continue Customer',exact:true});await select(m,'Continue As').selectOption(c.destination);
 if(c.destination==='gaming'){await select(m,'Station').selectOption({label:station});if(!c.station)await select(m,'Play Mode').selectOption(c.multihop?'solo':'group');await m.getByRole('button',{name:'Start Session',exact:true}).click();await expect(card(a,station)).toContainText(name,{timeout:25000});await synced(a);await a.reload();await synced(a);m=await checkout(station);
 if(c.multihop){
  await m.getByLabel(/Game hop - close station without billing/).check();await select(m,'LTP Result').selectOption('won');
  const [second]=await Promise.all([a.waitForResponse(r=>r.url().endsWith('/rpc/commit_game_hop')&&r.request().method()==='POST'),m.getByRole('button',{name:'Save Result & Hop',exact:true}).click()]);assert(second.ok(),await second.text());
  m=a.getByRole('dialog',{name:'Continue Customer',exact:true});await m.waitFor();await select(m,'Station').selectOption({label:station});await select(m,'Play Mode').selectOption('group');await m.getByRole('button',{name:'Start Session',exact:true}).click();await expect(card(a,station)).toContainText(name,{timeout:25000});await synced(a);await a.reload();await synced(a);m=await checkout(station);
  evidence.checks.push({case:c.id,twoWinningSources:true});
 }
}
 else {await m.getByRole('button',{name:'Start Consumables Tab',exact:true}).click();await a.getByRole('heading',{name:'Consumables Catalog',exact:true}).waitFor();await synced(a);await a.getByPlaceholder('Search items...', {exact:true}).fill('Herbal Pot Small');await a.locator('button.catalog-card').filter({has:a.getByText('Herbal Pot Small',{exact:true})}).click();await synced(a);await a.getByRole('button',{name:'Proceed to Checkout',exact:true}).click();m=a.getByRole('dialog',{name:'Finalize Customer Tab Bill',exact:true});}
 await m.getByLabel('Round off final bill to nearest rupee',{exact:true}).uncheck();await snap(c.id+'-before-bill',name);step=c.id+' bill';const [bill]=await Promise.all([a.waitForResponse(r=>r.url().endsWith('/rpc/commit_checkout_bill_v2')&&r.request().method()==='POST'),m.getByRole('button',{name:'Issue Bill',exact:true}).click()]);assert(bill.ok(),await bill.text());const result=await bill.json();await m.waitFor({state:'hidden'});const billed=await snap(c.id+'-billed',name);assert(billed.every(s=>s.close_disposition==='billed'&&s.closed_bill_id));assert.equal(new Set(billed.map(s=>s.closed_bill_id)).size,1);const source=billed.find(s=>s.id===after[0].id);assert.equal(source.ltp_discount_applied,c.outcome==='won');
 const repeat=await a.request.post(bill.url(),{headers:await bill.request().allHeaders(),data:bill.request().postDataJSON()});assert(repeat.ok(),await repeat.text());assert.deepEqual(await rows(name),billed);evidence.checks.push({case:c.id,bill:result,replay:await repeat.json(),singleBill:true});save();await a.getByRole('button',{name:'Live Dashboard',exact:true}).click();await expect(card(a,station)).toContainText('Available',{timeout:25000});await expect(card(b,station)).toContainText('Available',{timeout:25000});
 }
 evidence.result='All requested candidate cases passed';
}catch(e){evidence.error={step,message:e.message};process.exitCode=1;if(a)await a.screenshot({path:`${dir}/failure.png`,fullPage:true});}
finally{evidence.finished=new Date().toISOString();save();await browser.close();console.log(JSON.stringify({result:evidence.result,error:evidence.error,artifact:`${dir}/evidence.json`}));}

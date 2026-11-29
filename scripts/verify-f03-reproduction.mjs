import fs from 'node:fs';
import crypto from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { parseEnvFile, assertStagingBaseUrl, assertStagingSupabaseEnvironment, STAGING_APP_URL } from './playwright-staging-env.mjs';
const run='f03-20261129-repro-01', dir=`test-artifacts/${run}-attempt-03`;
const roles=parseEnvFile('.env.e2e.roles.local');
assertStagingBaseUrl(STAGING_APP_URL); assertStagingSupabaseEnvironment(parseEnvFile('.env.staging'),true);
if(roles.E2E_RUN_ID!==run || roles.E2E_ROLE_ACCOUNT_STATE!=='active') throw Error('QA provenance');
fs.mkdirSync(dir,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
const context=await browser.newContext({baseURL:STAGING_APP_URL,timezoneId:'Asia/Calcutta'});
await context.route('**/*',r=> ['gp-management-staging-pages.breakperfectgaminglounge.workers.dev','tkbdyzxwwbhkpztgjjxh.supabase.co'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
const page=await context.newPage(); page.setDefaultTimeout(25000);
let headers, step='login'; const evidence={run,startedAt:new Date().toISOString(),requests:[],snapshots:[]};
const save=()=>fs.writeFileSync(`${dir}/evidence.json`,JSON.stringify(evidence,null,2));
page.on('request',r=>{if(r.url().includes('tkbdyzxwwbhkpztgjjxh.supabase.co/rest/v1/')) headers=r.headers();});
page.on('dialog',async d=>{evidence.requests.push({dialog:d.message()}); save(); await d.dismiss();});
page.on('response',async r=>{if(r.request().method()==='POST' && /\/rpc\/(start_session|commit_game_hop|commit_checkout_bill_v2)$/.test(r.url())) {const body=await r.text().catch(()=>'<unavailable>'); evidence.requests.push({at:new Date().toISOString(),rpc:r.url().split('/').at(-1),status:r.status(),request:r.request().postDataJSON(),body});save();}});
async function snapshot(label,name){
 const r=await page.request.get(`https://tkbdyzxwwbhkpztgjjxh.supabase.co/rest/v1/sessions?select=*&customer_name=eq.${encodeURIComponent(name)}`,{headers});
 if(!r.ok())throw Error('Readback failed '+r.status());
 evidence.snapshots.push({label,at:new Date().toISOString(),sessions:await r.json()});save();
 await page.screenshot({path:`${dir}/${label}.png`,fullPage:true});
}
const card=()=>page.locator('article.station-card').filter({has:page.getByRole('heading',{name:'8 Ball Pool',exact:true})});
async function checkout(){await card().getByRole('button',{name:'Manage',exact:true}).click(); await page.getByRole('dialog',{name:'8 Ball Pool',exact:true}).getByRole('button',{name:'Proceed to Checkout',exact:true}).click();return page.getByRole('dialog',{name:'Close Session Bill',exact:true});}
try {
 await page.goto('/'); const asset=await page.locator('script[type="module"]').getAttribute('src');
 const bytes=await (await page.request.get(asset)).body();
 evidence.asset={path:asset,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
 if(evidence.asset.sha256!=='d3d2a910bfa185759adc1667df73e57ec3f5b27a1d3d0399d8026cb71023653d')throw Error('Staging build changed');
 await page.getByLabel('Username',{exact:true}).fill(roles.E2E_MANAGER_USER); await page.getByLabel('Password',{exact:true}).fill(roles.E2E_MANAGER_PASSWORD); await page.getByRole('button',{name:'Sign In',exact:true}).click();
 await expect(page.getByText(/^Synced(?:\s|$)/).first()).toBeVisible();
 for(const mode of ['group','solo']) {
  const name=`F03 ${run} ${mode}`; step=mode+' start';
  let modal;
  if(mode==='group'){await expect(card()).toContainText(name);} else {
  await expect(card()).toContainText('Available'); await card().getByRole('button',{name:'Start',exact:true}).click();
  modal=page.getByRole('dialog',{name:'Start New Session',exact:true});
  await modal.getByLabel('Customer Name',{exact:true}).fill(name); await modal.getByText('Play Mode',{exact:true}).locator('xpath=ancestor::label').locator('select').selectOption(mode);
  await modal.getByRole('button',{name:'Start Session',exact:true}).click(); await expect(card()).toContainText(name);
  await expect(page.locator('.sync-detail-card').getByText(/^Synced/)).toBeVisible();
  }
  await page.reload(); await expect(page.getByText(/^Synced(?:\s|$)/).first()).toBeVisible();
  await snapshot(mode+'-before-hop',name); step=mode+' hop'; modal=await checkout();
  if(mode==='solo')evidence.ltpDisplayedDefault=await modal.getByText('LTP Result',{exact:true}).locator('xpath=ancestor::label').locator('select').inputValue();
  await modal.getByLabel(/Game hop - close station without billing/).check();
  const [hop]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/rpc/commit_game_hop')&&r.request().method()==='POST'),modal.getByRole('button',{name:'Confirm Game Hop',exact:true}).click()]);
  if(!hop.ok())throw Error('Hop failed '+await hop.text());
  modal=page.getByRole('dialog',{name:'Continue Customer',exact:true}); await modal.waitFor(); await snapshot(mode+'-after-hop',name);
  await modal.getByText('Station',{exact:true}).locator('xpath=ancestor::label').locator('select').selectOption({label:'8 Ball Pool'});
  await modal.getByText('Play Mode',{exact:true}).locator('xpath=ancestor::label').locator('select').selectOption('group');
  await modal.getByRole('button',{name:'Start Session',exact:true}).click(); await expect(card()).toContainText(name);
  await expect(page.locator('.sync-detail-card').getByText(/^Synced/)).toBeVisible(); await snapshot(mode+'-continuation',name);
  await page.reload(); await expect(page.getByText(/^Synced(?:\s|$)/).first()).toBeVisible();
  step=mode+' checkout'; modal=await checkout();
  const [bill]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/rpc/commit_checkout_bill_v2')&&r.request().method()==='POST'),modal.getByRole('button',{name:'Issue Bill',exact:true}).click()]);
  evidence[mode+'Checkout']={status:bill.status(),body:await bill.text()}; save();
  if(mode==='group'){if(!bill.ok())throw Error('Control checkout failed'); await modal.waitFor({state:'hidden'}); await expect(card()).toContainText('Available');}
  else if(bill.ok() || !(await bill.text()).includes('invalid_ltp_result'))throw Error('Reported failure differs');
  await snapshot(mode+'-after-checkout',name);
 }
 evidence.result='Reproduced unresolved LTP failure with successful group control';
} catch(e) {evidence.error={step,message:e.message}; await page.screenshot({path:`${dir}/failure.png`,fullPage:true}); process.exitCode=1;}
finally {evidence.finishedAt=new Date().toISOString();save(); await browser.close();console.log(JSON.stringify({result:evidence.result,error:evidence.error,artifact:`${dir}/evidence.json`}));}

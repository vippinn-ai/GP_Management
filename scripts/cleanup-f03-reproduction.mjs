import fs from 'node:fs';
import crypto from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { parseEnvFile, assertStagingBaseUrl, assertStagingSupabaseEnvironment, STAGING_APP_URL } from './playwright-staging-env.mjs';
expect.configure({timeout:25000});
const run='f03-20261129-repro-01', dir=`test-artifacts/${run}-cleanup-03`;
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
page.on('dialog',async d=>{evidence.requests.push({dialog:d.message()}); save(); if(d.type()==='prompt' && d.message()==='Enter reason for rejecting this session:') await d.accept('F03 isolated reproduction cleanup; unresolved LTP source retained for separate bill'); else await d.dismiss();});
page.on('response',async r=>{if(r.request().method()==='POST' && /\/rpc\/(commit_session_rejection|commit_checkout_bill_v2)$/.test(r.url())) {const body=await r.text().catch(()=>'<unavailable>'); evidence.requests.push({at:new Date().toISOString(),rpc:r.url().split('/').at(-1),status:r.status(),request:r.request().postDataJSON(),body});save();}});
async function snapshot(label,name){
 const r=await page.request.get(`https://tkbdyzxwwbhkpztgjjxh.supabase.co/rest/v1/sessions?select=*&customer_name=eq.${encodeURIComponent(name)}`,{headers});
 if(!r.ok())throw Error('Readback failed '+r.status());
 evidence.snapshots.push({label,at:new Date().toISOString(),sessions:await r.json()});save();
 await page.screenshot({path:`${dir}/${label}.png`,fullPage:true});
}
const card=()=>page.locator('article.station-card').filter({has:page.getByRole('heading',{name:'8 Ball Pool',exact:true})});
async function checkout(){await card().getByRole('button',{name:'Manage',exact:true}).click(); await page.getByRole('dialog',{name:'8 Ball Pool',exact:true}).getByRole('button',{name:'Proceed to Checkout',exact:true}).click();return page.getByRole('dialog',{name:'Bill Hopped Session',exact:true});}
try {
 await page.goto('/'); const asset=await page.locator('script[type="module"]').getAttribute('src');
 const bytes=await (await page.request.get(asset)).body();
 evidence.asset={path:asset,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
 if(evidence.asset.sha256!=='d3d2a910bfa185759adc1667df73e57ec3f5b27a1d3d0399d8026cb71023653d')throw Error('Staging build changed');
 await page.getByLabel('Username',{exact:true}).fill(roles.E2E_MANAGER_USER); await page.getByLabel('Password',{exact:true}).fill(roles.E2E_MANAGER_PASSWORD); await page.getByRole('button',{name:'Sign In',exact:true}).click();
 await expect(page.getByText(/^Synced(?:\s|$)/).first()).toBeVisible({timeout:25000});
 const name=`F03 ${run} solo`;
 step='verify exact residue'; await snapshot('before-cleanup',name);
 const rows=evidence.snapshots.at(-1).sessions;
 if(rows.length!==2 || rows.find(x=>x.id==='session-d07c8541-c281-4474-8a53-3929b377d8ee')?.close_disposition!=='rejected' || rows.find(x=>x.id==='session-088825bd-35cc-498f-a0f3-82137387ad55')?.close_disposition!=='hopped')throw Error('Unexpected residue');
 step='bill orphan through UI'; await page.getByRole('button',{name:'Continue',exact:true}).click();
 await page.getByRole('dialog',{name:'Continue Customer',exact:true}).getByRole('button',{name:'Bill & Done',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Bill Hopped Session',exact:true});
 await modal.getByText('LTP Result',{exact:true}).locator('xpath=ancestor::label').locator('select').selectOption('lost');
 await modal.getByLabel('Round off final bill to nearest rupee',{exact:true}).uncheck();
 const [bill]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/rpc/commit_checkout_bill_v2')&&r.request().method()==='POST'),modal.getByRole('button',{name:'Issue Bill',exact:true}).click()]);
 if(!bill.ok())throw Error('Cleanup bill failed '+await bill.text());
 await modal.waitFor({state:'hidden'}); await expect(card()).toContainText('Available'); await snapshot('after-cleanup',name);
 evidence.result='Owned successor rejected; source billed through UI with explicit lost result; no backend repair';
} catch(e) {evidence.error={step,message:e.message}; await page.screenshot({path:`${dir}/failure.png`,fullPage:true}); process.exitCode=1;}
finally {evidence.finishedAt=new Date().toISOString();save(); await browser.close();console.log(JSON.stringify({result:evidence.result,error:evidence.error,artifact:`${dir}/evidence.json`}));}

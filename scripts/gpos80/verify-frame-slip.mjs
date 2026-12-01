import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { journal, renderWith, serverFor } from './receipt-helper.mjs';
import { frameHtml, frameDispatcher } from './frame-slip.mjs';
const rows=[{loser:'B <script> & C',minutes:10.25,amount:20.5},{loser:'अजय',minutes:5.5,amount:11}];
test('plain slip contains only three cells per frame, escapes names and rasterizes/cuts',async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try {
  const html=frameHtml(rows);assert.doesNotMatch(html,/<header|<footer|Bill:|COPY|<script>/);assert.match(html,/&lt;script&gt;/);
  const page=await browser.newPage();await page.setContent(html);
  assert.deepEqual(await page.locator('tr').allTextContents(),['B <script> & C10.25 min₹20.50','अजय5.5 min₹11.00']);
  const packet=await renderWith(browser)(html,'frame-job','FRAME_SLIP');assert.ok(packet.length>100);assert.deepEqual([...packet.subarray(-3)],[27,105,10]);
  await assert.rejects(renderWith(browser)(html,'BILL-20261201-001','CUSTOMER'));
 }finally{await browser.close();}
});
test('frame jobs are separately identified, exact replays dispatch once',async()=>{
 const db=journal(':memory:');let count=0;
 const submit=frameDispatcher({db,ready:async()=>true,render:async()=>Buffer.from('x'),spool:async()=>{count++;}});
 await Promise.all([submit('origin',{id:'frame-1',rows}),submit('origin',{id:'frame-1',rows})]);assert.equal(count,1);
 assert.equal(db.prepare('select count(*) n from copies').get().n,0);
 await assert.rejects(submit('origin',{id:'frame-1',rows:[{...rows[0],amount:99}]}),{state:'uncertain'});
 db.close();
});
test('uncertain physical dispatch never retries, unavailable does not claim',async()=>{
 const db=journal(':memory:');let count=0;
 const submit=frameDispatcher({db,ready:async()=>true,render:async()=>Buffer.from('x'),spool:async()=>{count++;throw Error('USB');}});
 await assert.rejects(submit('origin',{id:'f',rows}),{state:'uncertain'});await assert.rejects(submit('origin',{id:'f',rows}),{state:'uncertain'});assert.equal(count,1);
 const unavailable=frameDispatcher({db,ready:async()=>false});await assert.rejects(unavailable('origin',{id:'g',rows}),{state:'unavailable'});
 assert.equal(db.prepare('select count(*) n from frame_slips').get().n,1);db.close();
});
test('rejects extra fields, invalid amounts and empty slips',()=>{
 for(const bad of [[],[{...rows[0],food:'chips'}],[{...rows[0],amount:NaN}],[{...rows[0],minutes:0}]]) assert.throws(()=>frameHtml(bad));
});

test('v2 prints calculated and settle amounts in four labeled columns and cuts',async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try {
  const dual=rows.map((row,i)=>({...row,settleRupees:i===0?21:11}));
  const html=frameHtml(dual,2);const page=await browser.newPage();await page.setContent(html);
  assert.deepEqual(await page.locator('thead th').allTextContents(),['Player','Duration','Calculated','Settle']);
  assert.deepEqual(await page.locator('tbody tr').allTextContents(),['B <script> & C10.25 min₹20.50₹21','अजय5.5 min₹11.00₹11']);
  assert.equal(await page.locator('tfoot tr').textContent(),'Combined15.75 min₹31.50₹32');
  assert.doesNotMatch(html,/<header|<footer|Bill:|COPY|<script>/);
  const packet=await renderWith(browser)(html,'dual-job','FRAME_SLIP_V2');assert.ok(packet.length>100);assert.deepEqual([...packet.subarray(-3)],[27,105,10]);
  await assert.rejects(renderWith(browser)(html,'dual-job','FRAME_SLIP'));
  await assert.rejects(renderWith(browser)(frameHtml(rows),'legacy-job','FRAME_SLIP_V2'));
 }finally{await browser.close();}
});
test('v2 exact replay dispatches once, changed settlement or protocol cannot reuse the claim',async()=>{
 const db=journal(':memory:');let count=0;
 const submit=frameDispatcher({db,ready:async()=>true,render:async()=>Buffer.from('x'),spool:async()=>{count++;}});
 const dual=rows.map((row,i)=>({...row,settleRupees:i===0?21:11}));
 await Promise.all([submit('origin',{id:'dual-1',version:2,rows:dual}),submit('origin',{id:'dual-1',version:2,rows:dual})]);assert.equal(count,1);
 await assert.rejects(submit('origin',{id:'dual-1',version:2,rows:[{...dual[0],amount:19.5,settleRupees:20},dual[1]]}),{state:'uncertain'});
 await assert.rejects(submit('origin',{id:'dual-1',rows}),{state:'uncertain'});
 await submit('origin',{id:'legacy-1',rows});
 await submit('origin',{id:'legacy-1',version:1,rows});assert.equal(count,2);
 assert.equal(db.prepare('select count(*) n from copies').get().n,0);db.close();
});
test('v2 rejects missing, fractional, negative or unsafe settlement values and unknown protocols',async()=>{
 const dual=rows.map((row,i)=>({...row,settleRupees:i===0?21:11}));
 for(const value of [undefined,NaN,Infinity,-1,1.5,Number.MAX_SAFE_INTEGER+1])
  assert.throws(()=>frameHtml([{...dual[0],settleRupees:value}],2));
 for(const bad of [rows,[{...dual[0],amount:0.001}],[{...dual[0],amount:Infinity}],[{...dual[0],extra:'receipt'}]]) assert.throws(()=>frameHtml(bad,2));
 assert.throws(()=>frameHtml(dual,3));
 const db=journal(':memory:');const submit=frameDispatcher({db,ready:async()=>true,render:async()=>Buffer.from('x'),spool:async()=>assert.fail('must not spool')});
 await assert.rejects(submit('origin',{id:'unknown',version:3,rows:dual}),{state:'unsent'});db.close();
});
test('v2 uncertain dispatch retains the claim and never auto-reprints',async()=>{
 const db=journal(':memory:');let count=0;
 const submit=frameDispatcher({db,ready:async()=>true,render:async()=>Buffer.from('x'),spool:async()=>{count++;throw Error('Lost spool response');}});
 const job={id:'dual-uncertain',version:2,rows:rows.map((row,i)=>({...row,settleRupees:i===0?21:11}))};
 await assert.rejects(submit('origin',job),{state:'uncertain'});await assert.rejects(submit('origin',job),{state:'uncertain'});
 assert.equal(count,1);db.close();
});

test('HTTP advertises both versions and acknowledges the dispatched document version',async()=>{
 const db=journal(':memory:');let count=0;
 const submit=frameDispatcher({db,ready:async()=>true,render:async()=>Buffer.from('x'),spool:async()=>{count++;}});
 const origin='https://cashier.example';
 const server=serverFor([origin],{printer:'simulated',ready:async()=>true},async()=>assert.fail('not a bill copy'),submit);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const send=(url,body,token)=>new Promise((resolve,reject)=>{
  const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:url,method:body?'POST':'GET',
   headers:{Host:'127.0.0.1:18765',Origin:origin,...(body?{'Content-Type':'application/json',Authorization:'Bearer '+token}:{})}},res=>{
    let output='';res.on('data',chunk=>output+=chunk);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(output)}));
   });req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });
 try {
  const status=await send('/status');assert.deepEqual(status.body.capabilities,['frame-slip-v1','frame-slip-v2']);
  const token=status.body.token;const dual=rows.map((row,i)=>({...row,settleRupees:i===0?21:11}));
  assert.deepEqual(await send('/frame-slip',{id:'http-v2',version:2,rows:dual},token),{status:200,body:{accepted:true,version:2}});
  assert.deepEqual(await send('/frame-slip',{id:'http-v1',rows},token),{status:200,body:{accepted:true,version:1}});
  const rejected=await send('/frame-slip',{id:'http-unknown',version:3,rows:dual},token);assert.equal(rejected.status,422);assert.equal(rejected.body.state,'unsent');
  assert.equal(count,2);
 } finally {await new Promise(resolve=>server.close(resolve));db.close();}
});


test('v2 Combined footer derives integer-paise and rupee totals from immutable rows',()=>{
 const values=[{loser:'A',minutes:1/3,amount:0.1,settleRupees:0},{loser:'B',minutes:1/3,amount:0.2,settleRupees:0}];
 const before=JSON.stringify(values);const html=frameHtml(values,2);
 assert.match(html,/<tfoot><tr><th>Combined<\/th><td>0.666667 min<\/td><td>₹0.30<\/td><td>₹0<\/td>/);
 assert.equal(JSON.stringify(values),before);
 assert.throws(()=>frameHtml([{...values[0],settleRupees:Number.MAX_SAFE_INTEGER},{...values[1],settleRupees:1}],2));
 assert.doesNotMatch(frameHtml(rows),/Combined/);
});

 test('v2 rejects inconsistent prefix allocations before rendering or claiming',async()=>{
 const db=journal(':memory:');
 const submit=frameDispatcher({db,ready:async()=>assert.fail('must not check printer'),render:async()=>assert.fail('must not render'),spool:async()=>assert.fail('must not spool')});
 for(const rows of [[{loser:'A',minutes:1,amount:10,settleRupees:99}],
  [{loser:'A',minutes:1,amount:20.5,settleRupees:20},{loser:'B',minutes:1,amount:20.5,settleRupees:21}]])
   await assert.rejects(submit('origin',{id:'inconsistent',version:2,rows}),{status:422,state:'unsent'});
 assert.equal(db.prepare('select count(*) n from frame_slips').get().n,0);db.close();
 });

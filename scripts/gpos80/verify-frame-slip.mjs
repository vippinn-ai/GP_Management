import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { journal, renderWith } from './receipt-helper.mjs';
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

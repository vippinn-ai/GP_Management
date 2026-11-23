import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import {EventEmitter} from 'node:events';
import {PROTECTED_GROUPS,createProjectionReadSession,createProtectedReader,reassembleProtectedRuntime,renderProjectedReadRuntime,unwrapProtectedDataDispatch} from './u1-protected-reader.mjs';
import {createObservedBaseline,projectObservedFixture,observedBaselineLogicalBytes} from './u1-observed-state-projection.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const scope={sessionIds:['owned-s'],customerIds:['owned-c'],auditIds:['owned-a'],mutationIds:['owned-m'],customerNames:['synthetic']};
const ctx={snapshot:'1:2:',backend:12,transactionAt:'2026-11-23T00:00:00Z',readOnly:true,isolation:'repeatable read'};
const terminal={exitCode:0,exitObserved:true,failure:null,manualCleanupRequired:false};
const pg=x=>Array.isArray(x)?'['+x.map(pg).join(', ')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort((a,b)=>Buffer.byteLength(a)-Buffer.byteLength(b)||Buffer.compare(Buffer.from(a),Buffer.from(b))).map(k=>JSON.stringify(k)+': '+pg(x[k])).join(', ')+'}':JSON.stringify(x);
const raw=(version=758,sessions=[{id:'outside',n:1},{id:'outside-two',n:2}])=>Buffer.from(pg({id:'primary',version,updated_at:'2026-11-23T00:00:00+00:00',updated_by:null,data:{sessions,customers:[],auditLogs:[],catalog:{unicode:'😀 हिन्दी',n:1}}}));
const identity=c=>({schema:'u1-protected-fragment-v1',kind:'protected',snapshot:c.snapshot,backend:c.backend,transactionAt:c.transactionAt});
const groups=(c=ctx)=>PROTECTED_GROUPS.map((g,i)=>JSON.stringify({...identity(c),part:i+1,payload:{protectedRows:{...Object.fromEntries(g.map(t=>[t,[]])),_unowned:Object.fromEntries(g.map(t=>[t,{count:0,md5:'0'.repeat(32)}]))}}}));
function fullWire(row=raw(),c=ctx){const first='{'+Object.entries({...identity(c),part:0}).map(([k,v])=>JSON.stringify(k)+':'+JSON.stringify(v)).join(',')+',"payload":{"appState":'+row.toString()+',"floor":{"openSessions":0}}}';const chars=[...first],half=Math.ceil(chars.length/2);return Buffer.from([chars.slice(0,half).join(''),chars.slice(half).join('')].map((s,i)=>JSON.stringify({schema:'u1-state-piece-v1',kind:'protected',part:0,piece:i,fromChar:i?half+1:1,chars:[...s].length,totalChars:chars.length,totalBytes:Buffer.byteLength(first),sha256:hash(first),snapshot:c.snapshot,backend:c.backend,transactionAt:c.transactionAt})+'\t'+s).concat(groups(c)).join('\n')+'\n');}
const session=(callback=()=>{})=>createProjectionReadSession({scope,runId:'projection-test',sourceSha256:'a'.repeat(64),assertLogicalBytes:callback});
function projectedWire(evidence,current=raw(759,[{id:'outside',n:1},{id:'owned-s',n:3},{id:'outside-two',n:2}]),c={...ctx,snapshot:'3:4:',backend:13}){const original=raw(),base=createObservedBaseline(original,evidence.binding,scope,{rowSha256:hash(original),rowBytes:original.length,context:ctx});return Buffer.from([JSON.stringify(projectObservedFixture(current,base,c)),JSON.stringify({...identity(c),part:0,payload:{floor:{openSessions:1}}}),...groups(c)].join('\n')+'\n');}
test('first full capture validates all33 then subsequent projection reconstructs complete state and exact evidence',()=>{
 const measured=[],s=session(n=>measured.push(n)),wire=fullWire();assert.ok(s.begin().includes('WITH state_text'));const first=s.acceptWire(wire,terminal),{readEvidence,...state}=first;
 assert.deepEqual(state,JSON.parse(reassembleProtectedRuntime(wire)));assert.equal(readEvidence.mode,'full-baseline');assert.equal(readEvidence.ordinal,1);assert.equal(readEvidence.wireText,wire.toString());assert.ok(s.getRetainedLogicalBytes()>raw().length);
 const next=projectedWire(readEvidence),sql=s.begin();assert.ok(sql.includes('ordered-unowned')&&!sql.includes('WITH state_text'));const second=s.acceptWire(next,terminal);
 assert.equal(second.appState.version,759);assert.equal(second.appState.data.sessions[1].id,'owned-s');assert.equal(second.floor.openSessions,1);assert.equal(Object.keys(second.protectedRows).length,34);assert.equal(second.readEvidence.mode,'observed-projection');assert.equal(second.readEvidence.ordinal,2);assert.equal(second.readEvidence.wireText,next.toString());assert.ok(measured.every(n=>n<=134217728));
});
test('offline replay uses original wires, not caller expected state; complete returned objects agree',()=>{
 const live=session();live.begin();const a=live.acceptWire(fullWire(),terminal);live.begin();const b=live.acceptWire(projectedWire(a.readEvidence),terminal);
 const offline=session();for(const record of [a,b]){offline.begin();assert.deepEqual(offline.acceptWire(Buffer.from(record.readEvidence.wireText),terminal),record);}
});
test('incomplete/mixed full33 first capture never installs baseline and poisons future attempts',()=>{
 for(const change of [lines=>lines.pop(),lines=>{const r=JSON.parse(lines[4]);r.backend++;lines[4]=JSON.stringify(r);},lines=>{const r=JSON.parse(lines[4]);delete r.payload.protectedRows.payments;lines[4]=JSON.stringify(r);}]){const s=session(),before=s.getRetainedLogicalBytes(),lines=fullWire().toString().trimEnd().split('\n');change(lines);s.begin();assert.throws(()=>s.acceptWire(Buffer.from(lines.join('\n')+'\n'),terminal));assert.equal(s.getRetainedLogicalBytes(),before);assert.throws(()=>s.begin());}
});
test('projection snapshot/group, unowned drift, truncation, extra wire and bad terminal reject without fallback',()=>{
 const mutations=[lines=>lines.pop(),lines=>lines.push('{}'),lines=>{const q=JSON.parse(lines[0]);q.context.backend++;lines[0]=JSON.stringify(q);},lines=>{const q=JSON.parse(lines[4]);q.snapshot='7:8:';lines[4]=JSON.stringify(q);},lines=>{const q=JSON.parse(lines[0]);q.fields.find(f=>f.key==='sessions').unownedSha256='0'.repeat(64);lines[0]=JSON.stringify(q);}];
 for(const change of mutations){const s=session();s.begin();const a=s.acceptWire(fullWire(),terminal),lines=projectedWire(a.readEvidence).toString().trimEnd().split('\n');change(lines);s.begin();assert.throws(()=>s.acceptWire(Buffer.from(lines.join('\n')+'\n'),terminal));assert.throws(()=>s.begin());}
 const s=session();s.begin();assert.throws(()=>s.acceptWire(fullWire(),{...terminal,exitCode:3}));assert.throws(()=>s.begin());
});
test('overlap, explicit failure and logical-budget rejection permanently poison session',()=>{
 const a=session();a.begin();assert.throws(()=>a.begin());assert.throws(()=>a.acceptWire(fullWire(),terminal));assert.throws(()=>a.begin());
 const b=session();b.begin();b.fail();assert.throws(()=>b.begin());
 let count=0;const c=session(()=>{if(++count>2)throw Error('logical-budget');});c.begin();assert.throws(()=>c.acceptWire(fullWire(),terminal),/logical-budget/);assert.throws(()=>c.begin());
});
test('projected renderer retains physical guard, original limits and unchanged normalized group statements',()=>{
 const s=session();s.begin();const a=s.acceptWire(fullWire(),terminal);const sql=renderProjectedReadRuntime(scope,a.readEvidence.binding,hash(raw()));
 for(const x of ["statement_timeout='5s'","lock_timeout='1s'",'7623125441096521075','f9bc0aed-b6c4-410f-ba2a-572522d03869',"environment='staging'",'ROLLBACK;'])assert.ok(sql.includes(x));
 const before='\\warn U1_READ_PHASE_V1 data_batch_before\n',after='\\warn U1_READ_PHASE_V1 data_batch_after\n',data=unwrapProtectedDataDispatch(Buffer.from(sql.split(before)[1].split(after)[0])).toString();assert.ok(data.includes("'floor'"));assert.ok(!data.includes('WITH state_text'));
 for(const group of PROTECTED_GROUPS)for(const t of group)assert.ok(data.includes('public.'+t));assert.equal((sql.match(/^\\warn /gm)||[]).length,4);
});
test('binding, scope and baseline accounting are strict and immutable',()=>{
 assert.throws(()=>createProjectionReadSession({scope,runId:'bad space',sourceSha256:'a'.repeat(64),assertLogicalBytes:()=>{}}));assert.throws(()=>createProjectionReadSession({scope,runId:'valid',sourceSha256:'a'.repeat(64)}));
 const s=session();s.begin();const a=s.acceptWire(fullWire(),terminal),bytes=raw(),base=createObservedBaseline(bytes,a.readEvidence.binding,scope,{rowSha256:hash(bytes),rowBytes:bytes.length,context:ctx});assert.ok(observedBaselineLogicalBytes(base)>bytes.length);assert.throws(()=>observedBaselineLogicalBytes({...base}));
});
test('live opt-in reader uses projection after baseline and poisons SQL/synchronous spawn failures with no retry',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'u1-projection-reader-')),executable=path.join(dir,'fake-psql'),cert=path.join(dir,'fake-ca');fs.writeFileSync(executable,'never execute');fs.writeFileSync(cert,'synthetic');const original=cp.spawn;
 try{for(const mode of ['success','sql-timeout','sync-spawn-error','logical-budget']){let calls=0,first=null,budgetCalls=0,kills=0;const sql=[];
  cp.spawn=(_exe,_args,options)=>{calls++;assert.equal(options.env.PGHOST,'db.tkbdyzxwwbhkpztgjjxh.supabase.co');assert.equal(options.env.PGSSLMODE,'verify-full');if(mode==='sync-spawn-error')throw Error('synthetic spawn failed');
   const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();child.kill=()=>{kills++;};
   child.stdin.end=text=>{sql.push(text);queueMicrotask(()=>{if(mode==='sql-timeout'){child.stderr.emit('data',Buffer.from('canceling statement due to statement timeout'));child.emit('close',3);}else{child.stdout.emit('data',first?projectedWire(first.readEvidence):fullWire());child.emit('close',0);}});};return child;
  };syncBuiltinESMExports();const options={executable,executableSha256:hash('never execute'),scope,password:'synthetic',user:'postgres',sslRootCert:cert,projection:{runId:'projection-test',sourceSha256:hash(fs.readFileSync(new URL('./u1-observed-state-projection.mjs',import.meta.url))),assertLogicalBytes:()=>{if(mode==='logical-budget'&&++budgetCalls>2)throw Error('logical-budget');}}};assert.throws(()=>createProtectedReader({...options,projection:{...options.projection,sourceSha256:'0'.repeat(64)}}),/Admitted projection source changed/);assert.equal(calls,0);const read=createProtectedReader(options);
  if(mode==='success'){first=await read();const second=await read();assert.equal(second.appState.version,759);assert.equal(calls,2);assert.ok(sql[0].includes('WITH state_text'));assert.ok(!sql[1].includes('WITH state_text')&&sql[1].includes('ordered-unowned'));assert.ok(read.getRetainedLogicalBytes()>raw().length);}
  else{await assert.rejects(read());await assert.rejects(read());assert.equal(calls,1);if(mode==='logical-budget')assert.equal(kills,1);}
 }}finally{cp.spawn=original;syncBuiltinESMExports();fs.rmSync(dir,{recursive:true,force:true});}
});
test('active SQL and double-buffer capture are accounted before retaining chunks',()=>{
 const seen=[],s=session(n=>seen.push(n)),initial=s.getRetainedLogicalBytes(),sql=s.begin(),withSql=s.getRetainedLogicalBytes();assert.ok(withSql>=initial+Buffer.byteLength(JSON.stringify(sql))+Buffer.byteLength(sql));
 s.observeWireBytes(100);assert.equal(s.getRetainedLogicalBytes(),withSql+200);s.observeWireBytes(200);assert.equal(s.getRetainedLogicalBytes(),withSql+400);assert.ok(seen.includes(withSql+400));assert.throws(()=>s.observeWireBytes(199));assert.throws(()=>s.begin());
});

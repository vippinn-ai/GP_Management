// Independent local-only checks. Synthetic wire captures are not staging authority.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {projectionPolicy,protectedScope,PROJECTION_SOURCE,PROJECTION_POLICY} from './u1-projection-policy.mjs';
import {U1BrowserDatabaseAdapter} from './u1-browser-database-adapter.mjs';
import {SUPERVISED_LIMITS} from './u1-supervised-evidence.mjs';
import {PROTECTED_GROUPS,createProjectionReadSession} from './u1-protected-reader.mjs';
import {createObservedBaseline,projectObservedFixture} from './u1-observed-state-projection.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const sourceSha256=sha(fs.readFileSync(new URL('./u1-observed-state-projection.mjs',import.meta.url)));
const scope={sessionIds:['owned-session'],customerIds:['owned-customer'],customerNames:['synthetic'],auditIds:['owned-audit'],mutationIds:['owned-mutation']};
const policyPackage=()=>({evidenceMode:'u1-supervised-numbered-v1',supervisedSourceHashes:{[PROJECTION_SOURCE]:sourceSha256},readerPolicy:{schema:PROJECTION_POLICY,sourceSha256}});
const baseContext={snapshot:'10:20:',backend:20,transactionAt:'2026-11-23T00:00:00Z',readOnly:true,isolation:'repeatable read'};
const freshContext={...baseContext,snapshot:'21:22:',backend:22,transactionAt:'2026-11-23T00:01:00Z'};
const terminal={exitCode:0,exitObserved:true,failure:null,manualCleanupRequired:false};
const pg=v=>Array.isArray(v)?'['+v.map(pg).join(', ')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort((a,b)=>Buffer.byteLength(a)-Buffer.byteLength(b)||Buffer.compare(Buffer.from(a),Buffer.from(b))).map(k=>JSON.stringify(k)+': '+pg(v[k])).join(', ')+'}':JSON.stringify(v);
const baselineRow=Buffer.from(pg({id:'primary',version:1,updated_at:'2026-11-23T00:00:00Z',updated_by:null,data:{sessions:[{id:'unowned-left'},{id:'unowned-right'}],customers:[],auditLogs:[],config:{nested:null,unicode:'😀'}}}));
const freshRow=Buffer.from(pg({id:'primary',version:2,updated_at:'2026-11-23T00:01:00Z',updated_by:null,data:{sessions:[{id:'unowned-left'},{id:'owned-session',quantity:2},{id:'unowned-right'}],customers:[],auditLogs:[],config:{nested:null,unicode:'😀'}}}));
const identity=c=>({schema:'u1-protected-fragment-v1',kind:'protected',snapshot:c.snapshot,backend:c.backend,transactionAt:c.transactionAt});
const groups=c=>PROTECTED_GROUPS.map((tables,i)=>JSON.stringify({...identity(c),part:i+1,payload:{protectedRows:{...Object.fromEntries(tables.map(t=>[t,[]])),_unowned:Object.fromEntries(tables.map(t=>[t,{count:0,md5:'0'.repeat(32)}]))}}}));
function baselineWire(){
 const fragment='{'+Object.entries({...identity(baseContext),part:0}).map(([k,v])=>JSON.stringify(k)+':'+JSON.stringify(v)).join(',')+',"payload":{"appState":'+baselineRow+',"floor":{"openSessions":0}}}';
 const chars=[...fragment],half=Math.ceil(chars.length/2);
 return Buffer.from([chars.slice(0,half).join(''),chars.slice(half).join('')].map((text,piece)=>JSON.stringify({schema:'u1-state-piece-v1',kind:'protected',part:0,piece,fromChar:piece?half+1:1,chars:[...text].length,totalChars:chars.length,totalBytes:Buffer.byteLength(fragment),sha256:sha(fragment),snapshot:baseContext.snapshot,backend:baseContext.backend,transactionAt:baseContext.transactionAt})+'\t'+text).concat(groups(baseContext)).join('\n')+'\n');
}
const session=(assertLogicalBytes=()=>{})=>createProjectionReadSession({scope,runId:'independent-projection',sourceSha256,assertLogicalBytes});
function projectionWire(first){
 const observed=createObservedBaseline(baselineRow,first.readEvidence.binding,scope,{rowSha256:sha(baselineRow),rowBytes:baselineRow.length,context:baseContext});
 return Buffer.from([JSON.stringify(projectObservedFixture(freshRow,observed,freshContext)),JSON.stringify({...identity(freshContext),part:0,payload:{floor:{openSessions:1}}}),...groups(freshContext)].join('\n')+'\n');
}
function observedPair(){const reader=session();reader.begin();const first=reader.acceptWire(baselineWire(),terminal);reader.begin();const second=reader.acceptWire(projectionWire(first),terminal);return [first,second];}

test('projection requires explicit supervised package policy and exact admitted source',()=>{
 assert.equal(projectionPolicy({}),null);assert.deepEqual(projectionPolicy(policyPackage()),{schema:PROJECTION_POLICY,sourceSha256});
 for(const mutate of [p=>delete p.evidenceMode,p=>p.evidenceMode='legacy',p=>p.readerPolicy.schema='other',p=>p.readerPolicy.sourceSha256='0'.repeat(64),p=>delete p.supervisedSourceHashes[PROJECTION_SOURCE],p=>p.readerPolicy.extra=true]){const p=policyPackage();mutate(p);assert.throws(()=>projectionPolicy(p));}
 const p={pairs:[{aId:'owned-session',bId:'session-b'}],phases:[{generated:{customerId:'owned-customer'},command:{payload:{customer:{name:'synthetic'}}},auditId:'owned-audit',mutationId:'owned-mutation'}]};
 assert.deepEqual(protectedScope(p),{...scope,sessionIds:['owned-session','session-b']});
});

function resourceAdapter(){const a=Object.create(U1BrowserDatabaseAdapter.prototype);let readerBytes=0,posts=0;Object.assign(a,{evidenceMode:'u1-supervised-numbered-v1',errors:[],pkg:{manifest:{runId:'budget-test'}},initialState:null,current:null,expectedProtected:null,latestRows:null,bindings:{},generatedIds:new Set(),recordIndex:[],pending:null,finalSnapshot:null,coordinatorState:null,protectedReader:Object.assign(async()=>{throw Error('No read permitted');},{getRetainedLogicalBytes:()=>readerBytes}),pages:{A:{request:{post:async()=>{posts++;}}}}});return {a,setBytes:n=>readerBytes=n,posts:()=>posts};}
test('adapter includes reader logical bytes at exact128MiB boundary and poisons before later POST',async()=>{
 const {a,setBytes,posts}=resourceAdapter();const retained=[a.pkg,a.initialState,a.current,a.expectedProtected,a.latestRows,a.bindings,[],a.recordIndex,a.pending,a.finalSnapshot];
 const own=retained.reduce((n,v)=>n+Buffer.byteLength(JSON.stringify(v)),0),remaining=SUPERVISED_LIMITS.workingBytes-own;
 setBytes(remaining);assert.doesNotThrow(()=>a.assertSupervisedWorking());
 setBytes(remaining+1);assert.throws(()=>a.assertSupervisedWorking(),/Supervised working state rejected/);setBytes(0);
 await assert.rejects(()=>a.executePhase(0),/Browser errors prohibit further mutations/);assert.equal(posts(),0);
 for(const bytes of [-1,NaN,Infinity,0.5,SUPERVISED_LIMITS.workingBytes+1]){const x=resourceAdapter();x.setBytes(bytes);assert.throws(()=>x.a.assertSupervisedWorking(),/Supervised working state rejected/);assert.ok(x.a.errors.includes('supervised-working-bound'));}
});

test('adapter snapshot requires marked projection evidence iff package opted in',async()=>{
 const [first]=observedPair();
 for(const [pkg,state,accept]of [[policyPackage(),first,true],[{},first,false],[policyPackage(),{appState:first.appState,protectedRows:first.protectedRows,floor:first.floor},false],[{},{appState:first.appState,protectedRows:first.protectedRows,floor:first.floor},true]]){
  const a=Object.create(U1BrowserDatabaseAdapter.prototype);Object.assign(a,{pkg,protectedReader:async()=>state,assertSupervisedWorking:()=>{},nonOwned:null});
  if(accept)assert.equal(await a.snapshot(),state);else await assert.rejects(()=>a.snapshot(),/Unmarked or missing projection evidence/);
 }
});

test('independent replay reconstructs full33 snapshots and exact transport provenance',()=>{
 const records=observedPair(),replay=session();
 for(const record of records){replay.begin();const observed=replay.acceptWire(Buffer.from(record.readEvidence.wireText),terminal);assert.deepEqual(observed,record);assert.equal(Object.keys(observed.protectedRows).length,34);assert.equal(Object.keys(observed.protectedRows._unowned).length,33);}
 assert.equal(records[0].readEvidence.mode,'full-baseline');assert.equal(records[1].readEvidence.mode,'observed-projection');
 assert.equal(records[1].appState.data.sessions[1].id,'owned-session');assert.equal(records[1].readEvidence.ordinal,2);
});

test('projection and full33 tampering reject before advancing and poison the read session',()=>{
 const [first]=observedPair();
 const mutations=[lines=>{const p=JSON.parse(lines[0]);p.binding.runId='other';lines[0]=JSON.stringify(p);},lines=>{const p=JSON.parse(lines[0]);p.baselineSha256='0'.repeat(64);lines[0]=JSON.stringify(p);},lines=>{const p=JSON.parse(lines[0]);p.rowSha256='0'.repeat(64);lines[0]=JSON.stringify(p);},lines=>{const p=JSON.parse(lines[2]);p.backend++;lines[2]=JSON.stringify(p);},lines=>{const p=JSON.parse(lines[4]);delete p.payload.protectedRows.payments;lines[4]=JSON.stringify(p);},lines=>lines.pop(),lines=>[lines[2],lines[3]]=[lines[3],lines[2]]];
 for(const mutate of mutations){const replay=session();replay.begin();replay.acceptWire(baselineWire(),terminal);const lines=projectionWire(first).toString().trimEnd().split('\n');mutate(lines);replay.begin();assert.throws(()=>replay.acceptWire(Buffer.from(lines.join('\n')+'\n'),terminal));assert.throws(()=>replay.begin(),/cannot overlap or resume after failure/);}
 const overlap=session();overlap.begin();assert.throws(()=>overlap.begin());assert.throws(()=>overlap.acceptWire(baselineWire(),terminal));
});

import test from 'node:test';import assert from 'node:assert/strict';
import {projectionPolicy,protectedScope,PROJECTION_SOURCE,PROJECTION_POLICY} from './u1-projection-policy.mjs';
test('projection is explicit, source-bound and supervised only',()=>{
 assert.equal(projectionPolicy({}),null);
 const pkg={evidenceMode:'u1-supervised-numbered-v1',readerPolicy:{schema:PROJECTION_POLICY,sourceSha256:'a'.repeat(64)},supervisedSourceHashes:{[PROJECTION_SOURCE]:'a'.repeat(64)}};
 assert.deepEqual(projectionPolicy(pkg),pkg.readerPolicy);
 for(const change of [p=>delete p.evidenceMode,p=>p.readerPolicy.schema='other',p=>p.readerPolicy.sourceSha256='b'.repeat(64),p=>p.readerPolicy.extra=true,p=>delete p.supervisedSourceHashes]){const p=structuredClone(pkg);change(p);assert.throws(()=>projectionPolicy(p));}
});
test('scope is identical to legacy caller ordering and excludes predicted state',()=>{
 const pkg={pairs:[{aId:'a',bId:'b'}],phases:[{generated:{customerId:'c'},command:{payload:{customer:{name:'n'}}},auditId:'audit',mutationId:'m'},{generated:{customerId:'c'},command:{payload:{}},auditId:'audit2',mutationId:'m2'}]};
 assert.deepEqual(protectedScope(pkg),{sessionIds:['a','b'],customerIds:['c'],customerNames:['n'],auditIds:['audit','audit2'],mutationIds:['m','m2']});
});

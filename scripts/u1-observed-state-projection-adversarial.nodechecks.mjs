import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseRaw,scopeDigest,createObservedBaseline,projectObservedFixture,reconstructObservedState,buildProjectionSql} from './u1-observed-state-projection.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const scope={sessionIds:['owned'],customerIds:[],customerNames:[],auditIds:[],mutationIds:[]};
const context={snapshot:'10:20:',backend:123,transactionAt:'2026-11-16T09:00:00.000Z',readOnly:true,isolation:'repeatable read'};
const binding={database:'tkbdyzxwwbhkpztgjjxh',organization:'org-primary',runId:'tester-local-only',scopeSha256:scopeDigest(scope),schema:'u1-observed-state-projection-v1',serializer:'postgresql-17-jsonb-text-v1',sourceSha256:'a'.repeat(64)};
const terminal={exitCode:0,exitObserved:true,manualCleanupRequired:false};
Object.assign(binding,{systemIdentifier:'7623125441096521075',identityNonce:'f9bc0aed-b6c4-410f-ba2a-572522d03869'});
// Canonical-style token fixture, never Number-round-tripped.
const raw=Buffer.from('{"id": "primary", "data": {"n": 90071992547409931234567890.123456789, "s": "😀 हिन्दी \\n \\t \\\"", "sessions": [{"id": "outside", "n": 1.0000}, {"id": "owned", "v": null}], "auditLogs": [], "customers": []}, "version": 758}');
const fixedRaw=Buffer.from(raw.toString().replace('"version": 758}','"version": 758, "updated_at": "2026-11-16T09:00:00Z", "updated_by": null}'));
const baseline=()=>createObservedBaseline(fixedRaw,binding,scope,{rowSha256:sha(fixedRaw),rowBytes:fixedRaw.length,context});
const decode=(b,p,t=terminal,c=context)=>reconstructObservedState(b,Buffer.from(JSON.stringify(p)),t,c);
test('exact high-precision tokens and Unicode survive observed owned update/reorder/delete',()=>{
 for(const text of [raw.toString(),raw.toString().replace('{"id": "owned", "v": null}','{"id": "owned", "v": 0.000000000000000000123}'),raw.toString().replace('[{"id": "outside", "n": 1.0000}, {"id": "owned", "v": null}]','[{"id": "owned", "v": null}, {"id": "outside", "n": 1.0000}]'),raw.toString().replace(', {"id": "owned", "v": null}','')]){
  const b=baseline(),fresh=Buffer.from(text.replace('"version": 758}','"version": 758, "updated_at": "2026-11-16T09:00:00Z", "updated_by": null}'));assert.deepEqual(decode(b,projectObservedFixture(fresh,b,context)),fresh);
 }
});
test('cache, identity, digest, field, position and completion tampering reject',()=>{
 const mutations=[q=>q.baselineSha256='b'.repeat(64),q=>q.binding.runId='other',q=>q.context.backend++,q=>q.rowSha256='0'.repeat(64),q=>q.rowBytes++,q=>q.fields.pop(),q=>q.fields.push(q.fields[0]),q=>q.fields[0].type='null',q=>q.fields[0].sha256='b'.repeat(64),q=>q.fields.find(f=>f.key==='sessions').owned[0].position=0,q=>q.fields.find(f=>f.key==='sessions').unownedCount++,q=>q.extra=true];
 for(const mutate of mutations){const b=baseline(),q=projectObservedFixture(fixedRaw,b,context);mutate(q);assert.throws(()=>decode(b,q));}
 const b=baseline(),q=projectObservedFixture(fixedRaw,b,context);assert.throws(()=>decode({...b},q));assert.throws(()=>decode(b,q,{...terminal,exitCode:3}));assert.throws(()=>decode(b,q,{...terminal,exitObserved:false}));
});
test('unowned drift, unknown field, duplicate IDs and wrong types reject',()=>{
 for(const text of [raw.toString().replace('1.0000','2.0000'),raw.toString().replace('"n": 900','"unknown": null, "n": 900'),raw.toString().replace('"outside"','"owned"'),raw.toString().replace('"customers": []','"customers": null')]){
  const b=baseline();const fresh=Buffer.from(text.replace('"version": 758}','"version": 758, "updated_at": "2026-11-16T09:00:00Z", "updated_by": null}'));assert.throws(()=>decode(b,projectObservedFixture(fresh,b,context)));
 }
});
test('raw parser rejects invalid UTF8, surrogate, duplicate keys, trailing data and excessive depth',()=>{
 for(const bytes of [Buffer.from([0xff]),Buffer.from('"\\ud800"'),Buffer.from('{"x":1,"\\u0078":2}'),Buffer.from('{}x'),Buffer.from('['.repeat(66)+'0'+']'.repeat(66))])assert.throws(()=>parseRaw(bytes));
 const p=parseRaw(Buffer.from('90071992547409931234567890.123456789'));assert.equal(p.raw(p.root),'90071992547409931234567890.123456789');
});
test('SQL generation is local string-only and preserves whole row digest and ordinality',()=>{
 const sql=buildProjectionSql(binding,scope,sha(raw));assert.match(sql,/WITH ORDINALITY/);assert.match(sql,/rowSha256/);assert.match(sql,/pg_current_snapshot/);assert.match(sql,/transaction_timestamp/);assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|COMMIT)\b/);
});
test('two unowned rows cannot swap relative order around an owned row',()=>{
 const first='{"id": "outside", "n": 1.0000}',second='{"id": "outside-two", "n": 2.0000}',owned='{"id": "owned", "v": null}';
 const before=Buffer.from(fixedRaw.toString().replace(first+', '+owned,first+', '+owned+', '+second));
 const b=createObservedBaseline(before,binding,scope,{rowSha256:sha(before),rowBytes:before.length,context});
 assert.deepEqual(decode(b,projectObservedFixture(before,b,context)),before);
 const reordered=Buffer.from(before.toString().replace(first+', '+owned+', '+second,second+', '+owned+', '+first));
 const q=projectObservedFixture(reordered,b,context);
 assert.equal(q.fields.find(f=>f.key==='sessions').total,3);
 assert.equal(q.fields.find(f=>f.key==='sessions').unownedCount,2);
 assert.throws(()=>decode(b,q),/Unowned sequence changed/);
});

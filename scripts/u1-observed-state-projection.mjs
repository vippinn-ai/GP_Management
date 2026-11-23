// Lossless observed-state projection codec; derived from native-proven prototype51d311a5.
// No connection, files, expected-state oracle or fallback. Runtime guards and complete
// protected-table decoding belong to u1-protected-reader. Logical accounting below
// includes retained cache data; callers must add other retained application/test state.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
export const LIMITS=Object.freeze({bytes:33554432,depth:64,tokens:1000000,container:100000});
const ARRAYS=['sessions','customers','auditLogs'],SCHEMA='u1-observed-state-projection-v1',SERIALIZER='postgresql-17-jsonb-text-v1';
const sha=s=>createHash('sha256').update(s).digest('hex'),own=(o,k)=>Object.hasOwn(o,k),priv=new WeakMap();
const keys=(o,expected)=>assert.deepEqual(Object.keys(o).sort(),[...expected].sort());
const hex=s=>assert.match(s,/^[a-f0-9]{64}$/);
function framed(domain,key,type,text){return SCHEMA+'\n'+domain+'\n'+Buffer.byteLength(key)+':'+key+'\n'+type+'\n'+Buffer.byteLength(text)+':'+text;}
const fieldHash=(key,type,text)=>sha(framed('whole-field',key,type,text)),unownedHash=(key,text)=>sha(framed('ordered-unowned',key,'array',text));
function unicode(s){for(let i=0;i<s.length;i++){const n=s.charCodeAt(i);if(n>=0xd800&&n<=0xdbff){assert.ok(++i<s.length);assert.ok(s.charCodeAt(i)>=0xdc00&&s.charCodeAt(i)<=0xdfff);}else assert.ok(n<0xdc00||n>0xdfff);}return s;}
export function parseRaw(bytes){
 assert.ok(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=LIMITS.bytes);
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);assert.ok(Buffer.from(text).equals(bytes));unicode(text);
 let tokens=0;
 const ws=i=>{while(/[\x20\t\r\n]/.test(text[i]??'x'))i++;return i;};
 function string(i){const start=i++;assert.equal(text[start],'"');while(i<text.length){const c=text[i++];if(c==='"'){unicode(JSON.parse(text.slice(start,i)));return i;}assert.ok(c.charCodeAt(0)>=32);if(c==='\\'){assert.ok(i<text.length);const e=text[i++];if(e==='u'){assert.match(text.slice(i,i+4),/^[a-fA-F0-9]{4}$/);i+=4;}else assert.ok('"\\/bfnrt'.includes(e));}}throw Error('Unclosed string');}
 function node(i,depth=0,capture=false){assert.ok(++tokens<=LIMITS.tokens&&depth<=LIMITS.depth);i=ws(i);const start=i,c=text[i];let type,entries;
  if(c==='{'||c==='['){type=c==='{'?'object':'array';const end=c==='{'?'}':']';i=ws(i+1);entries=capture?[]:undefined;const seen=c==='{'?new Set():null;let count=0;
   if(text[i]!==end)for(;;){assert.ok(++count<=LIMITS.container);let key,keyRaw;if(c==='{'){const k=i;i=string(i);keyRaw=text.slice(k,i);key=JSON.parse(keyRaw);assert.ok(!seen.has(key),'Duplicate object key');seen.add(key);i=ws(i);assert.equal(text[i++],':');}
    const child=node(i,depth+1);if(capture)entries.push(c==='{'?{key,keyRaw,...child}:child);i=ws(child.end);if(text[i]===end)break;assert.equal(text[i++],',');i=ws(i);
   }assert.equal(text[i++],end);
  }else if(c==='"'){type='string';i=string(i);}else{const m=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));assert.ok(m,'Invalid scalar');i+=m[0].length;type=m[0]==='null'?'null':m[0]==='true'||m[0]==='false'?'boolean':'number';}
  return {start,end:i,type,...(capture?{entries}: {})};
 }
 const root=node(0,0,true);assert.equal(ws(root.end),text.length);assert.equal(root.start,0);assert.equal(root.end,text.length,'No external whitespace in PG token');
 return {text,root,children(n){assert.ok(n.type==='object'||n.type==='array');return node(n.start,0,true).entries;},raw:n=>text.slice(n.start,n.end)};
}
const object=p=>{assert.equal(p.root.type,'object');return p.root.entries;};
const packed=values=>'['+values.join(', ')+']';
function normalizedScope(scope){keys(scope,['auditIds','customerIds','customerNames','mutationIds','sessionIds']);const out={};for(const k of Object.keys(scope).sort()){assert.ok(Array.isArray(scope[k]));assert.ok(scope[k].length<=(k==='auditIds'||k==='mutationIds'?250:k==='customerNames'?150:100));out[k]=scope[k].map(v=>{assert.equal(typeof v,'string');assert.match(v,/^[A-Za-z0-9_-]{1,120}$/);return v;});assert.equal(new Set(out[k]).size,out[k].length);}return out;}
export function scopeDigest(scope){return sha(JSON.stringify(normalizedScope(scope)));}
function bindingCheck(b,scope){keys(b,['database','systemIdentifier','identityNonce','organization','runId','scopeSha256','schema','serializer','sourceSha256']);assert.equal(b.database,'tkbdyzxwwbhkpztgjjxh');assert.equal(b.systemIdentifier,'7623125441096521075');assert.equal(b.identityNonce,'f9bc0aed-b6c4-410f-ba2a-572522d03869');assert.equal(b.organization,'org-primary');assert.match(b.runId,/^[A-Za-z0-9_-]{1,120}$/);assert.equal(b.schema,SCHEMA);assert.equal(b.serializer,SERIALIZER);hex(b.sourceSha256);assert.equal(b.scopeSha256,scopeDigest(scope));}
function context(c){keys(c,['snapshot','backend','transactionAt','readOnly','isolation']);assert.match(c.snapshot,/^\d+:\d+:(?:\d+(?:,\d+)*)?$/);assert.ok(Number.isSafeInteger(c.backend)&&c.backend>0);assert.equal(typeof c.transactionAt,'string');assert.ok(Number.isFinite(Date.parse(c.transactionAt)));assert.equal(c.readOnly,true);assert.equal(c.isolation,'repeatable read');}
function partition(p,n,key,scope){assert.equal(n.type,'array','Partitioned field must be array');const rows=p.children(n),unowned=[],owned=[],ids=new Set();
 for(const [position,r]of rows.entries()){assert.equal(r.type,'object','Partitioned array requires object rows');const fields=p.children(r),id=fields.find(f=>f.key==='id');assert.ok(id&&id.type==='string','Every partitioned row needs string id');const idValue=JSON.parse(p.raw(id));assert.ok(!ids.has(idValue),'Duplicate row id');ids.add(idValue);
  // ID-only ownership: name collision checks remain external admission gates.
  const selected=(key==='sessions'?scope.sessionIds:key==='customers'?scope.customerIds:scope.auditIds).includes(idValue);
  (selected?owned:unowned).push(selected?{position,text:p.raw(r)}:p.raw(r));
 }return {rows,unowned,owned};
}
function metadataCheck(p,row,hasData){assert.deepEqual(row.map(f=>f.key).sort(),(hasData?['id','data','version','updated_at','updated_by']:['id','version','updated_at','updated_by']).sort());const get=k=>row.find(f=>f.key===k),value=k=>p.raw(get(k));assert.equal(get('id').type,'string');assert.equal(JSON.parse(value('id')),'primary');assert.equal(get('version').type,'number');assert.match(value('version'),/^(?:0|[1-9]\d{0,9})$/);assert.ok(BigInt(value('version'))<=2147483647n);assert.equal(get('updated_at').type,'string');assert.ok(Number.isFinite(Date.parse(JSON.parse(value('updated_at')))));assert.ok(['null','string'].includes(get('updated_by').type));if(get('updated_by').type==='string')assert.match(JSON.parse(value('updated_by')),/^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$/);}
function analyze(raw,scope){const p=parseRaw(raw),row=object(p);metadataCheck(p,row,true);const data=row.find(x=>x.key==='data');assert.ok(data&&data.type==='object','Complete row/data required');const fields=p.children(data);for(const k of ARRAYS)assert.ok(fields.some(x=>x.key===k),'Required array absent');
 const parts=new Map();for(const f of fields)if(ARRAYS.includes(f.key))parts.set(f.key,partition(p,f,f.key,scope));return {p,row,data,fields,parts};
}
function fieldDescriptors(a){return a.fields.map(f=>{const part=a.parts.get(f.key);return part?{key:f.key,type:f.type,total:part.rows.length,unownedCount:part.unowned.length,unownedSha256:unownedHash(f.key,packed(part.unowned)),owned:part.owned}:{key:f.key,type:f.type,sha256:fieldHash(f.key,f.type,a.p.raw(f))};});}
export function createObservedBaseline(rawRow,binding,scope,witness){
 bindingCheck(binding,scope);keys(witness,['rowSha256','rowBytes','context']);context(witness.context);assert.equal(witness.rowBytes,rawRow.length);assert.equal(witness.rowSha256,sha(rawRow));
 const a=analyze(rawRow,normalizedScope(scope));const metadata=a.row.filter(f=>f.key!=='data');
 const token=Object.freeze({schema:SCHEMA,binding:Object.freeze({...binding}),baselineSha256:sha(rawRow),baselineBytes:rawRow.length});
 priv.set(token,{a,scope:normalizedScope(scope),binding:JSON.stringify(binding),metadataKeys:metadata.map(f=>f.key),witness:JSON.stringify(witness)});return token;
}
// Count the complete retained logical representation, including Map values and raw
// token text. Shared references are counted conservatively more than once; this is
// the existing logical-state metric, not a claim about V8 heap or process RSS.
// Memoization is safe because the private baseline is immutable;64 extra bytes
// conservatively include the cached numeric accounting field itself.
export function observedBaselineLogicalBytes(token){const b=priv.get(token);assert.ok(b,'Unknown baseline');if(b.logicalBytes===undefined)b.logicalBytes=64+Buffer.byteLength(JSON.stringify(b.a.p.text))+Buffer.byteLength(JSON.stringify({token,scope:b.scope,binding:b.binding,metadataKeys:b.metadataKeys,witness:b.witness,row:b.a.row,data:b.a.data,fields:b.a.fields,parts:[...b.a.parts]}));return b.logicalBytes;}
// Unit-fixture producer only; does not represent a server capture or approval.
export function projectObservedFixture(rawRow,baseline,observation){const b=priv.get(baseline);assert.ok(b);context(observation);const a=analyze(rawRow,b.scope);return {schema:SCHEMA,binding:{...baseline.binding},baselineSha256:baseline.baselineSha256,context:{...observation},rowSha256:sha(rawRow),rowBytes:rawRow.length,rowKeys:a.row.map(f=>f.key),metadataText:'{'+a.row.filter(f=>f.key!=='data').map(f=>f.keyRaw+': '+a.p.raw(f)).join(', ')+'}',fields:fieldDescriptors(a)};}
export function reconstructObservedState(baseline,projectionBytes,terminal,expectedContext){
 assert.ok(terminal?.exitCode===0&&terminal.exitObserved===true&&!terminal.failure&&!terminal.manualCleanupRequired,'Clean complete process required');
 const b=priv.get(baseline);assert.ok(b,'Unknown baseline');assert.ok(Buffer.isBuffer(projectionBytes)&&projectionBytes.length<=LIMITS.bytes);const wire=parseRaw(projectionBytes);const q=JSON.parse(wire.text);
 keys(q,['schema','binding','baselineSha256','context','rowSha256','rowBytes','rowKeys','metadataText','fields']);assert.equal(q.schema,SCHEMA);assert.deepEqual(q.binding,baseline.binding);assert.equal(q.baselineSha256,baseline.baselineSha256);context(q.context);context(expectedContext);assert.deepEqual(q.context,expectedContext);hex(q.rowSha256);assert.ok(Number.isSafeInteger(q.rowBytes)&&q.rowBytes>0&&q.rowBytes<=LIMITS.bytes);
 assert.deepEqual(q.rowKeys,b.a.row.map(f=>f.key));assert.ok(Array.isArray(q.fields));assert.deepEqual(q.fields.map(f=>f.key),b.a.fields.map(f=>f.key),'Complete ordered data keys');
 const values=new Map();
 for(const f of q.fields){const base=b.a.fields.find(x=>x.key===f.key);assert.equal(f.type,base.type);if(!ARRAYS.includes(f.key)){keys(f,['key','type','sha256']);assert.equal(f.sha256,fieldHash(f.key,f.type,b.a.p.raw(base)),'Nonpartitioned field changed');values.set(f.key,b.a.p.raw(base));continue;}
  keys(f,['key','type','total','unownedCount','unownedSha256','owned']);const cache=b.a.parts.get(f.key);assert.equal(f.unownedCount,cache.unowned.length);assert.equal(f.unownedSha256,unownedHash(f.key,packed(cache.unowned)),'Unowned sequence changed');assert.ok(Number.isSafeInteger(f.total)&&f.total>=0&&f.total<=LIMITS.container&&Array.isArray(f.owned));assert.equal(f.total,f.unownedCount+f.owned.length);
  const rows=[];let at=0,last=-1;for(const x of f.owned){keys(x,['position','text']);assert.ok(Number.isSafeInteger(x.position)&&x.position>last&&x.position<f.total&&x.position>=0);last=x.position;assert.equal(typeof x.text,'string');const row=parseRaw(Buffer.from(x.text));assert.equal(row.root.type,'object');while(rows.length<x.position)rows.push(cache.unowned[at++]);rows.push(x.text);}while(rows.length<f.total)rows.push(cache.unowned[at++]);assert.equal(at,cache.unowned.length);const text=packed(rows),p=parseRaw(Buffer.from(text));const repartition=partition(p,p.root,f.key,b.scope);assert.deepEqual(repartition.owned,f.owned,'Actual owned IDs/positions required');assert.deepEqual(repartition.unowned,cache.unowned);values.set(f.key,text);
 }
 assert.equal(typeof q.metadataText,'string');const meta=parseRaw(Buffer.from(q.metadataText)),members=object(meta);metadataCheck(meta,members,false);assert.deepEqual(members.map(f=>f.key),b.metadataKeys,'Complete fresh metadata keys');
 const dataText='{'+b.a.fields.map(f=>f.keyRaw+': '+values.get(f.key)).join(', ')+'}';
 const rowText='{'+b.a.row.map(f=>f.keyRaw+': '+(f.key==='data'?dataText:meta.raw(members.find(m=>m.key===f.key)))).join(', ')+'}';const output=Buffer.from(rowText);assert.equal(output.length,q.rowBytes);assert.equal(sha(output),q.rowSha256,'Fresh whole-row digest');assert.ok(output.length<=LIMITS.bytes);return output;
}
export function buildProjectionSql(binding,scope,baselineSha256){
 bindingCheck(binding,scope);hex(baselineSha256);const s=normalizedScope(scope),lit=x=>"'"+x.replaceAll("'","''")+"'";
 const ids=k=>s[k].length?'('+s[k].map(lit).join(',')+')':"(NULL::text)";
 const owned="CASE f.key WHEN 'sessions' THEN e.value->>'id' IN "+ids('sessionIds')+" WHEN 'customers' THEN e.value->>'id' IN "+ids('customerIds')+" WHEN 'auditLogs' THEN e.value->>'id' IN "+ids('auditIds')+" ELSE false END";
 // Execute only inside the separately reviewed physical/org guard and same RR transaction as all33 groups.
 return "WITH row_source AS MATERIALIZED (SELECT to_jsonb(a) AS row FROM public.app_state a WHERE id='primary'), fields AS MATERIALIZED (SELECT f.key,f.value FROM row_source r CROSS JOIN LATERAL jsonb_each(r.row->'data') f), descriptors AS (SELECT f.key, CASE WHEN f.key IN ('sessions','customers','auditLogs') THEN (SELECT jsonb_build_object('key',f.key,'type',jsonb_typeof(f.value),'total',count(*),'unownedCount',count(*) FILTER(WHERE NOT coalesce(is_owned,false)),'unownedSha256',encode(sha256(convert_to(('u1-observed-state-projection-v1\nordered-unowned\n' || octet_length(f.key)::text || ':' || f.key || '\n' || 'array' || '\n' || octet_length(coalesce(jsonb_agg(value ORDER BY ordinal) FILTER(WHERE NOT coalesce(is_owned,false)),'[]'::jsonb)::text)::text || ':' || coalesce(jsonb_agg(value ORDER BY ordinal) FILTER(WHERE NOT coalesce(is_owned,false)),'[]'::jsonb)::text),'UTF8')),'hex'),'owned',coalesce(jsonb_agg(jsonb_build_object('position',ordinal-1,'text',value::text) ORDER BY ordinal) FILTER(WHERE is_owned),'[]'::jsonb)) FROM (SELECT e.value,e.ordinality AS ordinal,"+owned+" AS is_owned FROM jsonb_array_elements(f.value) WITH ORDINALITY e(value,ordinality)) x) ELSE jsonb_build_object('key',f.key,'type',jsonb_typeof(f.value),'sha256',encode(sha256(convert_to(('u1-observed-state-projection-v1\nwhole-field\n' || octet_length(f.key)::text || ':' || f.key || '\n' || jsonb_typeof(f.value) || '\n' || octet_length(f.value::text)::text || ':' || f.value::text),'UTF8')),'hex')) END AS descriptor FROM fields f) SELECT jsonb_build_object('schema',"+lit(SCHEMA)+",'binding',"+lit(JSON.stringify(binding))+"::jsonb,'baselineSha256',"+lit(baselineSha256)+",'context',jsonb_build_object('snapshot',pg_current_snapshot()::text,'backend',pg_backend_pid(),'transactionAt',transaction_timestamp(),'readOnly',current_setting('transaction_read_only')='on','isolation',current_setting('transaction_isolation')),'rowSha256',encode(sha256(convert_to(r.row::text,'UTF8')),'hex'),'rowBytes',octet_length(r.row::text),'rowKeys',(SELECT jsonb_agg(key ORDER BY octet_length(key),convert_to(key,'UTF8')) FROM jsonb_each(r.row)),'metadataText',(r.row-'data')::text,'fields',(SELECT jsonb_agg(descriptor ORDER BY octet_length(key),convert_to(key,'UTF8')) FROM descriptors)) FROM row_source r;\n";
}

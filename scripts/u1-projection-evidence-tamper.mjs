// Test-only synthetic ledger tampering. Import is inert; never use against live evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {verifySupervisedEvidence} from './u1-supervised-evidence.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');

export function assertProjectionEvidenceTampering(indexFile,indexSha256){
 const directory=path.dirname(indexFile),originalIndex=fs.readFileSync(indexFile),original=JSON.parse(originalIndex);
 assert.equal(sha(originalIndex),indexSha256);assert.equal(original.runId,'u1-command-offline');
 assert.equal(directory,path.resolve('test-artifacts','u1-evidence','u1-command-offline'));
 assert.equal(original.records.length,1353);assert.equal(original.records[0].phase,'preflight');
 const first=JSON.parse(fs.readFileSync(path.join(directory,original.records[0].file)));
 assert.equal(first.readEvidence.mode,'full-baseline');assert.equal(first.readEvidence.ordinal,1);
 const backup=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'u1-projection-tamper-'))),copied=[];
 const restore=()=>{for(const ref of copied){const target=path.join(directory,ref.file);fs.copyFileSync(path.join(backup,ref.file),target);assert.equal(sha(fs.readFileSync(target)),ref.sha256);}fs.writeFileSync(indexFile,originalIndex);assert.equal(sha(fs.readFileSync(indexFile)),indexSha256);};
 const cases=[
  {name:'ordinal',mutate:e=>e.ordinal++,pattern:/Read transport provenance mismatch/},
  {name:'mode',mutate:e=>e.mode='observed-projection',pattern:/Read transport provenance mismatch/},
  {name:'truncated-wire',mutate:e=>{const lines=e.wireText.trimEnd().split('\n');lines.pop();e.wireText=lines.join('\n')+'\n';},pattern:/Exactly two pieces and three fragments/},
 ];
 try{
  // Disk backup keeps the existing logical retained-state cap; do not retain all
  // full snapshots in an in-memory array solely for these negative checks.
  for(const ref of original.records){assert.equal(path.basename(ref.file),ref.file);const bytes=fs.readFileSync(path.join(directory,ref.file));assert.equal(sha(bytes),ref.sha256);fs.writeFileSync(path.join(backup,ref.file),bytes,{flag:'wx',mode:0o600});copied.push(ref);}
  for(const c of cases){
   const index=structuredClone(original);let previous=null;
   try{
    for(const [ordinal,ref]of index.records.entries()){
     const record=JSON.parse(fs.readFileSync(path.join(backup,ref.file)));record.previousRecordHash=previous;
     if(ordinal===0)c.mutate(record.readEvidence);
     const bytes=Buffer.from(JSON.stringify(record)+'\n');ref.sha256=sha(bytes);ref.bytes=bytes.length;previous=ref.sha256;fs.writeFileSync(path.join(directory,ref.file),bytes);
    }
    const last=index.records.at(-1);index.terminalRecord={file:last.file,sha256:last.sha256};
    const bytes=Buffer.from(JSON.stringify(index));fs.writeFileSync(indexFile,bytes);
    // Rehashing changes later embedded prepared-artifact references. Requiring
    // this precise preflight rejection proves those unrelated later references
    // are not the reason the forged transport evidence is rejected.
    assert.throws(()=>verifySupervisedEvidence(indexFile,sha(bytes)),c.pattern,c.name);
   }finally{restore();}
  }
 }finally{restore();fs.rmSync(backup,{recursive:true,force:true});}
 return Object.freeze({cases:cases.map(c=>c.name),restored:true});
}

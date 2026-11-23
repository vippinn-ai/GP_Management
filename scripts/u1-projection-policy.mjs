// Explicit package opt-in. No environment, network, credential or expected-state reads.
import assert from 'node:assert/strict';
export const PROJECTION_SOURCE='scripts/u1-observed-state-projection.mjs';
export const PROJECTION_POLICY='u1-observed-projection-v1';
export function projectionPolicy(pkg){
 if(pkg.readerPolicy===undefined)return null;
 assert.deepEqual(Object.keys(pkg.readerPolicy).sort(),['schema','sourceSha256']);
 assert.equal(pkg.evidenceMode,'u1-supervised-numbered-v1');
 assert.equal(pkg.readerPolicy.schema,PROJECTION_POLICY);
 assert.match(pkg.readerPolicy.sourceSha256,/^[a-f0-9]{64}$/);
 assert.equal(pkg.readerPolicy.sourceSha256,pkg.supervisedSourceHashes?.[PROJECTION_SOURCE]);
 return Object.freeze({...pkg.readerPolicy});
}
export function protectedScope(pkg){return {
 sessionIds:pkg.pairs.flatMap(pair=>[pair.aId,pair.bId]),
 customerIds:[...new Set(pkg.phases.map(phase=>phase.generated.customerId).filter(Boolean))],
 customerNames:[...new Set(pkg.phases.map(phase=>phase.command.payload.customer?.name).filter(Boolean))],
 auditIds:pkg.phases.map(phase=>phase.auditId),mutationIds:pkg.phases.map(phase=>phase.mutationId)
};}

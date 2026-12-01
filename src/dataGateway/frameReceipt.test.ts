import { it, expect } from "vitest";
import { readFrameReceipt, reconcileFrame } from "./frameReceipt";
import type { OperationalMutation } from "../operationalSync";
import type { AppData, Session } from "../types";
const before="2026-12-01T08:00:00Z",after="2026-12-01T08:01:00Z";
const mutation={id:"m",kind:"frameSession",entityId:"s",userId:"u",payload:{sessionId:"s",expectedRevision:before,action:"begin",frameId:"f"}} as OperationalMutation;
const row={session_revision_before:before,session_revision_after:after,organization_id:"org",actor_id:"u",mutation_kind:"frameSession",mutation_id:"m",entity_type:"session",entity_id:"s",frame_id:"f",event_id:"e"};
const changed={sessions:["s"],session_pause_logs:["frame-pause-f"],operational_events:["e"],audit_logs:["frame-audit-m"]};
it("validates canonical frame receipt identity and rejects cross-actor and missing pause acknowledgement",()=>{
 expect(readFrameReceipt(mutation,"org",row,changed).after).toBe(after);
 expect(()=>readFrameReceipt(mutation,"org",{...row,actor_id:"other"},changed)).toThrow();
 expect(()=>readFrameReceipt(mutation,"org",row,{...changed,session_pause_logs:[]})).toThrow();
 expect(()=>readFrameReceipt(mutation,"org",{...row,session_revision_after:before},changed)).toThrow();
});
it("does not resurrect a closed or newer session during delayed frame reconciliation",()=>{
 const receipt={...readFrameReceipt(mutation,"org",row,changed),canonical:{session:{id:"s",status:"paused",remoteRevision:after} as Session,sessionPauseLogs:[]}};
 const closed={sessions:[{id:"s",status:"closed",remoteRevision:"2026-12-01T09:00:00Z"}],sessionPauseLogs:[]} as unknown as AppData;
 expect(reconcileFrame(closed,receipt)).toBe(closed);
 const missing={sessions:[],sessionPauseLogs:[]} as unknown as AppData;
 expect(reconcileFrame(missing,receipt)).toBe(missing);
 const newer={sessions:[{id:"s",status:"active",remoteRevision:"2026-12-01T09:00:00Z"}],sessionPauseLogs:[]} as unknown as AppData;
 expect(reconcileFrame(newer,receipt)).toBe(newer);
 const older={sessions:[{id:"s",status:"active",remoteRevision:before}],sessionPauseLogs:[]} as unknown as AppData;
 expect(reconcileFrame(older,receipt).sessions[0].status).toBe("paused");
});

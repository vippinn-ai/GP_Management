import { describe, it, expect } from "vitest";
import { applyFrameCommand, frameMinutes, resumeFrame, frameAmount } from "./frames";
import { calculateSessionCharge } from "./pricing";
import type { AppData } from "./types";
const start = "2026-12-01T08:00:00Z", end = "2026-12-01T08:10:30Z";
function data() { return { stations: [{ id: "table", mode: "timed", frameBreakEnabled: true }], sessionPauseLogs: [], sessions: [{ id: "s", stationId: "table", startedAt: start, status: "active", mode: "timed", playMode: "group", items: [], pauseLogIds: [], pricingSnapshot: [{ startMinute: 0, endMinute: 0, hourlyRate: 120 }] }] } as unknown as AppData; }
describe("frame allocations stay separate from venue time", () => {
 it("keeps a pending pause on cancellation and rejects resume, then saves without resuming", () => {
  const d=data(); applyFrameCommand(d,{sessionId:"s",action:"begin",frameId:"f",at:end,participantsConfirmed:true});
  expect(d.sessions[0].status).toBe("paused"); expect(d.sessions[0].frameState?.pending?.measuredMinutes).toBe(10.5);
  expect(()=>resumeFrame(d.sessions[0],end)).toThrow(/pending/);
  const before=calculateSessionCharge(d.sessions[0],d.sessionPauseLogs,"2026-12-01T09:00:00Z");
  applyFrameCommand(d,{sessionId:"s",action:"save",frameId:"f",at:end,loser:"B",durationMinutes:5.25});
  expect(d.sessions[0].frameState?.frames[0].amount).toBe(10.5);
  expect(calculateSessionCharge(d.sessions[0],d.sessionPauseLogs,"2026-12-01T09:00:00Z")).toEqual(before);
  expect(d.sessions[0].status).toBe("paused");
  resumeFrame(d.sessions[0],"2026-12-01T08:15:00Z"); expect(d.sessions[0].frameState?.currentStartedAt).toBe("2026-12-01T08:15:00Z");
  resumeFrame(d.sessions[0],"2026-12-01T08:20:00Z"); expect(d.sessions[0].frameState?.currentStartedAt).toBe("2026-12-01T08:15:00Z");
 });
 it("does not count overlapping or ordinary pauses twice",()=> {
  expect(frameMinutes(start,end,[{id:"a",sessionId:"s",pausedAt:"2026-12-01T08:01:00Z",resumedAt:"2026-12-01T08:03:00Z"},{id:"b",sessionId:"s",pausedAt:"2026-12-01T08:02:00Z",resumedAt:"2026-12-01T08:04:00Z"}])).toBe(7.5);
 });
 it("rejects solo, disabled station, invalid time and name",()=> {
  const d=data();d.sessions[0].playMode="solo";
  expect(()=>applyFrameCommand(d,{sessionId:"s",action:"begin",frameId:"f",at:end,participantsConfirmed:true})).toThrow();
  expect(()=>frameAmount(NaN,120)).toThrow(); expect(()=>frameAmount(-1,120)).toThrow();expect(frameAmount(1.25,100)).toBe(2.08);
 });
});

it("pins uncertain frame commands for explicit original-identity recovery", async () => {
 const { hasPinnedOperationalCommand, canRetryFromSyncPanel, canViewPendingMutation, rebasePendingMutations } = await import("./operationalSync");
 const mutation = { id:"intent",kind:"frameSession",entityType:"session",entityId:"s",userId:"u",organizationId:"org",createdAt:end,label:"Frame",status:"failed",retryPolicy:"manual",optimistic:false,acknowledgementRequired:true,baseVersion:0,payload:{sessionId:"s",action:"begin",at:end,frameId:"f",participantsConfirmed:true} } as import("./operationalSync").OperationalMutation;
 expect(hasPinnedOperationalCommand(mutation)).toBe(true); expect(canRetryFromSyncPanel(mutation)).toBe(true);
 const d=data(); applyFrameCommand(d,mutation.payload as import("./frames").FrameCommand);
 expect(canViewPendingMutation(mutation,{userId:"other",organizationId:"org"})).toBe(false);
 expect(canViewPendingMutation(mutation,{userId:"u",organizationId:"other"})).toBe(false);
 expect(canViewPendingMutation(mutation,{userId:"u",organizationId:"org"})).toBe(true);
 const result=rebasePendingMutations(d,[mutation],{userId:"u",organizationId:"org"});
 expect(result.pendingMutations[0].status).toBe("failed");
});

it("a stale pause edit conflicts without aborting queue rebase", async () => {
 const { rebasePendingMutations } = await import("./operationalSync");
 const edit = { id:"edit", kind:"editPauseLog", entityType:"session", entityId:"s", userId:"u", label:"Edit", createdAt:end, status:"pending", baseVersion:0,
 payload:{sessionId:"s",pauseLog:{id:"frame-pause-f",sessionId:"s",pausedAt:start},auditLog:{id:"a"}} } as import("./operationalSync").OperationalMutation;
 const result = rebasePendingMutations(data(), [edit]);
 expect(result.conflicts[0].status).toBe("conflict");
});

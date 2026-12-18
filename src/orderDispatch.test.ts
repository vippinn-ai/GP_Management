import { it, expect } from "vitest";
import { nextWrites, orderKey } from "./orderDispatch";
import type { OperationalMutation } from "./operationalSync";

const start = {kind:"startSession",entityType:"session",entityId:"one",id:"start",status:"pending"} as OperationalMutation;
const line: OperationalMutation = {...start,kind:"addSessionItem",id:"line"};
const other = {...start,entityId:"two",id:"other"};
const tab: OperationalMutation = {...start,entityType:"customer_tab",kind:"openCustomerTab",id:"tab"};
it("orders writes on each order and allows an unrelated tab and game",()=>{
  expect(nextWrites([start,line,other,tab],new Set())).toEqual([start,other,tab]);
  expect(nextWrites([start,line,other,tab],new Set([orderKey(start)]))).toEqual([other,tab]);
  expect(nextWrites([line],new Set())).toEqual([line]);
});
it.each(["failed","conflict","syncing"] as const)("does not pass a %s predecessor",status=>{
  expect(nextWrites([{...start,status,retryPolicy:"manual"},line,other],new Set())).toEqual([other]);
});

import { canRetryFromSyncPanel, canViewPendingMutation, rebasePendingMutations, reviewStoredOrder } from "./operationalSync";
import type { AppData } from "./types";

it("retains old intent without replay or an optimistic overlay when venue or revision is unknown",()=>{
  for (const entry of [start, {...line,kind:"rejectSession",organizationId:"venue"} as OperationalMutation]) {
    const held=reviewStoredOrder({...entry,userId:"cashier"});
    expect(held.status).toBe("failed");
    expect(canRetryFromSyncPanel(held)).toBe(false);
    expect(nextWrites([held,line,other],new Set())).toEqual([other]);
    const viewer={userId:"cashier",organizationId:"venue"};
    expect(canViewPendingMutation(held,viewer)).toBe(true);
    expect(canViewPendingMutation(held,{...viewer,userId:"other"})).toBe(false);
    expect(rebasePendingMutations({} as AppData,[held],viewer).pendingMutations).toEqual([held]);
  }
  const valid={...start,organizationId:"venue"};
  expect(reviewStoredOrder(valid)).toBe(valid);
});

it("orders a restored rejection with earlier and later changes to the same game",()=>{
  const close={...start,id:"close",kind:"rejectSession",organizationId:"venue",rejectionRevision:"pinned"} as OperationalMutation;
  expect(nextWrites([line,close,other],new Set())).toEqual([line,other]);
  expect(nextWrites([close,line,other],new Set())).toEqual([close,other]);
  expect(nextWrites([{...close,status:"failed",retryPolicy:"manual"},line,other],new Set())).toEqual([other]);
});

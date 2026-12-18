import { expect, it, vi } from "vitest";
import { changedOrders, receiptQuery, watchFloor } from "./orderRecovery";
import type { OperationalMutation } from "../operationalSync";
import type { AppData } from "../types";

it("repairs only changed, new and missing live orders including unbilled hops",()=>{
  const rev="2026-12-18T11:11:11.000001Z";
  const data={sessions:[{id:"old",status:"closed"},{id:"hop",status:"closed",closeDisposition:"hopped"},
    {id:"same",status:"active",remoteRevision:rev},{id:"newer",status:"paused",remoteRevision:rev}],
    customerTabs:[{id:"food",status:"open",remoteRevision:rev}]} as AppData;
  expect(changedOrders(data,{sessions:{same:rev.replace("Z","+00:00"),newer:rev.replace("1Z","2Z")},tabs:{next:rev}}))
    .toEqual({sessionIds:["hop","newer"],customerTabIds:["food","next"]});
  expect(()=>changedOrders(data,{sessions:{},tabs:null})).toThrow();
});
it("looks up legacy receipts by the original audit, actor, order and command",()=>{
  const entry={userId:"a",id:"m",status:"failed",kind:"rejectSession",entityId:"s",
    payload:{auditLog:{id:"audit",userId:"a",entityId:"s"}}} as OperationalMutation;
  expect(receiptQuery(entry,"org","a")).toEqual({p_id:"m",p_org:"org",p_entity:"s",p_audit:"audit",p_kind:"rejectSession"});
  expect(receiptQuery(entry,"org","b")).toBeUndefined();
  expect(receiptQuery({...entry,organizationId:"other"},"org","a")).toBeUndefined();
  expect(receiptQuery({...entry,status:"pending"},"org","a")).toBeUndefined();
});

it("checks a visible floor within two seconds, skips overlap and escalates repeated outages",async()=>{
  vi.useFakeTimers();
  let resolve!: () => void;
  const check=vi.fn(async(): Promise<void>=>{throw Error("service unavailable");})
    .mockImplementationOnce(()=>new Promise<void>(done=>{resolve=done;}));
  const fail=vi.fn();
  const stop=watchFloor(check,fail);
  try {
    await vi.advanceTimersByTimeAsync(2000);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6000);
    expect(check).toHaveBeenCalledTimes(1);
    resolve();
    await Promise.resolve();
    window.dispatchEvent(new Event("online"));
    await Promise.resolve();
    expect(fail).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(fail).toHaveBeenCalledOnce();
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(check).toHaveBeenCalledTimes(3);
  } finally {stop(); vi.useRealTimers();}
});

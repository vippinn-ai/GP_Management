import {it, expect} from "vitest";
import {missingEvents, recentIds} from "./posChanges";

it("catches up in order, including first login and socket overlap", () => {
  const recent = recentIds(["3","2","1"]);
  expect(missingEvents(null,recent,new Set(["2"]))).toEqual(["1","3"]);
  expect(missingEvents("1",recent,new Set())).toEqual(["2","3"]);
  expect(missingEvents("3",recent,new Set())).toEqual([]);
});
it("requires normalized recovery when changes have fallen out of history", () => {
  expect(missingEvents("lost",["a"],new Set())).toBeNull();
  expect(missingEvents(null,Array.from({length:16},(_,i)=>String(i)),new Set())).toBeNull();
  expect(() => recentIds(["a","a"])).toThrow();
});

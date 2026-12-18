import { expect, it } from "vitest";
import { venueStaff } from "./venueStaff";
import type { User } from "../types";

it("uses venue roles for cashiers and hides users without membership",()=>{
  const profile: User = {id:"a",name:"A",username:"a",role:"admin",active:true,tabPermissions:["settings"]};
  const users=venueStaff([profile,{...profile,id:"b"},{...profile,id:"c",active:false},{...profile,id:"d"}],[
    {user_id:"a",role:"receptionist",active:true},
    {user_id:"b",role:"manager",active:false},
    {user_id:"c",role:"admin",active:true}
  ]);
  expect(users.map(u=>[u.id,u.role,u.active,u.tabPermissions])).toEqual([
    ["a","receptionist",true,undefined],["b","manager",false,undefined],["c","admin",false,["settings"]]
  ]);
});

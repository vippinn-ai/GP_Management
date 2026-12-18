import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
export async function race({a,b,m,org,id,call,floor,close,reject}){
  async function competing(fn,commands,reason){
    const start=performance.now();
    const response=await Promise.all([a,b].map((who,i)=>who.client.rpc(fn,{payload:commands[i]})));
    console.log(fn,"pair",Math.round(performance.now()-start),"ms",response.map(r=>r.error?.message??"saved"));
    assert.equal(response.filter(r=>!r.error).length,1);
    assert.match(response.find(r=>r.error).error.message,reason);
    return response.findIndex(r=>!r.error);
  }
  const due="race-due";
  const settle=[0,1].map(i=>({organization_id:org,mutation_id:id("pay-"+i),mutation_kind:"settlePendingBills",entity_type:"bill",entity_id:due,
    payload:{bill_updates:[{id:due,billNumber:"F131-DUE",status:"issued",subtotal:100,totalDiscountAmount:0,billDiscountAmount:0,roundOffAmount:0,total:100,
      amountPaid:100,amountDue:0,settledAt:new Date().toISOString(),paymentMode:"cash"}],
      payments:[{id:id("collection-"+i),billId:due,mode:"cash",amount:100}],
      bill_expectations:[{billId:due,expectedStatus:"pending",expectedAmountPaid:0,expectedAmountDue:100}],
      audit_logs:[{id:id("payment-audit-"+i),action:"bill_settled",entityType:"bill",entityId:due,message:"QA cash"}]}}));
  const item=id("water");
  const sku={organization_id:org,mutation_id:randomUUID(),mutation_kind:'createInventoryItem',entity_type:'inventory_item',entity_id:item,
    payload:{audit_log_id:randomUUID(),item:{name:'QA water '+item,category:'Drinks',price:40,stockQty:1,lowStockThreshold:1,
      unit:'piece',isReusable:false,sellBaseItem:true,saleVariants:[]}}};
  const tabs=[id("tab-a"),id("tab-b")];
  const cmd=(i,kind,action,body)=>({organization_id:org,mutation_kind:kind,mutation_id:kind+tabs[i],user_id:[a,b][i].id,entity_type:"customer_tab",entity_id:tabs[i],
    payload:{...body,auditLog:{id:action+tabs[i],action,entityType:"customer_tab",entityId:tabs[i],userId:[a,b][i].id,createdAt:new Date().toISOString(),message:"QA"}}});
  await Promise.all([call(m,"commit_inventory_item_creation",sku),...[a,b].map((user,i)=>call(user,"open_customer_tab",
    cmd(i,"openCustomerTab","customer_tab_opened",{tab:{id:tabs[i],customerName:"QA "+i,status:"open",createdAt:new Date().toISOString()}})))]);
  const additions=tabs.map((target,i)=>cmd(i,"addCustomerTabItem","customer_tab_item_added",{customerTabId:target,quantityDelta:1,
    line:{id:"line-"+target,inventoryItemId:item,name:sku.payload.item.name,quantity:1,unitPrice:40,addedAt:new Date().toISOString()}}));
  const checks=await Promise.allSettled([competing("add_customer_tab_item",additions,/available|stock|left/i),
    competing("commit_financial_adjustment_v2",settle,/changed|updated|settled|conflict/i)]);
  for(const result of checks)if(result.status==="rejected")throw result.reason;
  const winner=checks[1].value;
  await call([a,b][winner],"commit_financial_adjustment_v2",settle[winner]);
  const versions=await floor(m);
  await Promise.all([a,b].map((who,i)=>close(who,reject(tabs[i],versions.tabs[tabs[i]],true))));
  console.log("PASS last stock and settlement competition");
}

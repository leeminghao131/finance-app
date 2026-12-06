// Pending estimates are deliberately NOT part of the confirmed ledger.
// Only independent create operations can be batched without a server ID/version
// dependency. Existing-record mutations and debt settlements remain serialized.
import {validateV3LegacyOperation} from "./financeV3LegacyService.js";
import {previewV3Split} from "./financeV3SplitCore.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3AccountMethod} from "./financeV3Reports.js";
export const V3_OFFLINE_CREATE_LIMIT=50;
export const isV3IndependentCreate=kind=>["record.create","transfer.create","split.create"].includes(kind);
export function canStageIndependentV3Creates(queue){
 return !!queue&&Array.isArray(queue.outstanding)&&queue.outstanding.length<V3_OFFLINE_CREATE_LIMIT&&queue.outstanding.every(o=>isV3IndependentCreate(o.kind)&&o.status==="pending"&&o.attempts===0&&o.lastError===null&&o.dependencies.length===0);
}
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n))throw Error("Pending projection precision exceeded");return n===0?0:n;};
export function projectV3PendingCreates(queue,{ownerId,asOfDate}){
 requireCalendarDate(asOfDate);
 if(!Array.isArray(queue?.outstanding))throw Error("Complete pending queue required");
 if(queue.outstanding.some(o=>!isV3IndependentCreate(o.kind)||!["pending","syncing","synced"].includes(o.status)))return null;
 const seen=new Set(),accounts=new Map();
 let incomeMinor=0,expenseMinor=0,cashMinor=0,receivableMinor=0,payableMinor=0,futureCount=0;
 function move(method,minor){const key=v3AccountMethod(method);if(!key)throw Error("Invalid pending payment account");accounts.set(key,add(accounts.get(key)??0,minor));cashMinor=add(cashMinor,minor);}
 for(const o of queue.outstanding){
  if(o.ownerId!==ownerId||seen.has(o.id))throw Error("Invalid pending owner or identity");
  seen.add(o.id);
  if(o.kind==="split.create"){
   const p=o.intent;
   if(p.ownerId!==ownerId||p.kind!==o.kind||p.currency!=="MYR")throw Error("Invalid pending split");
   requireCalendarDate(p.date);const s=previewV3Split(p);
   if(p.date>asOfDate){futureCount++;continue;}
   expenseMinor=add(expenseMinor,s.personalExpenseMinor);receivableMinor=add(receivableMinor,s.receivableMinor);payableMinor=add(payableMinor,s.payableMinor);
   for(const payment of p.payments.filter(x=>x.payerId==="self"))move(payment.methodId,-payment.minor);
  }else{
   const p=validateV3LegacyOperation(o.intent,ownerId),v=p.value;
   if(p.kind!==o.kind||p.operationId!==o.id)throw Error("Pending command identity mismatch");
   if(v.date>asOfDate){futureCount++;continue;}
   if(o.kind==="transfer.create"){move(v.fromMethod,-v.amountMinor);move(v.toMethod,v.amountMinor);}
   else if(v.type==="income"){incomeMinor=add(incomeMinor,v.amountMinor);move(v.method,v.amountMinor);}
   else {expenseMinor=add(expenseMinor,v.amountMinor);move(v.method,-v.amountMinor);}
  }
 }
 if(cashMinor!==add(add(incomeMinor,-expenseMinor),add(payableMinor,-receivableMinor)))throw Error("Pending projection conservation failed");
 return {count:seen.size,futureCount,asOfDate,incomeMinor,expenseMinor,cashMinor,receivableMinor,payableMinor,accounts:[...accounts].map(([method,minor])=>({method,minor}))};
}

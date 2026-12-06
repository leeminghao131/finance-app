// V3 TEST-only Activity command transport. Stable ID and frozen operation receipt.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid,validateV3Contacts} from "./financeV3Contacts.js";
import {validActivityTitle,validActivityBudget} from "./financeActivity.js";
import {cents} from "./financeStage1Analytics.js";
import {normalizeV3Activity,planV3ActivityTransition} from "./financeV3Activity.js";
const MAX=99999999999999;
const common=["ownerId","operationId","activityId","expectedVersion","kind"];
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const canonical=v=>{
 if(v===null||typeof v==="string"||typeof v==="boolean"||Number.isSafeInteger(v))return JSON.stringify(v);
 if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
 if(v&&Object.getPrototypeOf(v)===Object.prototype)return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
 throw Error("Unsupported Activity command value");
};
async function verifyOwner(client,target,ownerId){
 v3Uuid(ownerId,"owner ID");if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("V3 Activity is TEST only");
 const {data,error}=await client.auth.getUser();if(error)throw error;
 if(data?.user?.id!==ownerId)throw Error("Activity owner not authenticated");
}
export function validateV3ActivityOperation(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!p||p.ownerId!==ownerId)throw Error("Activity operation owner mismatch");
 v3Uuid(p.activityId,"Activity ID");v3Uuid(p.operationId,"operation ID");
 if(["activity.plan","activity.edit"].includes(p.kind)){
  if(!exact(p,[...common,"title","budgetMinor","plannedMonth","plannedOn","defaultCurrency","contactIds"])||(p.kind==="activity.plan"?p.expectedVersion!==0:!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<1||p.expectedVersion>=MAX)||typeof p.title!=="string"||p.title!==validActivityTitle(p.title)||/[\u0000-\u001f\u007f]/u.test(p.title))throw Error("Invalid planned Activity operation");
  if(p.budgetMinor!==null&&(!Number.isSafeInteger(p.budgetMinor)||p.budgetMinor<=0||p.budgetMinor>MAX))throw Error("Invalid budget");
  if(p.plannedMonth===null){if(p.kind==="activity.plan"||p.plannedOn!==null)throw Error("Invalid planned month");}else{if(typeof p.plannedMonth!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(p.plannedMonth))throw Error("Invalid planned month");requireCalendarDate(p.plannedMonth+"-01");}
  if(p.plannedOn!==null&&(requireCalendarDate(p.plannedOn).slice(0,7)!==p.plannedMonth))throw Error("Planned date must be in planned month");
  if(typeof p.defaultCurrency!=="string"||!/^[A-Z]{3}$/.test(p.defaultCurrency))throw Error("Invalid default currency");
  if(!Array.isArray(p.contactIds)||p.contactIds.length>199||new Set(p.contactIds).size!==p.contactIds.length)throw Error("Invalid Activity contacts");
  for(const id of p.contactIds)v3Uuid(id,"Activity contact");
 }else if(p.kind==="activity.transition"){
  if(!exact(p,[...common,"nextStatus","date"])||!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<1||p.expectedVersion>=MAX||!["active","paused","finished"].includes(p.nextStatus))throw Error("Invalid Activity transition operation");
  requireCalendarDate(p.date);
 }else throw Error("Unsupported Activity operation");
 return structuredClone(p);
}
export function buildV3PlanActivity(draft,{ownerId,contacts,supportedCurrencies}){
 if(draft?.ownerId!==ownerId)throw Error("Activity owner mismatch");
 if(!Array.isArray(supportedCurrencies)||!supportedCurrencies.includes(draft.defaultCurrency))throw Error("Unsupported Activity currency");
 const rows=validateV3Contacts(contacts,ownerId),allowed=new Set(rows.filter(c=>!c.archivedAt).map(c=>c.id));
 if(!Array.isArray(draft.contactIds)||draft.contactIds.some(id=>!allowed.has(id)))throw Error("Activity contact not available");
 const budget=validActivityBudget(draft.budget);
 return validateV3ActivityOperation({ownerId,operationId:draft.operationId,activityId:draft.activityId,expectedVersion:0,kind:"activity.plan",title:validActivityTitle(draft.title),budgetMinor:budget===null?null:cents(budget),plannedMonth:draft.plannedMonth,plannedOn:draft.plannedOn??null,defaultCurrency:draft.defaultCurrency,contactIds:[...draft.contactIds].sort()},ownerId);
}
export function buildV3ActivityEdit(draft,{ownerId,activities,contacts,supportedCurrencies}){
 if(draft?.ownerId!==ownerId||!Array.isArray(activities))throw Error("Complete owner Activities required");
 const current=activities.find(a=>a.id===draft.activityId&&a.userId===ownerId);
 if(!current||current.version!==draft.expectedVersion)throw Error("Activity revision conflict");
 if(!Array.isArray(supportedCurrencies)||!supportedCurrencies.includes(draft.defaultCurrency))throw Error("Unsupported Activity currency");
 const allowed=new Set(validateV3Contacts(contacts,ownerId).filter(c=>!c.archivedAt||current.contactIds.includes(c.id)).map(c=>c.id));
 if(!Array.isArray(draft.contactIds)||draft.contactIds.some(id=>!allowed.has(id)))throw Error("Activity contact not available");
 const budget=validActivityBudget(draft.budget),plannedMonth=draft.plannedMonth??null;
 if(current.status==="planned"&&!plannedMonth)throw Error("Planned Activity requires month");
 return validateV3ActivityOperation({ownerId,operationId:draft.operationId,activityId:current.id,expectedVersion:current.version,kind:"activity.edit",title:validActivityTitle(draft.title),budgetMinor:budget===null?null:cents(budget),plannedMonth,plannedOn:draft.plannedOn??null,defaultCurrency:draft.defaultCurrency,contactIds:[...draft.contactIds].sort()},ownerId);
}
export function buildV3ActivityTransition(draft,{ownerId,activities,asOfDate}){
 if(draft?.ownerId!==ownerId||!Array.isArray(activities))throw Error("Complete owner Activities required");
 if(requireCalendarDate(draft.date)>requireCalendarDate(asOfDate))throw Error("Future actual Activity transition");
 const current=activities.find(a=>a.id===draft.activityId);
 planV3ActivityTransition(current,{ownerId,expectedVersion:draft.expectedVersion,nextStatus:draft.nextStatus,day:draft.date,activities});
 return validateV3ActivityOperation({ownerId,operationId:draft.operationId,activityId:draft.activityId,expectedVersion:draft.expectedVersion,kind:"activity.transition",nextStatus:draft.nextStatus,date:draft.date},ownerId);
}
export function verifyV3ActivityReceipt(command,receipt,{ownerId,contacts}){
 const p=validateV3ActivityOperation(command,ownerId);
 if(!receipt||receipt.status!=="committed"||receipt.ownerId!==ownerId||receipt.operationId!==p.operationId||receipt.activityId!==p.activityId||canonical(receipt.payload)!==canonical(p))throw Error("Unverified Activity operation receipt");
 const raw=receipt.result;
 const result=normalizeV3Activity(raw,{ownerId,contactRows:contacts,supportedCurrencies:[raw?.default_currency??"MYR"]});
 if(result.id!==p.activityId||result.version!==p.expectedVersion+1)throw Error("Activity result identity or version mismatch");
 if(["activity.plan","activity.edit"].includes(p.kind)){
  if((p.kind==="activity.plan"&&result.status!=="planned")||result.title!==p.title||(result.budget===null?null:cents(result.budget))!==p.budgetMinor||result.plannedMonth!==p.plannedMonth||result.plannedOn!==p.plannedOn||result.defaultCurrency!==p.defaultCurrency||canonical([...result.contactIds].sort())!==canonical([...p.contactIds].sort()))throw Error("Planned Activity receipt mismatch");
 }else if(result.status!==p.nextStatus||(result.endedOn!==null&&result.endedOn!==p.date)||result.startedOn>p.date)throw Error("Activity transition receipt mismatch");
 return {status:"committed",ownerId,operationId:p.operationId,activityId:p.activityId,payload:p,result:structuredClone(raw)};
}
export function decodeV3ActivityOperationRow(row,{ownerId,contacts}){
 if(row?.user_id!==ownerId||row.id!==row.payload?.operationId||row.activity_id!==row.payload?.activityId||typeof row.created_at!=="string"||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved Activity operation");
 return verifyV3ActivityReceipt(row.payload,{status:"committed",ownerId,operationId:row.id,activityId:row.activity_id,payload:row.payload,result:row.result},{ownerId,contacts});
}
export async function submitV3ActivityOperationTest(client,{target,ownerId,command,contacts}){
 const p=validateV3ActivityOperation(command,ownerId);
 await verifyOwner(client,target,ownerId);
 const {data,error}=await client.rpc("finance_v3_apply_activity_operation",{p_payload:structuredClone(p)});
 if(error)throw error;
 const receipt=verifyV3ActivityReceipt(p,data,{ownerId,contacts});
 await verifyOwner(client,target,ownerId);
 return receipt;
}

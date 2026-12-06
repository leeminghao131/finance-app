// TEST-only atomic budget and expected-income settings operation protocol.
// Frozen versions are taken from the editor-opening snapshot, never silently
// rebased onto a newer cloud revision.
import {v3Uuid} from "./financeV3Contacts.js";
import {requireCalendarDate,calendarMonthEnd} from "./financeCalendar.js";
import {normalizeBudgetsInput} from "./financeInsights.js";
import {validateSavingsGoals} from "./financePlanning.js";
import {cents,validateSavedFilters} from "./financeStage1Analytics.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
const MAX=99999999999999,keys=["ownerId","operationId","kind","expectedVersion","month","value"];
const exact=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
const same=(a,b)=>canonical(a)===canonical(b);
export const V3_SETTINGS_KINDS=["budget.month","budget.template","forecast.plans","options.custom","goals.savings","filters.saved"];
function text(v,max){return typeof v==="string"&&v.trim()===v&&v.length>0&&[...v].length<=max&&!/[\u0000-\u001f\u007f]/u.test(v);}
function validatedBudget(v){
 if(!v||Object.getPrototypeOf(v)!==Object.prototype||Object.keys(v).length>300)throw Error("Invalid budget object");
 for(const [k,value] of Object.entries(v)){
  if(!text(k,120)||typeof value!=="string"||(value!==""&&(!/^(0|[1-9][0-9]*)\.\d{2}$/.test(value)||cents(value)>MAX)))throw Error("Invalid canonical budget category or amount");
 }
 return structuredClone(v);
}
function validatedPlans(v){
 if(!Array.isArray(v)||v.length>200)throw Error("Invalid expected income list");
 const seen=new Set();
 for(const p of v){
  if(!exact(p,["id","date","amount","note"])||!text(p.id,120)||seen.has(p.id)||typeof p.amount!=="number"||cents(p.amount)<=0||cents(p.amount)>MAX||typeof p.note!=="string"||[...p.note].length>300)throw Error("Invalid expected income");
  requireCalendarDate(p.date);seen.add(p.id);
 }
 return structuredClone(v);
}
export const V3_SETTINGS_FIELDS={"budget.month":"category_budgets","budget.template":"category_budgets","forecast.plans":"forecast_plans","options.custom":"custom_options","goals.savings":"savings_goals","filters.saved":"saved_filters"};
const optionKeys=["expenseCategories","incomeCategories","expenseMethods","incomeMethods"];
function validatedOptions(v){
 if(!exact(v,optionKeys))throw Error("Invalid custom option fields");
 for(const k of optionKeys){const a=v[k];if(!Array.isArray(a)||a.length>200||a.some(x=>!text(x,100))||new Set(a).size!==a.length)throw Error("Invalid or duplicate custom option");}
 return structuredClone(v);
}
function validatedValue(kind,value){
 if(kind==="forecast.plans")return validatedPlans(value);
 if(kind==="options.custom")return validatedOptions(value);
 if(kind==="goals.savings"){const out=validateSavingsGoals(value);if(out.some(g=>cents(g.target)>MAX||cents(g.saved)>MAX))throw Error("Goal exceeds precision");return out;}
 if(kind==="filters.saved")return validateSavedFilters(value);
 return validatedBudget(value);
}
export function validateV3SettingsOperation(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!exact(p,keys)||p.ownerId!==ownerId||!V3_SETTINGS_KINDS.includes(p.kind)||!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<0||p.expectedVersion>=MAX)throw Error("Invalid settings operation");
 v3Uuid(p.operationId,"operation ID");
 if(p.kind==="budget.month"){calendarMonthEnd(p.month);}else if(p.month!==null)throw Error("Unexpected month");
 const value=validatedValue(p.kind,p.value);
 if(!same(value,p.value))throw Error("Noncanonical settings value");
 return {...structuredClone(p),value};
}
export function buildV3SettingsOperation({snapshot,kind,operationId,month=null,value}){
 if(snapshot?.authoritySchema!==1||snapshot.settingsAuthority!==1||!Array.isArray(snapshot.settingsOperations))throw Error("Verified settings authority required");
 const row=kind==="budget.month"?snapshot.legacy.monthRows.find(r=>r.month===month):snapshot.legacy.settingsRow;
 const expectedVersion=row?Number(row.version):0;
 const normalized=validatedValue(kind,kind.startsWith("budget.")?normalizeBudgetsInput(value):value);
 return validateV3SettingsOperation({ownerId:snapshot.ownerId,operationId,kind,expectedVersion,month,value:normalized},snapshot.ownerId);
}
export function verifyV3SettingsReceipt(p,r,ownerId){
 const command=validateV3SettingsOperation(p,ownerId);
 if(!r||r.status!=="committed"||r.ownerId!==ownerId||r.operationId!==command.operationId||!same(command,r.payload)||!exact(r.result,["version","kind","month","value"])||r.result.version!==command.expectedVersion+1||r.result.kind!==command.kind||r.result.month!==command.month||!same(r.result.value,command.value))throw Error("Unverified settings receipt");
 return {status:"committed",ownerId,operationId:command.operationId,payload:command,result:structuredClone(r.result)};
}
export function decodeV3SettingsOperation(row,ownerId){
 if(row?.user_id!==ownerId||row.id!==row.payload?.operationId||Number(row.version)!==row.result?.version||typeof row.created_at!=="string"||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved settings operation");
 return verifyV3SettingsReceipt(row.payload,{status:"committed",ownerId,operationId:row.id,payload:row.payload,result:row.result},ownerId);
}
export function verifyV3SettingsHistory(operations,{ownerId,legacy}){
 if(!Array.isArray(operations))throw Error("Complete settings operation history required");
 const seen=new Set(),versions=new Set();
 for(const op of operations){
  const r=verifyV3SettingsReceipt(op?.payload,op,ownerId),p=r.payload;
  const row=p.kind==="budget.month"?legacy.monthRows.find(x=>x.month===p.month):legacy.settingsRow;
  const key=(p.kind==="budget.month"?"month:"+p.month:"settings")+":"+r.result.version;
  if(seen.has(r.operationId)||versions.has(key)||!row||Number(row.version)<r.result.version)throw Error("Settings operation history exceeds current authority");
  // When this operation is the current revision, its changed field MUST match.
  // Later original or V3 writers may legitimately have advanced the version.
  const field=V3_SETTINGS_FIELDS[p.kind];
  if(Number(row.version)===r.result.version&&!same(row[field],r.result.value))throw Error("Settings receipt disagrees with current revision");
  seen.add(r.operationId);versions.add(key);
 }
 return operations;
}
export async function submitV3SettingsOperationTest(client,{target,ownerId,command}){
 const p=validateV3SettingsOperation(command,ownerId);
 async function verify(){
  if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Settings operations are TEST only");
  const {data,error}=await client.auth.getUser();if(error)throw error;
  if(data?.user?.id!==ownerId)throw Error("Settings owner not authenticated");
 }
 await verify();
 const {data,error}=await client.rpc("finance_v3_apply_settings_operation",{p_payload:structuredClone(p)});
 if(error)throw error;
 const r=verifyV3SettingsReceipt(p,data,ownerId);await verify();return r;
}

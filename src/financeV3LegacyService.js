// Original legacy entities remain the only record/transfer authority.
// The append-only operation log is an idempotency and audit journal, NOT a ledger.
import {v3Uuid} from "./financeV3Contacts.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {freezeV3SplitActivity,validateV3SplitActivityFields} from "./financeV3Activity.js";
import {parseV3DraftMinor} from "./financeV3SplitDraft.js";
import {cents} from "./financeStage1Analytics.js";
import {makeFxSnapshot,normalizeFxRate} from "./financeFx.js";
import {v3AccountMethod} from "./financeV3Reports.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
const MAX=99999999999999;
export const V3_LEGACY_KINDS=["record.create","record.edit","record.trash","record.restore","record.relink","transfer.create","transfer.edit","transfer.trash","transfer.restore"];
const keys=["ownerId","operationId","kind","entityId","expectedVersion","value","activityMode","activityId","activityVersion"];
const stateKeys=["entityId","version","deleted","value","fxCurrency"];
const exact=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
const same=(a,b)=>canonical(a)===canonical(b);
const validText=(s,max)=>typeof s==="string"&&s.trim()===s&&[...s].length>0&&[...s].length<=max&&!/[\u0000-\u001f\u007f]/u.test(s);
function entityId(source,id){
 if(source==="record"){
  if(typeof id!=="string"||!(/^[1-9][0-9]{0,18}$/).test(id)||BigInt(id)>9223372036854775807n)throw Error("Invalid original record ID");
  return id;
 }
 return v3Uuid(id,"transfer ID");
}
const stripDecimal=s=>String(s).includes(".")?String(s).replace(/0+$/,"").replace(/\.$/,""):String(s);
const fxKeys=["currency","foreignAmount","rate","rateDate","provider"];
export function originalV3FxEvidence(row){
 if(!row?.fx_currency)return null;
 const evidence={currency:row.fx_currency,foreignAmount:stripDecimal(row.fx_amount),rate:normalizeFxRate(row.fx_rate),rateDate:row.fx_rate_date,provider:row.fx_provider};
 return validateOriginalFx(evidence,row.date,cents(row.amount));
}
export function validateOriginalFx(fx,date,amountMinor){
 if(!exact(fx,fxKeys)||typeof fx.foreignAmount!=="string"||typeof fx.rate!=="string"||
  !/^\d+(?:\.\d{1,3})?$/.test(fx.foreignAmount)||!/^\d+(?:\.\d{1,12})?$/.test(fx.rate)||
  stripDecimal(fx.foreignAmount)!==fx.foreignAmount||stripDecimal(fx.rate)!==fx.rate)throw Error("Invalid original FX evidence");
 const safe=makeFxSnapshot({currency:fx.currency,foreignAmount:fx.foreignAmount,recordDate:date,quote:{currency:fx.currency,requestedDate:date,rate:fx.rate,date:fx.rateDate,source:fx.provider}});
 if(cents(safe.amount)!==amountMinor||stripDecimal(safe.fx_amount)!==fx.foreignAmount||stripDecimal(safe.fx_rate)!==fx.rate)throw Error("Original FX amount disagrees with MYR equivalent");
 return structuredClone(fx);
}
function validateValue(source,v,{historical=false}={}){
 const fields=source==="record"?["type","amountMinor","category","method","note","date"]:["amountMinor","fromMethod","toMethod","note","date"];
 if(source==="record"&&!historical&&Object.hasOwn(v??{},"fx"))fields.push("fx");
 if(!exact(v,fields)||!Number.isSafeInteger(v.amountMinor)||v.amountMinor<1||v.amountMinor>MAX||typeof v.note!=="string"||(!historical&&[...v.note].length>1000))throw Error("Invalid original transaction fields");
 requireCalendarDate(v.date);
 if(fields.includes("fx"))validateOriginalFx(v.fx,v.date,v.amountMinor);
 const label=x=>historical?typeof x==="string"&&x.trim().length>0:validText(x,100);
 if(source==="record"&&(!["income","expense"].includes(v.type)||!label(v.category)||!label(v.method)))throw Error("Invalid category, type or payment account");
 if(source==="transfer"&&(!label(v.fromMethod)||!label(v.toMethod)||(historical?v.fromMethod===v.toMethod:v3AccountMethod(v.fromMethod)===v3AccountMethod(v.toMethod))))throw Error("Transfer requires different accounts");
 return structuredClone(v);
}
export function validateV3LegacyOperation(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!exact(p,keys)||p.ownerId!==ownerId||!V3_LEGACY_KINDS.includes(p.kind)||!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<0||p.expectedVersion>=MAX)throw Error("Invalid legacy operation");
 v3Uuid(p.operationId,"operation ID");const [source,act]=p.kind.split(".");
 if(act==="create"){if(p.entityId!==null||p.expectedVersion!==0)throw Error("New entity requires zero revision");}
 else {entityId(source,p.entityId);if(p.expectedVersion<1)throw Error("Invalid original revision");}
 if(["create","edit"].includes(act))validateValue(source,p.value);
 else if(act==="relink")validateLinkProof(p.value);
 else if(p.value!==null)throw Error("Unexpected mutation fields");
 if(p.kind==="record.relink"){if(!["explicit","exclude"].includes(p.activityMode))throw Error("Explicit move or unlink required");validateV3SplitActivityFields(p);if(p.activityId===null&&(!p.value||p.value.removed)||p.activityId!==null&&p.value&&!p.value.removed&&p.value.activityId===p.activityId)throw Error("Activity association is unchanged");}
 else if(p.kind==="record.create"&&p.value.type==="expense")validateV3SplitActivityFields(p);
 else if(p.activityMode!==null||p.activityId!==null||p.activityVersion!==null)throw Error("Unexpected Activity fields");
 return structuredClone(p);
}
export function originalV3EntityState(source,row){
 const value=source==="record"?{type:row.type,amountMinor:cents(row.amount),category:row.category,method:row.method,note:row.note??"",date:row.date}:{amountMinor:cents(row.amount),fromMethod:row.fromMethod,toMethod:row.toMethod,note:row.note??"",date:row.date};
 return {entityId:entityId(source,String(row.id)),version:Number(row.version),deleted:!!row.deleted_at,value:validateValue(source,value,{historical:true}),fxCurrency:source==="record"?row.fx_currency??null:null};
}
function validateLinkProof(l){
 if(l===null)return null;
 if(!exact(l,["id","activityId","version","removed"])||!Number.isSafeInteger(l.version)||l.version<1||l.version>=MAX||typeof l.removed!=="boolean")throw Error("Invalid opening Activity link revision");
 v3Uuid(l.id,"Activity link ID");v3Uuid(l.activityId,"Activity ID");return l;
}
const linkProof=l=>l?{id:l.id,activityId:l.activityId,version:l.version,removed:!!l.removedAt}:null;
function validateState(source,s){
 if(!exact(s,stateKeys)||!Number.isSafeInteger(s.version)||s.version<1||s.version>MAX||typeof s.deleted!=="boolean"||(s.fxCurrency!==null&&(source!=="record"||!(/^[A-Z]{3}$/).test(s.fxCurrency)||s.fxCurrency==="MYR")))throw Error("Unverified original entity state");
 entityId(source,s.entityId);validateValue(source,s.value,{historical:true});return s;
}
function findEntity(legacy,source,id){
 const rows=source==="record"?[...legacy.records,...legacy.deletedRecords]:[...legacy.transfers,...legacy.deletedTransfers];
 const found=rows.filter(r=>String(r.id)===id);
 if(found.length!==1)throw Error("Original entity missing or duplicated");
 return found[0];
}
export function buildV3LegacyOperation({snapshot,kind,operationId,entityId:id=null,draft=null,amountMode="rm",activitySelection,fxSnapshot=null}){
 if(snapshot?.authoritySchema!==1||snapshot.legacyOperationAuthority!==1||!Array.isArray(snapshot.legacyOperations)||!V3_LEGACY_KINDS.includes(kind))throw Error("Verified original transaction authority required");
 const ownerId=snapshot.ownerId,[source,act]=kind.split(".");
 const row=act==="create"?null:findEntity(snapshot.legacy,source,id);
 if(row&&(act==="restore"?!row.deleted_at:!!row.deleted_at))throw Error("Original deletion state changed");
 let value=null,association={activityMode:null,activityId:null,activityVersion:null};
 if(["create","edit"].includes(act)){
  if(!draft||typeof draft.amount!=="string")throw Error("Enter an amount");
  if(fxSnapshot&&source!=="record")throw Error("FX is only supported for ordinary income and expense");
  const amountMinor=fxSnapshot?cents(fxSnapshot.amount):amountMode==="cents"?parseV3DraftMinor(draft.amount,{digits:0,allowZero:false}):amountMode==="rm"?parseV3DraftMinor(draft.amount,{allowZero:false}):(()=>{throw Error("Unknown amount input mode")})();
  value=source==="record"?{type:draft.type,amountMinor,category:draft.category,method:draft.method,note:String(draft.note??""),date:draft.date}:{amountMinor,fromMethod:draft.fromMethod,toMethod:draft.toMethod,note:String(draft.note??""),date:draft.date};
  if(fxSnapshot)value.fx=originalV3FxEvidence({...fxSnapshot,date:value.date});
  if(fxSnapshot&&!value.fx)throw Error("Missing original FX evidence");
  if(row&&source==="record"&&(row.type!==value.type||Boolean(row.fx_currency)!==Boolean(value.fx)))throw Error("Original type or FX details require their dedicated editor");
  if(row?.fx_currency&&row.fx_currency===value.fx?.currency&&row.date===value.date){const old=originalV3FxEvidence(row);if(old.rate!==value.fx.rate||old.rateDate!==value.fx.rateDate||old.provider!==value.fx.provider)throw Error("Original locked reference rate cannot be replaced");}
  if(kind==="record.create"&&value.type==="expense")association=freezeV3SplitActivity({ownerId,activities:snapshot.legacy.activities,selection:activitySelection});
 }
 if(act==="relink"){
  if(row.type!=="expense"||!["explicit","exclude"].includes(activitySelection?.mode))throw Error("Choose an explicit destination or unlink an active Expense");
  value=linkProof(snapshot.legacy.activityLinks.find(l=>String(l.recordId)===id));
  association=freezeV3SplitActivity({ownerId,activities:snapshot.legacy.activities,selection:activitySelection});
 }
 return validateV3LegacyOperation({ownerId,operationId,kind,entityId:act==="create"?null:id,expectedVersion:row?Number(row.version):0,value,...association},ownerId);
}
export function verifyV3LegacyReceipt(p,r,ownerId){
 const cmd=validateV3LegacyOperation(p,ownerId),[source,act]=cmd.kind.split("."),result=r?.result,fx=cmd.value?.fx??null;
 const expectedResultKeys=act==="relink"?["before","after","activityId","linkId","linkBefore","linkAfter"]:["before","after","activityId","linkId"];
 if(fx)expectedResultKeys.push("fxBefore","fxAfter");
 const value=fx?Object.fromEntries(Object.entries(cmd.value).filter(([k])=>k!=="fx")):cmd.value;
 if(r?.status!=="committed"||r.ownerId!==ownerId||r.operationId!==cmd.operationId||!same(cmd,r.payload)||!exact(result,expectedResultKeys))throw Error("Unverified original transaction receipt");
 const after=validateState(source,result.after);
 if(after.version!==cmd.expectedVersion+1||after.deleted!==(act==="trash")||result.activityId!==cmd.activityId)throw Error("Original receipt revision or status mismatch");
 if(result.activityId!==null)v3Uuid(result.linkId,"Activity link ID");else if(result.linkId!==null)throw Error("Unexpected Activity link");
 if(fx){if(after.fxCurrency!==fx.currency||!same(validateOriginalFx(result.fxAfter,after.value.date,after.value.amountMinor),fx))throw Error("Unverified original FX receipt");}
 if(act==="create"){if(result.before!==null||after.fxCurrency!==(fx?.currency??null)||!same(after.value,value)||fx&&result.fxBefore!==null)throw Error("Unverified new original transaction");}
 else{
  const before=validateState(source,result.before);
  if(before.entityId!==cmd.entityId||after.entityId!==cmd.entityId||before.version!==cmd.expectedVersion||before.deleted!==(act==="restore")||!fx&&before.fxCurrency!==after.fxCurrency)throw Error("Unverified original entity revision");
  if(act==="edit"){if((fx?!before.fxCurrency:before.fxCurrency!==null)||!same(after.value,value)||(source==="record"&&before.value.type!==after.value.type))throw Error("Unverified original edit");
   if(fx){const old=validateOriginalFx(result.fxBefore,before.value.date,before.value.amountMinor);if(old.currency!==before.fxCurrency||old.currency===fx.currency&&before.value.date===after.value.date&&(old.rate!==fx.rate||old.rateDate!==fx.rateDate||old.provider!==fx.provider))throw Error("Unverified previous FX evidence");}}
  else if(!same(before.value,after.value))throw Error(act==="relink"?"Activity reassociation changed financial data":"Soft deletion changed financial data");
  if(act==="relink"){
   const old=validateLinkProof(result.linkBefore),next=validateLinkProof(result.linkAfter);
   if(before.value.type!=="expense"||!same(old,cmd.value)||!next||next.version!==(old?.version??0)+1||old&&next.id!==old.id||next.removed!==(cmd.activityId===null)||next.activityId!==(cmd.activityId??old?.activityId)||cmd.activityId!==null&&result.linkId!==next.id)throw Error("Unverified Activity reassociation");
  }
 }
 return {status:"committed",ownerId,operationId:cmd.operationId,payload:cmd,result:structuredClone(result)};
}
export function decodeV3LegacyOperation(row,ownerId){
 if(row?.user_id!==ownerId||row.id!==row.payload?.operationId||Number(row.version)!==row.result?.after?.version||typeof row.created_at!=="string"||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved original operation");
 return verifyV3LegacyReceipt(row.payload,{status:"committed",ownerId,operationId:row.id,payload:row.payload,result:row.result},ownerId);
}
export function verifyV3LegacyHistory(ops,{ownerId,legacy}){
 if(!Array.isArray(ops))throw Error("Complete original operation history required");
 const ids=new Set(),versions=new Set();
 const entities=new Map();
 for(const [source,rows] of [["record",[...legacy.records,...legacy.deletedRecords]],["transfer",[...legacy.transfers,...legacy.deletedTransfers]]]){
  for(const row of rows){const key=source+":"+String(row.id);if(entities.has(key))throw Error("Duplicate original identity");entities.set(key,row);}
 }
 const links=new Map(legacy.activityLinks.map(l=>[l.id,l]));
 for(const op of ops){
  const r=verifyV3LegacyReceipt(op?.payload,op,ownerId),a=r.result.after,source=r.payload.kind.split(".")[0],key=source+":"+a.entityId,revision=key+":"+a.version,row=entities.get(key);
  if(ids.has(r.operationId)||versions.has(revision)||!row||Number(row.version)<a.version)throw Error("Original operation history exceeds current authority");
  if(Number(row.version)===a.version&&(!same(originalV3EntityState(source,row),a)||r.payload.value?.fx&&!same(originalV3FxEvidence(row),r.result.fxAfter)))throw Error("Original receipt disagrees with current revision");
  if(r.result.activityId!==null||r.payload.kind==="record.relink"){const proof=r.result.linkAfter,l=links.get(proof?.id??r.result.linkId);if(!l||l.userId!==ownerId||l.recordId!==a.entityId||proof&&(l.version<proof.version||l.version===proof.version&&!same(linkProof(l),proof)))throw Error("Original Activity link history missing or regressed");}
  ids.add(r.operationId);versions.add(revision);
 }
 return ops;
}
export async function submitV3LegacyOperationTest(client,{target,ownerId,command}){
 const p=validateV3LegacyOperation(command,ownerId);
 async function verify(){if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Original transaction operations are TEST only");const {data,error}=await client.auth.getUser();if(error)throw error;if(data?.user?.id!==ownerId)throw Error("Original transaction owner not authenticated");}
 await verify();
 const {data,error}=await client.rpc("finance_v3_apply_legacy_operation",{p_payload:structuredClone(p)});
 if(error)throw error;const r=verifyV3LegacyReceipt(p,data,ownerId);await verify();return r;
}

// Capability reads only: an old or unreachable TEST server must fail closed.
export async function checkV3OrdinaryFxCapability(client,ownerId){
 if(client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)return false;
 try{
  v3Uuid(ownerId,"owner ID");
  const first=await client.auth.getUser();if(first.error||first.data?.user?.id!==ownerId)return false;
  const r=await client.rpc("finance_v3_ordinary_fx_capability",{p_expected_owner:ownerId});
  if(r.error||r.data!==true)return false;
  const last=await client.auth.getUser();return !last.error&&last.data?.user?.id===ownerId;
 }catch{return false;}
}

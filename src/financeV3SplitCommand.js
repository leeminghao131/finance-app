// V3 immutable creation command and exact receipt matching. Pure domain protocol.
// Server-side validation, transactional RPC, and persistent journal are future work.
// No localStorage, network, authentication bypass, or actual financial writes.
import {v3Uuid,validateV3Participants} from "./financeV3Contacts.js";
import {previewV3Split} from "./financeV3SplitCore.js";
import {deriveV3FxBill,V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {freezeV3SplitActivity} from "./financeV3Activity.js";

const MAX=99999999999999;
function text(v,label,max=160){
 if(typeof v!=="string"||v!==v.trim()||!v||[...v].length>max||/[\u0000-\u001f\u007f]/u.test(v))throw Error("Invalid "+label);
 return v;
}
function minor(v,label){
 if(!Number.isSafeInteger(v)||v<0||v>MAX)throw Error("Invalid "+label);
 return v===0?0:v;
}
function list(v,label,max){
 if(!Array.isArray(v)||v.length>max)throw Error("Invalid "+label);
 return v;
}
function canonical(v){
 if(v===null||typeof v==="boolean"||typeof v==="string")return JSON.stringify(v);
 if(typeof v==="number"&&Number.isSafeInteger(v))return JSON.stringify(v===0?0:v);
 if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
 if(v&&Object.getPrototypeOf(v)===Object.prototype)return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
 throw Error("Unsupported command data");
}
function sorted(rows,key){return rows.slice().sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);}
function ruleData(rule,depth=0){
 if(!rule||typeof rule!=="object"||depth>1)throw Error("Invalid split rule");
 const mode=rule.mode;
 if(mode==="equal")return {mode};
 if(mode==="individual")return {mode,participantId:text(rule.participantId,"participant")};
 const fields={custom:"minor",percentage:"basisPoints",weighted:"weight"};
 if(Object.hasOwn(fields,mode)){
  const field=fields[mode];
  return {mode,allocations:sorted(list(rule.allocations,"rule allocations",200).map(r=>({participantId:text(r.participantId,"participant"),[field]:minor(r[field],field)})),r=>r.participantId)};
 }
 if(mode==="itemized"&&depth===0)return {mode,lines:sorted(list(rule.lines,"items",1000).map(r=>{
  const kind=text(r.kind,"item kind",20);
  const row={id:v3Uuid(r.id,"item ID"),kind,description:text(r.description,"item description",160),rule:ruleData(r.rule,1)};
  if(kind==="item")return {...row,quantity:minor(r.quantity,"quantity"),unitMinor:minor(r.unitMinor,"unit price")};
  return {...row,minor:minor(r.minor,"adjustment")};
 }),r=>r.id)};
 throw Error("Unsupported split rule");
}
export function buildV3SplitCreateCommand(draft,{ownerId,contactRows,methodIds,categoryIds,asOfDate,activities}){
 v3Uuid(ownerId,"owner ID");
 if(draft?.ownerId!==ownerId)throw Error("Split owner mismatch");
 // MYR-only creation protocol until FX confirmation and activity linkage are integrated.
 if(draft.currency!=="MYR"&&(!Object.hasOwn(V3_FX_DIGITS,draft.currency)||!draft.fx))throw Error("Foreign-currency persistence requires complete FX evidence");
 if(draft.currency==="MYR"&&draft.fx)throw Error("MYR does not require FX evidence");
 if(draft.activityId!=null)throw Error("Activity linkage not implemented through raw ID; select association explicitly");
 const association=Array.isArray(activities)?freezeV3SplitActivity({ownerId,activities,selection:draft.activitySelection??{mode:"auto"}}):null;
 if(draft.activitySelection&&!association)throw Error("Complete Activity snapshot required");
 const date=requireCalendarDate(draft.date);
 if(date>requireCalendarDate(asOfDate))throw Error("Future split date not supported");
 const participantIds=validateV3Participants({ownerId,contactRows,participantIds:draft.participantIds}).sort();
 const category=text(draft.category,"category",120);
 if(!Array.isArray(categoryIds)||!categoryIds.includes(category))throw Error("Unknown expense category");
 if(!Array.isArray(methodIds))throw Error("Payment methods unavailable");
 const payments=sorted(list(draft.payments,"payments",1000).map(p=>{
  const payerId=text(p.payerId,"payer");
  const methodId=p.methodId==null?null:text(p.methodId,"method");
  if(payerId==="self"&&!methodIds.includes(methodId))throw Error("Unknown owner payment method");
  if(payerId!=="self"&&methodId!==null)throw Error("Friend payment must not reference owner accounts");
  return {id:v3Uuid(p.id,"payment ID"),payerId,minor:minor(p.minor,"payment"),methodId};
 }),r=>r.id);
 const funding=sorted(list(draft.funding,"funding allocations",20000).map(f=>({paymentId:v3Uuid(f.paymentId,"payment ID"),participantId:text(f.participantId,"participant"),minor:minor(f.minor,"funding")})),r=>canonical([r.paymentId,r.participantId]));
 const payload={schemaVersion:1,kind:"split.create",ownerId,splitId:v3Uuid(draft.splitId,"split ID"),expectedVersion:0,date,currency:"MYR",category,note:draft.note===""?"":text(draft.note??"","note",1000),totalMinor:minor(draft.totalMinor,"bill"),participantIds,selfId:"self",rule:ruleData(draft.rule),payments,funding,...(association??{})};
 if(draft.currency!=="MYR"){
  if(!association)throw Error("Complete Activity snapshot required for FX");
  const fx={currency:draft.currency,rate:draft.fx.rate,rateDate:draft.fx.rateDate,source:draft.fx.source,totalMinor:payload.totalMinor,rule:payload.rule,payments:payload.payments,funding:payload.funding,costs:sorted(structuredClone(draft.fx.costs),r=>r.paymentId),settlementCurrency:"MYR"};
  const derived=deriveV3FxBill(fx,participantIds,date);
  Object.assign(payload,derived.matrix,{fx});
 }
 const computed=previewV3Split(payload);
 return {operationId:v3Uuid(draft.operationId,"operation ID"),payload,computed};
}
export async function fingerprintV3Command(command,cryptoProvider){
 if(!cryptoProvider?.subtle?.digest)throw Error("Secure command fingerprint unavailable");
 const bytes=await cryptoProvider.subtle.digest("SHA-256",new TextEncoder().encode(canonical(command.payload)));
 return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
}
// A caller may not infer success from an HTTP status, duplicate error, or split ID alone.
// The authenticated server must atomically persist the same canonical payload hash and result.
export async function verifyV3CreateReceipt(command,receipt,cryptoProvider){
 const fingerprint=await fingerprintV3Command(command,cryptoProvider);
 if(!receipt||receipt.ownerId!==command.payload.ownerId||receipt.operationId!==command.operationId||receipt.splitId!==command.payload.splitId||receipt.kind!=="split.create"||receipt.fingerprint!==fingerprint||receipt.version!==1||receipt.status!=="committed")throw Error("Unverified split receipt or operation conflict");
 return {splitId:receipt.splitId,version:receipt.version,operationId:receipt.operationId,fingerprint};
}

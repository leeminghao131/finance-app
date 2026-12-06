// Native denomination is an explicit agreement, never a market revaluation.
// Ledger amounts stay integer MYR sen; nominal foreign units are separate.
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {requireCalendarDate} from "./financeCalendar.js";
const MAX=99999999999999;
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=MAX;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
// Original single-debt evidence stays wire-compatible. Batch evidence uses
// an explicit per-debt nominal allocation, with the same immutable envelope.
export function validateV3NativeEvidence(e){
 if(!Object.hasOwn(e,"native")){if(e.kind==="denominate")throw Error("Explicit denomination agreement required");return null;}
 const n=e.native;
 if(!n||Object.hasOwn(e,"fx")||Object.hasOwn(e,"excess")||!Object.hasOwn(V3_FX_DIGITS,n.currency)||n.confirmed!==true||!Array.isArray(e.allocations)||!e.allocations.length)throw Error("Explicit single-debt native currency agreement required");
 if(exact(n,["currency","foreignMinor","confirmed"])){
  if(!["denominate","settlement"].includes(e.kind)||!positive(n.foreignMinor)||e.allocations.length!==1||e.allowCrossActivity!==false||!["receivable","payable"].includes(e.direction))throw Error("Explicit single-debt native currency agreement required");
  if(e.kind==="denominate"){
   if(e.cashMinor!==0||e.method!==null)throw Error("Denomination must not move cash");
  }else if(!Number.isSafeInteger(e.cashMinor)||Math.abs(e.cashMinor)>MAX||e.cashMinor*(e.direction==="receivable"?1:-1)<=0)throw Error("Actual converted MYR cash required");
  return n;
 }
 if(!exact(n,["currency","allocations","confirmed"])||!["settlement","offset"].includes(e.kind)||typeof e.allowCrossActivity!=="boolean"||!Array.isArray(n.allocations)||n.allocations.length!==e.allocations.length||n.allocations.length>2000)throw Error("Explicit native batch allocations required");
 const seen=new Set();
 let recv=0n,pay=0n;
 for(let i=0;i<n.allocations.length;i++){
  const a=n.allocations[i];
  if(!exact(a,["debtKey","foreignMinor"])||typeof a.debtKey!=="string"||a.debtKey!==e.allocations[i]?.debtKey||seen.has(a.debtKey)||!positive(a.foreignMinor))throw Error("Invalid native batch allocation identity or amount");
  seen.add(a.debtKey);
  const dir=a.debtKey.split(":").at(-1);
  if(dir==="receivable")recv+=BigInt(a.foreignMinor);else if(dir==="payable")pay+=BigInt(a.foreignMinor);else throw Error("Invalid native batch direction");
 }
 if(recv>BigInt(MAX)||pay>BigInt(MAX))throw Error("Native allocation total exceeds precision");
 if(e.kind==="settlement"){
  if(!((e.direction==="receivable"&&recv>0n&&pay===0n)||(e.direction==="payable"&&pay>0n&&recv===0n))||!Number.isSafeInteger(e.cashMinor)||Math.abs(e.cashMinor)>MAX||e.cashMinor*(e.direction==="receivable"?1:-1)<=0)throw Error("Invalid native batch settlement direction or cash");
 }else if(recv===0n||recv!==pay||e.direction!==null||e.method!==null||e.cashMinor!==0)throw Error("Native offset requires equal opposite nominal amounts without cash");
 return {...n,foreignMinor:Number(recv||pay)};
}
export function v3NativeNominalFor(e,key){
 const n=validateV3NativeEvidence(e);
 if(!n)return null;
 const qty=n.allocations?n.allocations.find(a=>a.debtKey===key)?.foreignMinor:e.allocations[0]?.debtKey===key?n.foreignMinor:null;
 if(!positive(qty))throw Error("Missing native nominal allocation");
 return qty;
}
export function v3NativeBookRelease(debt,foreignMinor){
 if(!debt?.native||!positive(foreignMinor)||foreignMinor>debt.native.outstandingMinor||!positive(debt.outstandingMinor))throw Error("Native repayment exceeds outstanding amount");
 const qty=BigInt(debt.native.outstandingMinor),book=BigInt(debt.outstandingMinor);
 const released=foreignMinor===debt.native.outstandingMinor?debt.outstandingMinor:Number((book*BigInt(foreignMinor)*2n+qty)/(2n*qty));
 if(released<=0||foreignMinor<debt.native.outstandingMinor&&released>=debt.outstandingMinor)throw Error("Native partial repayment too small for MYR book precision; settle a larger amount");
 return released;
}
export function v3NativeFxAdjustment(event,original=event){
 const n=validateV3NativeEvidence(original);
 if(!n||!["settlement","offset"].includes(original.kind))return null;
 const sign=event.kind==="reverse"?-1:1,actual=Math.abs(original.cashMinor);
 const recv=original.allocations.filter(a=>a.debtKey.endsWith(":receivable")).reduce((s,a)=>s+BigInt(a.minor),0n);
 const pay=original.allocations.filter(a=>a.debtKey.endsWith(":payable")).reduce((s,a)=>s+BigInt(a.minor),0n);
 const total=recv+pay,gain=BigInt(original.cashMinor)-recv+pay;
 if(total>BigInt(Number.MAX_SAFE_INTEGER)||gain>BigInt(Number.MAX_SAFE_INTEGER)||gain< -BigInt(Number.MAX_SAFE_INTEGER))throw Error("Native FX adjustment exceeds precision");
 return {sourceType:"settlement-fx",sourceId:event.id,originalEventId:original.id,key:"settlement-fx:"+event.id,ownerId:event.ownerId,contactId:original.contactId,date:event.date,kind:event.kind==="reverse"?"reversal":original.kind,currency:n.currency,foreignMinor:n.foreignMinor*sign,rate:"",principalMinor:Number(total)*sign,actualMyrMinor:original.walletFunding?0:actual*sign,...(original.walletFunding?{walletBookMinor:original.cashMinor*sign}:{}),gainMinor:Number(gain)*sign,direction:original.direction,method:original.method,allocations:original.allocations.map(a=>({debtKey:a.debtKey,minor:a.minor*sign})),...(n.allocations?{receiveBookMinor:Number(recv)*sign,payBookMinor:Number(pay)*sign,nominalAllocations:n.allocations.map(a=>({debtKey:a.debtKey,foreignMinor:a.foreignMinor*sign}))}:{})};
}

// Read-only planning foundation for explicit multi-debt native settlements and
// same-currency offsets. This does NOT authorize an event or a database write.
// Each debt retains its own weighted MYR book release and frozen revision.
export function planV3NativeAllocations({obligations,allocations,ownerId,contactId,currency,date,kind,direction=null,actualMyrMinor=0,allowCrossActivity=false}){
 if(!Array.isArray(obligations)||!Array.isArray(allocations)||!allocations.length||allocations.length>2000||!ownerId||!contactId||!Object.hasOwn(V3_FX_DIGITS,currency)||typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!["settlement","offset"].includes(kind)||typeof allowCrossActivity!=="boolean")throw Error("Explicit native allocation scope required");
 requireCalendarDate(date);
 if(kind==="settlement"?(!["receivable","payable"].includes(direction)||!positive(actualMyrMinor)):(direction!==null||actualMyrMinor!==0))throw Error("Invalid native settlement cash or direction");
 const byKey=new Map();
 for(const d of obligations){if(typeof d?.key!=="string"||byKey.has(d.key)||d.ownerId!==ownerId)throw Error("Unverified obligation identity or owner");byKey.set(d.key,d);}
 const seen=new Set(),scopes=new Set(),rows=[];
 for(const a of allocations){
  if(!exact(a,["debtKey","foreignMinor","expectedVersion"])||seen.has(a.debtKey))throw Error("Explicit unique native allocations required");
  seen.add(a.debtKey);
  const d=byKey.get(a.debtKey);
  if(!d||d.cancelled||d.contactId!==contactId||d.currency!=="MYR"||d.native?.currency!==currency||d.date>date||d.native.agreedOn>date||!["receivable","payable"].includes(d.direction)||!(d.activityId===null||typeof d.activityId==="string")||!positive(d.native.outstandingMinor)||!positive(d.native.originalMinor)||d.native.outstandingMinor>d.native.originalMinor||!positive(d.outstandingMinor)||!positive(d.originalMinor)||d.outstandingMinor>d.originalMinor)throw Error("Debt outside native owner/contact/currency/date scope");
  requireCalendarDate(d.date);requireCalendarDate(d.native.agreedOn);
  if(!positive(a.expectedVersion)||a.expectedVersion!==d.version)throw Error("Debt version conflict");
  if(kind==="settlement"&&d.direction!==direction)throw Error("Mixed native settlement direction");
  scopes.add(d.activityId);
  const minor=v3NativeBookRelease(d,a.foreignMinor);
  rows.push({debtKey:d.key,foreignMinor:a.foreignMinor,minor,expectedVersion:d.version,direction:d.direction,activityId:d.activityId,remainingForeignMinor:d.native.outstandingMinor-a.foreignMinor,remainingMyrMinor:d.outstandingMinor-minor});
 }
 if(scopes.size>1&&!allowCrossActivity)throw Error("Cross-Activity confirmation required");
 const sum=(dir,field)=>{const n=rows.filter(r=>r.direction===dir).reduce((s,r)=>s+BigInt(r[field]),0n);if(n>BigInt(MAX))throw Error("Native allocation total exceeds precision");return Number(n);};
 const receiveForeignMinor=sum("receivable","foreignMinor"),payForeignMinor=sum("payable","foreignMinor"),receiveBookMinor=sum("receivable","minor"),payBookMinor=sum("payable","minor");
 if(kind==="offset"&&(receiveForeignMinor===0||receiveForeignMinor!==payForeignMinor))throw Error("Native offset requires equal opposite nominal amounts");
 const cashMinor=kind==="offset"?0:(direction==="receivable"?actualMyrMinor:-actualMyrMinor);
 // Cash received minus released receivable plus released payable equals
 // realized gain/loss. Offset can have nonzero book FX result without cash.
 return {kind,currency,rows,receiveForeignMinor,payForeignMinor,receiveBookMinor,payBookMinor,cashMinor,gainMinor:cashMinor-receiveBookMinor+payBookMinor};
}

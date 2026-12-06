// Native denomination is an explicit agreement, never a market revaluation.
// Ledger amounts stay integer MYR sen; nominal foreign units are separate.
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {requireCalendarDate} from "./financeCalendar.js";
const MAX=99999999999999;
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=MAX;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function validateV3NativeEvidence(e){
 if(!Object.hasOwn(e,"native")){if(e.kind==="denominate")throw Error("Explicit denomination agreement required");return null;}
 const n=e.native;
 if(!["denominate","settlement"].includes(e.kind)||Object.hasOwn(e,"fx")||Object.hasOwn(e,"excess")||!exact(n,["currency","foreignMinor","confirmed"])||!Object.hasOwn(V3_FX_DIGITS,n.currency)||!positive(n.foreignMinor)||n.confirmed!==true||!Array.isArray(e.allocations)||e.allocations.length!==1||e.allowCrossActivity!==false||!["receivable","payable"].includes(e.direction))throw Error("Explicit single-debt native currency agreement required");
 if(e.kind==="denominate"){
  if(e.cashMinor!==0||e.method!==null)throw Error("Denomination must not move cash");
 }else if(!Number.isSafeInteger(e.cashMinor)||Math.abs(e.cashMinor)>MAX||e.cashMinor*(e.direction==="receivable"?1:-1)<=0)throw Error("Actual converted MYR cash required");
 return n;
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
 if(!n||original.kind!=="settlement")return null;
 const sign=event.kind==="reverse"?-1:1,principal=original.allocations[0].minor,actual=Math.abs(original.cashMinor),dir=original.direction==="receivable"?1:-1;
 return {sourceType:"settlement-fx",sourceId:event.id,originalEventId:original.id,key:"settlement-fx:"+event.id,ownerId:event.ownerId,contactId:original.contactId,date:event.date,kind:event.kind==="reverse"?"reversal":"settlement",currency:n.currency,foreignMinor:n.foreignMinor*sign,rate:"",principalMinor:principal*sign,actualMyrMinor:actual*sign,gainMinor:dir*(actual-principal)*sign,direction:original.direction,method:original.method,allocations:original.allocations.map(a=>({debtKey:a.debtKey,minor:a.minor*sign}))};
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

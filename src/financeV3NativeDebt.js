// Native denomination is an explicit agreement, never a market revaluation.
// Ledger amounts stay integer MYR sen; nominal foreign units are separate.
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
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

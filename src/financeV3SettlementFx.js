// Cross-currency repayment into/from an MYR account via actual conversion.
// Original debt is locked MYR. A separately confirmed FX gain/loss reconciles
// agreed principal and actual bank cash; never invent foreign wallet balance.
import {v3ReferencePaymentMinor,V3_FX_DIGITS} from "./financeV3FxSplit.js";
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const MAX=99999999999999;
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=MAX;
export function validateV3SettlementFx(e){
 if(!Object.hasOwn(e,"fx"))return null;
 const f=e.fx;
 if(e.kind!=="settlement"||Object.hasOwn(e,"excess")||!exact(f,["currency","foreignMinor","rate","actualMyrMinor","confirmDifference"])||!Object.hasOwn(V3_FX_DIGITS,f.currency)||!positive(f.foreignMinor)||!positive(f.actualMyrMinor)||f.confirmDifference!==true||!["receivable","payable"].includes(e.direction))throw Error("Explicit cross-currency settlement and difference confirmation required");
 const principalMinor=v3ReferencePaymentMinor(f.foreignMinor,f.currency,f.rate);
 const sign=e.direction==="receivable"?1:-1;
 if(e.cashMinor!==sign*f.actualMyrMinor)throw Error("FX settlement actual MYR cash mismatch");
 return {...f,principalMinor,gainMinor:sign*(f.actualMyrMinor-principalMinor)};
}
export function v3SettlementFxAdjustment(event,original=event){
 const f=validateV3SettlementFx(original);
 if(!f)return null;
 const reverse=event.kind==="reverse",sign=reverse?-1:1;
 return {sourceType:"settlement-fx",sourceId:event.id,originalEventId:original.id,key:"settlement-fx:"+event.id,ownerId:event.ownerId,contactId:original.contactId,date:event.date,kind:reverse?"reversal":"settlement",currency:f.currency,foreignMinor:f.foreignMinor*sign,rate:f.rate,principalMinor:f.principalMinor*sign,actualMyrMinor:f.actualMyrMinor*sign,gainMinor:f.gainMinor*sign,direction:original.direction,method:original.method,allocations:original.allocations.map(a=>({debtKey:a.debtKey,minor:a.minor*sign}))};
}

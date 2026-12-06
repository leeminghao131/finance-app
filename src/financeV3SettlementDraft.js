// Explicit settlement draft adapter. No implicit netting, no excess payment.
import {buildV3DebtEvent} from "./financeV3DebtService.js";
import {parseV3DraftMinor} from "./financeV3SplitDraft.js";
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {v3NativeBookRelease} from "./financeV3NativeDebt.js";
import {v3Uuid} from "./financeV3Contacts.js";
import {requireCalendarDate} from "./financeCalendar.js";
export function buildV3SettlementDraft(draft,{snapshot,methods}){
 const ownerId=v3Uuid(snapshot?.ownerId,"owner ID"),asOfDate=requireCalendarDate(snapshot.asOfDate);
 if(snapshot.authoritySchema!==1||!Array.isArray(snapshot.debt?.obligations)||!Array.isArray(snapshot.debtEvents)||draft.ownerId!==ownerId)throw Error("Verified owner debt snapshot required");
 if(!["settlement","offset","reverse","denominate","native-settlement"].includes(draft.kind))throw Error("Choose settlement operation");
 const contactId=v3Uuid(draft.contactId,"contact ID"),byKey=new Map(snapshot.debt.obligations.map(d=>[d.key,d]));
 let direction=null,method=null,cashMinor=0,allocations=[],reversesEventId=null,excess=null,fx=null,native=null;
 const makeAllocation=(key,minor)=>{
  const debt=byKey.get(key);
  if(!debt||debt.ownerId!==ownerId||debt.contactId!==contactId)throw Error("Debt outside selected contact");
  return {debtKey:key,minor,expectedVersion:debt.version};
 };
 if(draft.kind==="denominate"||draft.kind==="native-settlement"){
  const d=byKey.get(draft.nativeDebtKey);if(!d||d.contactId!==contactId||!d.outstandingMinor)throw Error("Select one outstanding debt");
  const currency=draft.kind==="denominate"?draft.nativeCurrency:d.native?.currency;
  if(!Object.hasOwn(V3_FX_DIGITS,currency)||draft.confirmNative!==true)throw Error("Confirm explicit native currency terms");
  const foreignMinor=parseV3DraftMinor(draft.nativeAmount,{digits:V3_FX_DIGITS[currency],allowZero:false});direction=d.direction;native={currency,foreignMinor,confirmed:true};
  if(draft.kind==="denominate")allocations=[makeAllocation(d.key,d.outstandingMinor)];else{if(!methods.includes(draft.method))throw Error("Choose actual MYR account");method=draft.method;cashMinor=(direction==="receivable"?1:-1)*parseV3DraftMinor(draft.nativeMyrAmount,{allowZero:false});allocations=[makeAllocation(d.key,v3NativeBookRelease(d,foreignMinor))];}
 }else if(draft.kind==="reverse"){
  const target=snapshot.debtEvents.find(e=>e.id===draft.reversesEventId&&e.contactId===contactId);
  if(!target||["reverse","denominate"].includes(target.kind)||snapshot.debtEvents.some(e=>e.kind==="reverse"&&e.reversesEventId===target.id))throw Error("Reversal target unavailable");
  reversesEventId=target.id;direction=target.direction;method=target.method;cashMinor=-target.cashMinor;
  allocations=target.allocations.map(a=>makeAllocation(a.debtKey,a.minor));
 }else{
  if(!Array.isArray(draft.allocations)||!draft.allocations.length)throw Error("Select explicit debt amounts");
  allocations=draft.allocations.map(a=>makeAllocation(a.debtKey,parseV3DraftMinor(a.amount,{allowZero:false})));
  if(draft.kind==="settlement"){
   direction=draft.direction;
   if(!["receivable","payable"].includes(direction)||!Array.isArray(methods)||!methods.includes(draft.method))throw Error("Choose cash direction and payment account");
   method=draft.method;
   const amount=allocations.reduce((sum,a)=>sum+a.minor,0);
   if(!Number.isSafeInteger(amount))throw Error("Settlement total exceeds precision");
   if(draft.fx){
    if(!Object.hasOwn(V3_FX_DIGITS,draft.fx.currency)||draft.actualAmount||draft.excessDisposition)throw Error("FX settlement requires separate confirmed MYR cash, not excess fields");
    fx={currency:draft.fx.currency,foreignMinor:parseV3DraftMinor(draft.fx.foreignAmount,{digits:V3_FX_DIGITS[draft.fx.currency],allowZero:false}),rate:draft.fx.rate,actualMyrMinor:parseV3DraftMinor(draft.fx.actualMyrAmount,{allowZero:false}),confirmDifference:draft.fx.confirmDifference===true};
    cashMinor=(direction==="receivable"?1:-1)*fx.actualMyrMinor;
   }else if(draft.actualAmount!==undefined&&draft.actualAmount!==""){
    const actual=parseV3DraftMinor(draft.actualAmount,{allowZero:false});
    if(actual<amount)throw Error("Actual cash below allocations");
    if(actual>amount){excess={minor:actual-amount,disposition:draft.excessDisposition,activityId:draft.excessActivityId??null};}
    cashMinor=(direction==="receivable"?1:-1)*actual;
   }else cashMinor=(direction==="receivable"?1:-1)*amount;
  }
 }
 const e={id:draft.id,operationId:draft.operationId,ownerId,contactId,date:draft.date,currency:"MYR",kind:draft.kind==="native-settlement"?"settlement":draft.kind,direction,method,cashMinor,allocations,allowCrossActivity:native?false:draft.allowCrossActivity===true,reversesEventId,...(excess?{excess}:{}),...(fx?{fx}:{}),...(native?{native}:{})};
 return buildV3DebtEvent(e,{snapshot,ownerId,asOfDate});
}

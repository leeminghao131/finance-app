// Immutable original-currency evidence, with a separately derived MYR ledger.
// Never round individual original shares independently: round each payment
// total once, then distribute sen by stable largest remainder.
import {allocateV3Split,previewV3Split} from "./financeV3SplitCore.js";
import {allocateV3ActualPaymentCost} from "./financeV3FxCost.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid} from "./financeV3Contacts.js";
export const V3_FX_DIGITS=Object.freeze({SGD:2,CNY:2,JPY:0,THB:2,USD:2,EUR:2,GBP:2,KRW:0,TWD:2,HKD:2,IDR:2,AUD:2,VND:0});
const MAX=99999999999999;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const minor=(n,zero=true)=>{if(!Number.isSafeInteger(n)||n<(zero?0:1)||n>MAX)throw Error("Invalid FX minor units");return n;};
const sum=xs=>minor(xs.reduce((n,x)=>n+x,0));
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const sort=(rows,key)=>[...rows].sort((a,b)=>cmp(key(a),key(b)));
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
function rateParts(rate){
 if(typeof rate!=="string"||!/^(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,12})?$/.test(rate))throw Error("Invalid exact reference rate");
 const [w,f=""]=rate.split("."),n=BigInt(w+f),d=10n**BigInt(f.length);
 if(n<=0n||n>1000000000n*d)throw Error("Reference rate outside range");
 return {n,d};
}
export function v3ReferencePaymentMinor(originalMinor,currency,rate){
 if(!Object.hasOwn(V3_FX_DIGITS,currency))throw Error("Unsupported FX currency");
 minor(originalMinor,false);
 const {n,d}=rateParts(rate),denom=d*10n**BigInt(V3_FX_DIGITS[currency]);
 const result=(BigInt(originalMinor)*n*100n+denom/2n)/denom;
 if(result<=0n||result>BigInt(MAX))throw Error("Converted payment outside MYR range");
 return Number(result);
}
export function deriveV3FxBill(fx,participantIds,date){
 requireCalendarDate(date);
 if(!exact(fx,["currency","rate","rateDate","source","totalMinor","rule","payments","funding","costs","settlementCurrency"])||fx.settlementCurrency!=="MYR"||!Object.hasOwn(V3_FX_DIGITS,fx.currency)||!["manual","frankfurter-v2"].includes(fx.source))throw Error("Invalid FX evidence");
 requireCalendarDate(fx.rateDate);
 const age=(Date.parse(date+"T00:00:00Z")-Date.parse(fx.rateDate+"T00:00:00Z"))/86400000;
 if(age<0||(fx.source==="frankfurter-v2"&&age>7))throw Error("FX rate date mismatch");
 rateParts(fx.rate);
 if(!Array.isArray(fx.payments)||!fx.payments.length||fx.payments.length>1000||!Array.isArray(fx.funding)||!fx.funding.length||fx.funding.length>20000||!Array.isArray(fx.costs)||fx.costs.length!==fx.payments.length)throw Error("Complete FX payment evidence required");
 for(const p of fx.payments){if(!exact(p,["id","payerId","methodId","minor"])||p.payerId!=="self"&&p.methodId!==null)throw Error("Invalid original payment");v3Uuid(p.id,"FX payment ID");}
 for(const f of fx.funding)if(!exact(f,["paymentId","participantId","minor"]))throw Error("Invalid original funding");
 const original=previewV3Split({totalMinor:fx.totalMinor,participantIds,selfId:"self",rule:fx.rule,payments:fx.payments,funding:fx.funding});
 const costs=new Map();
 for(const c of fx.costs){
  if(!exact(c,["paymentId","status","actualDebitMinor","feeMinor","feeIncluded","rule"])||costs.has(c.paymentId)||!["estimated","actual"].includes(c.status))throw Error("Invalid FX cost evidence");
  costs.set(c.paymentId,c);
 }
 const payments=[],funding=[],shares=new Map(participantIds.map(id=>[id,0])),details=[];
 for(const p of sort(fx.payments,p=>p.id)){
  const cost=costs.get(p.id);if(!cost)throw Error("Missing per-payment FX cost");
  const referenceMinor=v3ReferencePaymentMinor(p.minor,fx.currency,fx.rate);
  const rows=sort(fx.funding.filter(f=>f.paymentId===p.id),r=>r.participantId);
  const people=rows.map(r=>r.participantId);
  const referenceShares=allocateV3Split({totalMinor:referenceMinor,participantIds:people,rule:{mode:"weighted",allocations:rows.map(r=>({participantId:r.participantId,weight:r.minor}))}});
  let actualMinor=referenceMinor,allocated=referenceShares,feeMinor=0,differenceMinor=0;
  if(cost.status==="estimated"){
   if(cost.actualDebitMinor!==null||cost.feeMinor!==0||cost.feeIncluded!==false||cost.rule!==null)throw Error("Estimated cost cannot claim actual debit or fee");
  }else{
   minor(cost.actualDebitMinor,false);minor(cost.feeMinor);feeMinor=cost.feeMinor;
   let rule=cost.rule;
   if(rule?.mode==="manual"){
    if(!exact(rule,["mode","allocations"])||!Array.isArray(rule.allocations)||rule.allocations.length!==people.length)throw Error("Explicit final MYR shares required");
    rule={mode:"manual",allocations:rule.allocations.map(r=>{if(!exact(r,["participantId","minor"]))throw Error("Invalid manual FX share");const prior=referenceShares.find(x=>x.participantId===r.participantId);if(!prior)throw Error("Unknown FX bearer");return {participantId:r.participantId,deltaMinor:minor(r.minor)-prior.minor};})};
   }else if(rule?.mode==="contact"){if(!exact(rule,["mode","contactId"]))throw Error("Invalid FX contact rule");}
   else if(!exact(rule,["mode"]))throw Error("Choose FX difference rule explicitly");
   const result=allocateV3ActualPaymentCost({referenceShares,actualDebitMinor:cost.actualDebitMinor,feeMinor:cost.feeMinor,feeIncluded:cost.feeIncluded,rule});
   actualMinor=result.actualMinor;differenceMinor=result.differenceMinor;
   allocated=result.allocations.map(a=>({participantId:a.participantId,minor:a.confirmedMinor}));
  }
  payments.push({...p,minor:actualMinor});
  for(const a of allocated){shares.set(a.participantId,minor(shares.get(a.participantId)+a.minor));if(a.minor)funding.push({paymentId:p.id,...a});}
  details.push({paymentId:p.id,payerId:p.payerId,methodId:p.methodId,originalMinor:p.minor,status:cost.status,referenceMinor,actualDebitMinor:cost.actualDebitMinor,feeMinor,feeIncluded:cost.feeIncluded,recognizedMinor:actualMinor,differenceMinor,referenceShares,recognizedShares:allocated,rule:cost.rule});
 }
 const totalMinor=sum(payments.map(p=>p.minor));
 const rule={mode:"custom",allocations:sort([...shares].map(([participantId,minor])=>({participantId,minor})),r=>r.participantId)};
 const matrix={totalMinor,rule,payments,funding:sort(funding,r=>r.paymentId+":"+r.participantId)};
 const computed=previewV3Split({...matrix,participantIds,selfId:"self"});
 return {matrix,computed,original,details,estimated:details.some(p=>p.status==="estimated"),estimatedOwnerMinor:sum(details.filter(p=>p.status==="estimated"&&p.payerId==="self").map(p=>p.recognizedMinor))};
}
export function verifyV3FxSplitPayload(payload){
 if(!Object.hasOwn(payload,"fx")){if(Object.hasOwn(payload,"walletFunding"))throw Error("Wallet funding requires foreign bill");return null;}
 if(payload.currency!=="MYR")throw Error("FX ledger must be MYR");
 const derived=deriveV3FxBill(payload.fx,payload.participantIds,payload.date);
 const matrix={totalMinor:payload.totalMinor,rule:payload.rule,payments:sort(payload.payments,p=>p.id),funding:sort(payload.funding,f=>f.paymentId+":"+f.participantId)};
 if(canonical(matrix)!==canonical(derived.matrix))throw Error("FX original/payment evidence disagrees with MYR ledger");
 if(Object.hasOwn(payload,"walletFunding")){
  const w=payload.walletFunding;
  if(!exact(w,["paymentId","expectedVersion"])||!Number.isSafeInteger(w.expectedVersion)||w.expectedVersion<0||w.expectedVersion>=MAX)throw Error("Invalid wallet funding revision");
  v3Uuid(w.paymentId,"Wallet payment ID");
  const p=derived.details.find(d=>d.paymentId===w.paymentId),cost=payload.fx.costs.find(c=>c.paymentId===w.paymentId);
  if(!p||p.payerId!=="self"||p.methodId!=="WALLET:"+payload.fx.currency||p.status!=="actual"||cost.feeMinor!==0||cost.feeIncluded!==false||cost.rule?.mode!=="proportional"||derived.details.filter(d=>d.methodId==="WALLET:"+payload.fx.currency).length!==1)throw Error("Invalid linked wallet payment");
 }
 return derived;
}

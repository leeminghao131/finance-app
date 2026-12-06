// V3 Phase 4: pure confirmed payment-cost and optional foreign-cash math.
// Does not change a saved reference quote, rewrite a settlement, or write to accounts.
import {allocateV3Split} from "./financeV3SplitCore.js";
import {currencyDigits} from "./financeFx.js";
import {v3Uuid} from "./financeV3Contacts.js";
const MAX=99999999999999;
const minor=(n,label)=>{if(!Number.isSafeInteger(n)||n<0||n>MAX)throw Error("Invalid "+label);return n;};
const signed=(n,label)=>{if(!Number.isSafeInteger(n)||Math.abs(n)>MAX)throw Error("Invalid "+label);return n===0?0:n;};
const sum=xs=>xs.reduce((a,b)=>signed(a+b,"cost total"),0);
const participant=id=>id==="self"?id:v3Uuid(id,"participant ID");
function shares(rows,field,expected){
 if(!Array.isArray(rows)||!rows.length||rows.length>200)throw Error("Explicit payment funding shares required");
 const result=new Map();
 for(const r of rows){const id=participant(r.participantId);if(result.has(id))throw Error("Duplicate cost bearer");result.set(id,minor(r[field],field));}
 if(expected&&(expected.length!==result.size||expected.some(id=>!result.has(id))))throw Error("Every cost bearer needs an explicit amount");
 return result;
}
// Per merchant payment (not entire multi-payer bill). A positive or negative
// difference must be explicitly attributed; an included fee is never added twice.
// Callers must separately persist the confirmation/audit event, adjust debt after
// any existing settlement, and verify aggregate payments/funding at the server.
export function allocateV3ActualPaymentCost({referenceShares,actualDebitMinor,feeMinor,feeIncluded,rule}){
 const before=shares(referenceShares,"minor"),people=[...before.keys()];
 const referenceMinor=sum([...before.values()]);
 if(referenceMinor<=0)throw Error("Positive reference MYR cost required");
 const debit=minor(actualDebitMinor,"actual debit"),fee=minor(feeMinor,"fee");
 if(debit<=0||typeof feeIncluded!=="boolean"||feeIncluded&&fee>debit)throw Error("Explicit valid fee treatment required");
 const actualMinor=minor(debit+(feeIncluded?0:fee),"actual payment cost");
 const differenceMinor=signed(actualMinor-referenceMinor,"cost difference");
 if(!rule||!["proportional","self","contact","equal","manual"].includes(rule.mode))throw Error("Choose FX difference allocation explicitly");
 let adjustments;
 if(rule.mode==="manual"){
  if(!Array.isArray(rule.allocations)||rule.allocations.length!==people.length)throw Error("Explicit signed adjustments required");
  const map=new Map();
  for(const a of rule.allocations){
   if(!before.has(a.participantId)||map.has(a.participantId))throw Error("Unknown or duplicate adjustment bearer");
   map.set(a.participantId,signed(a.deltaMinor,"manual difference"));
  }
  if(sum([...map.values()])!==differenceMinor)throw Error("Manual difference must equal actual cost change");
  adjustments=map;
 }else{
  let allocationRule;
  if(rule.mode==="proportional")allocationRule={mode:"weighted",allocations:people.map(participantId=>({participantId,weight:before.get(participantId)}))};
  if(rule.mode==="equal")allocationRule={mode:"equal"};
  if(rule.mode==="self"||rule.mode==="contact"){
   const id=rule.mode==="self"?"self":v3Uuid(rule.contactId,"FX difference contact");
   if(!before.has(id))throw Error("Difference bearer outside this payment");
   allocationRule={mode:"individual",participantId:id};
  }
  const distributed=differenceMinor===0?people.map(participantId=>({participantId,minor:0})):allocateV3Split({totalMinor:Math.abs(differenceMinor),participantIds:people,rule:allocationRule});
  adjustments=new Map(distributed.map(a=>[a.participantId,signed(Math.sign(differenceMinor)*a.minor,"difference")]));
 }
 const allocations=people.map(participantId=>{
  const referenceMinor=before.get(participantId),deltaMinor=adjustments.get(participantId);
  return {participantId,referenceMinor,deltaMinor,confirmedMinor:minor(referenceMinor+deltaMinor,"confirmed share")};
 });
 if(sum(allocations.map(a=>a.confirmedMinor))!==actualMinor)throw Error("FX payment conservation failure");
 return {referenceMinor,actualDebitMinor:debit,feeMinor:fee,feeIncluded,actualMinor,differenceMinor,allocations};
}
function cashAccount(state){
 if(!state||state.currency==="MYR"||typeof state.currency!=="string")throw Error("Foreign cash currency required");
 currencyDigits(state.currency);
 const foreignMinor=minor(state.foreignMinor,"foreign cash balance"),costMinor=minor(state.costMinor,"MYR book cost");
 if(foreignMinor===0&&costMinor!==0)throw Error("Empty foreign account cannot retain book cost");
 return {currency:state.currency,foreignMinor,costMinor};
}
// Costs are integer MYR sen, amounts are integer original-currency minor units.
// Acquisition costs include any explicitly assigned FX fee once. Disposals
// reduce weighted-average book cost; market value is NOT a balance.
export function acquireV3ForeignCash(state,{foreignMinor,myrCostMinor}){
 const old=cashAccount(state),quantity=minor(foreignMinor,"acquired foreign cash"),cost=minor(myrCostMinor,"acquisition cost");
 if(!quantity||!cost)throw Error("Positive exchange quantity and cost required");
 return {state:{...old,foreignMinor:minor(old.foreignMinor+quantity,"foreign cash total"),costMinor:minor(old.costMinor+cost,"book cost total")},myrCashDeltaMinor:-cost};
}
export function disposeV3ForeignCash(state,{foreignMinor,myrReceivedMinor=null,kind}){
 const old=cashAccount(state),quantity=minor(foreignMinor,"disposed foreign cash");
 if(!quantity||quantity>old.foreignMinor)throw Error("Insufficient foreign cash");
 if(!["spend","exchange-back"].includes(kind))throw Error("Explicit foreign cash operation required");
 if(kind==="spend"&&myrReceivedMinor!==null)throw Error("Cash spending is not exchange-back proceeds");
 const received=kind==="exchange-back"?minor(myrReceivedMinor,"actual MYR proceeds"):0;
 const denom=BigInt(old.foreignMinor),numerator=BigInt(quantity)*BigInt(old.costMinor);
 const released=quantity===old.foreignMinor?old.costMinor:Number((numerator+denom/2n)/denom);
 const next={...old,foreignMinor:old.foreignMinor-quantity,costMinor:old.costMinor-released};
 return {state:cashAccount(next),bookCostReleasedMinor:released,myrCashDeltaMinor:received,
  realizedFxDeltaMinor:kind==="exchange-back"?signed(received-released,"realized FX difference"):null,
  personalExpenseMinor:kind==="spend"?released:0};
}

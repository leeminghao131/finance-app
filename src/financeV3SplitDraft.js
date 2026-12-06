// Editable form adapter: decimal strings stay strings until strict integer conversion.
import {allocateV3Split,previewV3Split} from "./financeV3SplitCore.js";
import {buildV3SplitCreateCommand} from "./financeV3SplitCommand.js";
import {V3_FX_DIGITS,verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {projectV3Wallet} from "./financeV3Wallet.js";
import {disposeV3ForeignCash} from "./financeV3FxCost.js";
const MAX=99999999999999;
export function parseV3DraftMinor(raw,{digits=2,allowZero=true}={}){
 if(typeof raw!=="string"||!Number.isInteger(digits)||digits<0||digits>6)throw Error("Invalid amount input");
 const rule=digits===0?/^(?:0|[1-9][0-9]*)$/:new RegExp("^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,"+digits+"})?$");
 if(!rule.test(raw)||raw.length>20)throw Error("Enter a nonnegative amount with at most "+digits+" decimal places");
 const [whole,fraction=""]=raw.split(".");
 const n=BigInt(whole)*10n**BigInt(digits)+BigInt(fraction.padEnd(digits,"0")||"0");
 if(n>BigInt(MAX)||(!allowZero&&n===0n))throw Error("Amount outside permitted range");
 return Number(n);
}
export function draftMinorText(minor,digits=2){
 if(!Number.isSafeInteger(minor)||minor<0)throw Error("Invalid draft amount");
 const p=10**digits;
 return digits?Math.floor(minor/p)+"."+String(minor%p).padStart(digits,"0"):String(minor);
}
const billDigits=draft=>draft.currency==="MYR"?2:V3_FX_DIGITS[draft.currency]??(()=>{throw Error("Unsupported FX currency");})();
function ruleFromDraft(r,people,depth=0,billDecimals=2){
 if(!r||depth>1)throw Error("Choose a split mode explicitly");
 if(r.mode==="equal")return {mode:"equal"};
 if(r.mode==="individual")return {mode:"individual",participantId:r.participantId};
 const fields={custom:["minor",billDecimals],percentage:["basisPoints",2],weighted:["weight",0]};
 if(Object.hasOwn(fields,r.mode)){
  const [key,digits]=fields[r.mode];
  return {mode:r.mode,allocations:people.map(participantId=>({participantId,[key]:parseV3DraftMinor(r.values?.[participantId]??"",{digits})}))};
 }
 if(r.mode==="itemized"&&depth===0){
  if(!Array.isArray(r.lines)||!r.lines.length)throw Error("Add at least one item or adjustment");
  return {mode:"itemized",lines:r.lines.map(l=>{
   const row={id:l.id,kind:l.kind,description:String(l.description??"").trim(),rule:ruleFromDraft(l.rule,people,1,billDecimals)};
   if(l.kind==="item")return {...row,quantity:parseV3DraftMinor(l.quantity,{digits:0,allowZero:false}),unitMinor:parseV3DraftMinor(l.amount,{digits:billDecimals})};
   return {...row,minor:parseV3DraftMinor(l.amount,{digits:billDecimals})};
  })};
 }
 throw Error("Choose a split mode explicitly");
}
export function v3DraftAllocations(draft){
 const people=draft.participantIds;
 if(!Array.isArray(people)||!people.includes("self"))throw Error("Owner participant required");
 const digits=billDigits(draft),totalMinor=parseV3DraftMinor(draft.amount,{allowZero:false,digits}),rule=ruleFromDraft(draft.rule,people,0,digits);
 return {totalMinor,rule,allocations:allocateV3Split({totalMinor,participantIds:people,rule})};
}
function paymentRows(draft){
 if(!Array.isArray(draft.payments))throw Error("Payment rows required");
 return draft.payments.map(p=>({id:p.id,payerId:p.payerId,methodId:p.payerId==="self"?p.methodId:null,minor:parseV3DraftMinor(p.amount,{allowZero:false,digits:billDigits(draft)})}));
}
// Deterministic suggestion only. The UI must make the suggestion an explicit
// editable matrix and require review before commit. Never infer debts from nets.
export function suggestV3DraftFunding(draft){
 const {allocations,totalMinor}=v3DraftAllocations(draft),payments=paymentRows(draft);
 if(payments.reduce((n,p)=>n+p.minor,0)!==totalMinor)throw Error("Payments do not equal bill");
 const rest=new Map(allocations.map(a=>[a.participantId,a.minor]));
 const remaining=new Map(payments.map(p=>[p.id,p.minor]));
 const funding={};
 for(const p of payments)funding[p.id]={};
 const allocate=(p,person)=>{
  const amount=Math.min(remaining.get(p.id),rest.get(person)??0);
  if(amount>0){funding[p.id][person]=draftMinorText(amount,billDigits(draft));remaining.set(p.id,remaining.get(p.id)-amount);rest.set(person,rest.get(person)-amount);}
 };
 // Cover each payer's own share first, then assign unmatched contributions
 // in stable order. This is a suggestion, not an assertion of actual funding.
 for(const p of payments)allocate(p,p.payerId);
 for(const p of payments)for(const person of [...draft.participantIds].sort())allocate(p,person);
 if([...remaining.values(),...rest.values()].some(n=>n!==0))throw Error("Unable to suggest complete funding");
 return funding;
}
export function buildV3DraftPreview(draft,context){
 if(draft.currency!=="MYR"&&!draft.fx)throw Error("Foreign currency requires explicit quote and payment cost");
 const {totalMinor,rule}=v3DraftAllocations(draft),payments=paymentRows(draft),funding=[];
 const walletPayments=context.methodIds.includes("WALLET:"+draft.currency)?[]:payments.filter(p=>p.methodId==="WALLET:"+draft.currency);
 let walletFunding=null,walletBookMinor=null;
 if(walletPayments.length){
  const s=context.snapshot;
  if(draft.currency==="MYR"||walletPayments.length!==1||s?.walletAuthority!==1||s.ownerId!==context.ownerId)throw Error("Select at most one foreign wallet payment with verified wallet history");
  const wallet=projectV3Wallet(s.walletEvents,{ownerId:s.ownerId,asOfDate:s.asOfDate,activities:s.legacy.activities}).wallets.find(w=>w.currency===draft.currency);
  if(!wallet||wallet.lastDate>draft.date)throw Error("Foreign wallet unavailable on this date");
  walletBookMinor=disposeV3ForeignCash(wallet,{foreignMinor:walletPayments[0].minor,kind:"spend"}).bookCostReleasedMinor;
  if(walletBookMinor<=0)throw Error("Wallet payment must release positive book cost");
  walletFunding={paymentId:walletPayments[0].id,expectedVersion:wallet.version};
 }
 if(draft.fundingReviewed!==true)throw Error("Review and confirm payment funding allocations");
 for(const p of payments)for(const participantId of draft.participantIds){
  const raw=draft.funding?.[p.id]?.[participantId]??"0";
  const minor=parseV3DraftMinor(raw,{digits:billDigits(draft)});
  if(minor>0)funding.push({paymentId:p.id,participantId,minor});
 }
 const input={ownerId:draft.ownerId,splitId:draft.splitId,operationId:draft.operationId,date:draft.date,currency:draft.currency,category:draft.category,note:draft.note??"",totalMinor,participantIds:draft.participantIds,selfId:"self",rule,payments,funding,activitySelection:draft.activitySelection};
 if(draft.currency!=="MYR"){
  input.fx={rate:draft.fx.rate,rateDate:draft.fx.rateDate,source:draft.fx.source,costs:payments.map(p=>{
   if(walletFunding?.paymentId===p.id)return {paymentId:p.id,status:"actual",actualDebitMinor:walletBookMinor,feeMinor:0,feeIncluded:false,rule:{mode:"proportional"}};
   const c=draft.fx.costs?.[p.id];if(!c||!["estimated","actual"].includes(c.status))throw Error("Choose each payment cost status");
   if(c.status==="estimated")return {paymentId:p.id,status:"estimated",actualDebitMinor:null,feeMinor:0,feeIncluded:false,rule:null};
   const rule=c.rule?.mode==="manual"?{mode:"manual",allocations:funding.filter(f=>f.paymentId===p.id).map(f=>({participantId:f.participantId,minor:parseV3DraftMinor(c.rule.values?.[f.participantId]??"")}))}:c.rule;
   return {paymentId:p.id,status:"actual",actualDebitMinor:parseV3DraftMinor(c.actualDebit,{allowZero:false}),feeMinor:parseV3DraftMinor(c.fee||"0"),feeIncluded:c.feeIncluded,rule};
  })};
 }
 const command=buildV3SplitCreateCommand(input,walletFunding?{...context,methodIds:[...context.methodIds,"WALLET:"+draft.currency]}:context);
 if(walletFunding){if(walletFunding.paymentId===command.operationId)throw Error("Wallet and split operation IDs must differ");command.payload.walletFunding=walletFunding;}
 // Re-derive independently from the final wire payload.
 const computed=previewV3Split(command.payload);
 return {...command,computed,fxPreview:verifyV3FxSplitPayload(command.payload)};
}

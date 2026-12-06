// V3 typed ledger projections. Read-only foundation, not yet consumed by legacy UI.
// A split is NEVER a record. Consumption, merchant cash and obligations are distinct.
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid} from "./financeV3Contacts.js";
import {previewV3Split} from "./financeV3SplitCore.js";
import {verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {projectV3SplitChanges} from "./financeV3SplitChange.js";
import {projectV3SplitMoves} from "./financeV3SplitMove.js";
import {projectV3Refunds} from "./financeV3Refund.js";
import {projectV3FxConfirmations} from "./financeV3FxConfirmation.js";
const safe=(n,label)=>{if(!Number.isSafeInteger(n))throw Error(label+" exceeds integer precision");return n===0?0:n;};
const sum=(rows,get)=>rows.reduce((s,r)=>safe(s+get(r),"Ledger total"),0);
const key=(sourceType,id,...parts)=>[sourceType,id,...parts].map(encodeURIComponent).join(":");
export function projectV3Splits(splits,{ownerId,asOfDate,activities=[],refunds=[],fxConfirmations=[],splitMoves=[],debtEvents=[],splitChanges=[],debtStates=[],receipts=[]}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 if(!Array.isArray(splits))throw Error("Complete split snapshot required");
 const lifecycle=projectV3SplitChanges(splits,splitChanges,{ownerId,refunds,fxConfirmations,splitMoves,debtEvents,debtStates,receipts});
 const associations=projectV3SplitMoves(splitMoves,{ownerId,splits,activities,refunds,fxConfirmations,debtEvents});
 const confirmations=projectV3FxConfirmations(fxConfirmations,{ownerId,asOfDate,splits,activities,associations});
 const confirmedByPayment=new Map(confirmations.confirmed.map(c=>[c.payload.splitId+":"+c.payload.paymentId,c]));
 const ids=new Set(),ops=new Set(),transactions=[],personalEntries=[],cashMovements=[],obligations=[];let walletBookMinor=0;
 for(const row of splits){
  const p=row?.payload;
  if(row?.sourceType!=="split"||row.ownerId!==ownerId||row.version!==1||p?.ownerId!==ownerId||p.splitId!==row.id||p.currency!=="MYR"||p.date!==row.date||p.selfId!=="self")throw Error("Unverified split authority");
  const association=associations.get(row.id),activityId=association.activityId;
  v3Uuid(row.id,"split ID");v3Uuid(row.operationId,"operation ID");requireCalendarDate(row.date);
  if(ids.has(row.id)||ops.has(row.operationId))throw Error("Duplicate split authority");
  ids.add(row.id);ops.add(row.operationId);
  const fx=verifyV3FxSplitPayload(p);
  const fxDetails=fx?.details.map(d=>{const c=confirmedByPayment.get(row.id+":"+d.paymentId);return c?{...d,status:"actual",confirmationId:c.confirmationId,actualDebitMinor:c.payload.actualDebitMinor,feeMinor:c.payload.feeMinor,feeIncluded:c.payload.feeIncluded,recognizedMinor:c.computed.actualMinor,differenceMinor:c.computed.merchantCostMinor,rule:c.payload.rule,recognizedShares:d.referenceShares.map(r=>({participantId:r.participantId,minor:r.minor+(c.computed.deltaShares.find(x=>x.participantId===r.participantId)?.minor??0)}))}:d;})??null;
  const estimated=fxDetails?.some(d=>d.status==="estimated")??false;
  const estimatedOwnerMinor=sum((fxDetails??[]).filter(d=>d.payerId==="self"&&d.status==="estimated"),d=>d.recognizedMinor);
  const result=previewV3Split(p);
  if(!row.computed||row.computed.personalExpenseMinor!==result.personalExpenseMinor||row.computed.selfMerchantPaidMinor!==result.selfMerchantPaidMinor||row.computed.receivableMinor!==result.receivableMinor||row.computed.payableMinor!==result.payableMinor)throw Error("Unverified split totals");
  if(row.date>asOfDate||lifecycle.get(row.id).status!=="active")continue;
  const source={sourceType:"split",sourceId:row.id,ownerId,date:row.date,currency:"MYR"};
  const record={...source,key:key("split",row.id),category:p.category,note:p.note,personalExpenseMinor:result.personalExpenseMinor,
    billMinor:p.totalMinor,merchantPaidMinor:result.selfMerchantPaidMinor,receivableMinor:result.receivableMinor,payableMinor:result.payableMinor,version:1,activityId,associationVersion:association.version,foreignCurrency:p.fx?.currency??null,foreignTotalMinor:p.fx?.totalMinor??null,estimated,estimatedOwnerMinor,fxDetails};
  transactions.push(record);
  if(result.personalExpenseMinor>0)personalEntries.push({...source,key:key("split",row.id,"expense"),kind:"expense",minor:result.personalExpenseMinor,category:p.category,note:p.note,activityId,foreignCurrency:p.fx?.currency??null,estimated});
  // Keep each payment source separately auditable; method aggregation is downstream.
  for(const payment of p.payments.filter(x=>x.payerId==="self")){
   if(p.walletFunding?.paymentId===payment.id){walletBookMinor=safe(walletBookMinor+payment.minor,"Wallet split book cost");continue;}
    cashMovements.push({...source,key:key("split",row.id,"payment",payment.id),paymentId:payment.id,kind:"merchant-payment",method:payment.methodId,minor:-payment.minor,activityId,estimated:fxDetails?.find(x=>x.paymentId===payment.id)?.status==="estimated"});
  }
  for(const debt of result.obligations)obligations.push({...source,key:key("split",row.id,"debt",debt.contactId,debt.direction),contactId:debt.contactId,direction:debt.direction,originalMinor:debt.minor,outstandingMinor:debt.minor,activityId,associationVersion:association.version,dueDate:null});
 }
 const adjustments=projectV3Refunds(refunds,{ownerId,asOfDate,splits,activities,associations,fxConfirmations:confirmations.confirmed});
 return {transactions,walletBookMinor:walletBookMinor-sum(refunds.filter(r=>r.payload.walletFunding),r=>r.payload.totalMinor),personalEntries:[...personalEntries,...adjustments.personalEntries,...confirmations.personalEntries],cashMovements:[...cashMovements,...adjustments.cashMovements,...confirmations.cashMovements],obligations:[...obligations,...adjustments.obligations,...confirmations.obligations],refundTransactions:adjustments.transactions,fxConfirmationTransactions:confirmations.transactions};
}
export function summarizeV3Projection(projection){
 if(!projection||!Array.isArray(projection.personalEntries)||!Array.isArray(projection.cashMovements)||!Array.isArray(projection.obligations))throw Error("Complete split projection required");
 const expenseMinor=sum(projection.personalEntries,x=>x.minor);
 const cashMinor=sum(projection.cashMovements,x=>x.minor);
 const receivableMinor=sum(projection.obligations.filter(x=>x.direction==="receivable"),x=>x.outstandingMinor);
 const payableMinor=sum(projection.obligations.filter(x=>x.direction==="payable"),x=>x.outstandingMinor);
 if(-cashMinor+(projection.walletBookMinor??0)!==safe(expenseMinor+receivableMinor-payableMinor,"Conservation"))throw Error("Split projection conservation failure");
 return {expenseMinor,cashMinor,receivableMinor,payableMinor,incomeMinor:0};
}
// Explicit actual-cash adjustment, never feed split personal entries to the old cash engine.
export function applyV3MerchantCash(baseRows,projection,normalize=x=>String(x||"").trim()){
 if(!Array.isArray(baseRows)||!Array.isArray(projection?.cashMovements))throw Error("Verified account and split cash snapshots required");
 const rows=new Map();
 for(const original of baseRows){
  const method=normalize(original.method),sen=Math.round(Number(original.balance)*100);
  if(!method||!Number.isFinite(Number(original.balance))||!Number.isSafeInteger(sen)||Math.abs(Number(original.balance)*100-sen)>.00001||rows.has(method))throw Error("Invalid base account balance");
  rows.set(method,{...original,splitMerchantOutMinor:0,merchantRefundInMinor:0,estimatedOwnerMinor:0,balanceMinor:sen});
 }
 for(const cash of projection.cashMovements){
  if(!Number.isSafeInteger(cash.minor)||!(cash.sourceType==="split"&&cash.kind==="merchant-payment"&&cash.minor<0||cash.sourceType==="refund"&&cash.kind==="merchant-refund"&&cash.minor>0||cash.sourceType==="fx-confirmation"&&cash.kind==="fx-payment-adjustment"&&cash.minor!==0))throw Error("Invalid split merchant cash");
  const method=normalize(cash.method);if(!method)throw Error("Invalid split payment method");
  if(!rows.has(method))rows.set(method,{method,openingBalance:0,income:0,expense:0,transferIn:0,transferOut:0,claimIn:0,claimOut:0,splitMerchantOutMinor:0,merchantRefundInMinor:0,estimatedOwnerMinor:0,balanceMinor:0});
  const row=rows.get(method);
  if(cash.sourceType==="refund")row.merchantRefundInMinor=safe(row.merchantRefundInMinor+cash.minor,"Merchant refund inflow");else row.splitMerchantOutMinor=safe(row.splitMerchantOutMinor-cash.minor,"Split merchant outflow");
  if(cash.estimated)row.estimatedOwnerMinor=safe(row.estimatedOwnerMinor-cash.minor,"Estimated account debit");
  row.balanceMinor=safe(row.balanceMinor+cash.minor,"Account balance");
 }
 return [...rows.values()].map(({balanceMinor,splitMerchantOutMinor,merchantRefundInMinor,...row})=>({...row,splitMerchantOut:splitMerchantOutMinor/100,merchantRefundIn:merchantRefundInMinor/100,balance:balanceMinor/100}));
}

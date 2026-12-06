// Read-only quote for foreign wallet funding. NOT an executable command.
// Existing wallet.spend and split/debt/refund writers must never be composed
// as separate writes: that would duplicate expense or invent MYR cash.
// A future atomic authority must independently verify these frozen facts.
import {projectV3Wallet} from "./financeV3Wallet.js";
import {disposeV3ForeignCash,acquireV3ForeignCash,allocateV3ActualPaymentCost} from "./financeV3FxCost.js";
import {deriveV3FxBill,V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {planV3NativeAllocations} from "./financeV3NativeDebt.js";
import {projectV3Splits} from "./financeV3LedgerProjection.js";
import {replayV3DebtEvents} from "./financeV3DebtProjection.js";
import {verifyV3RefundHistory,v3RefundCapacity} from "./financeV3Refund.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid} from "./financeV3Contacts.js";
const MAX=99999999999999;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const positive=n=>Number.isSafeInteger(n)&&n>0&&n<=MAX;
const signed=n=>{if(!Number.isSafeInteger(n)||Math.abs(n)>MAX)throw Error("Linked wallet amount exceeds precision");return n===0?0:n;};
const sum=xs=>xs.reduce((n,x)=>signed(n+x),0);
function opening(snapshot,{ownerId,currency,date,expectedWalletVersion}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(date);
 if(snapshot?.ownerId!==ownerId||snapshot.authoritySchema!==1||snapshot.walletAuthority!==1||!Object.hasOwn(V3_FX_DIGITS,currency)||!Array.isArray(snapshot.walletEvents)||!Array.isArray(snapshot.legacy?.activities)||date>requireCalendarDate(snapshot.asOfDate))throw Error("Complete owner wallet authority and actual date required");
 const state=projectV3Wallet(snapshot.walletEvents,{ownerId,asOfDate:snapshot.asOfDate,activities:snapshot.legacy.activities}).wallets.find(w=>w.currency===currency)??{currency,foreignMinor:0,costMinor:0,version:0,lastDate:null};
 if(!Number.isSafeInteger(expectedWalletVersion)||expectedWalletVersion!==state.version||state.version>=MAX)throw Error("Foreign wallet revision conflict");
 if(state.lastDate&&date<state.lastDate)throw Error("Foreign wallet operations must follow actual chronological dates");
 return state;
}
function movement(state,foreignMinor,{date,direction,incomingBookMinor=null}){
 if(!positive(foreignMinor))throw Error("Positive original-currency wallet amount required");
 if(direction==="out"){
  if(incomingBookMinor!==null)throw Error("Wallet outflow cannot claim incoming book cost");
  const r=disposeV3ForeignCash(state,{foreignMinor,kind:"spend"});
  // No standalone expense: the source split or settlement recognizes it.
  if(!positive(r.bookCostReleasedMinor))throw Error("Wallet-linked payment must release positive MYR book cost");
  return {before:structuredClone(state),after:{...r.state,version:state.version+1,lastDate:date},foreignDeltaMinor:-foreignMinor,bookDeltaMinor:-r.bookCostReleasedMinor,myrCashDeltaMinor:0,standaloneExpenseMinor:0};
 }
 if(direction!=="in"||!positive(incomingBookMinor))throw Error("Explicit positive MYR book basis required for wallet receipt");
 const r=acquireV3ForeignCash(state,{foreignMinor,myrCostMinor:incomingBookMinor});
 // acquireV3ForeignCash computes a MYR exchange debit for ordinary purchases;
 // this receipt comes from a debtor or merchant, NOT from a MYR account.
 return {before:structuredClone(state),after:{...r.state,version:state.version+1,lastDate:date},foreignDeltaMinor:foreignMinor,bookDeltaMinor:incomingBookMinor,myrCashDeltaMinor:0,standaloneExpenseMinor:0};
}
function checkMovement(m){
 if(m.after.foreignMinor-m.before.foreignMinor!==m.foreignDeltaMinor||m.after.costMinor-m.before.costMinor!==m.bookDeltaMinor||m.myrCashDeltaMinor!==0||m.standaloneExpenseMinor!==0)throw Error("Linked wallet conservation failure");
 return m;
}
// One wallet/version per quote. The selection is explicit; all other payments
// retain their original cost treatment. Sort by immutable payment ID so
// rounding is reproducible and never depends on form row order.
export function planV3WalletSplitFunding({snapshot,ownerId,splitId,date,fx,participantIds,selectedPayments,expectedWalletVersion}){
 v3Uuid(splitId,"split ID");
 if(!Array.isArray(snapshot?.splits)||snapshot.splits.some(s=>s.id===splitId))throw Error("Wallet funding is only a new split preview");
 if(!Array.isArray(selectedPayments)||!selectedPayments.length||selectedPayments.length>1000)throw Error("Explicit wallet-funded payment selection required");
 const before=opening(snapshot,{ownerId,currency:fx?.currency,date,expectedWalletVersion});
 const bill=deriveV3FxBill(fx,participantIds,date),byId=new Map(bill.details.map(p=>[p.paymentId,p]));
 let state=before;const rows=[],seen=new Set();
 for(const selection of [...selectedPayments].sort((a,b)=>String(a?.paymentId).localeCompare(String(b?.paymentId)))){
  if(!exact(selection,["paymentId","differenceRule"])||seen.has(selection.paymentId))throw Error("Duplicate or invalid wallet payment selection");
  const p=byId.get(selection.paymentId);
  if(!p||p.payerId!=="self"||p.status!=="estimated")throw Error("Only owner draft payments without confirmed costs can use wallet funding");
  seen.add(selection.paymentId);
  const m=checkMovement(movement(state,p.originalMinor,{date,direction:"out"}));
  const cost=allocateV3ActualPaymentCost({referenceShares:p.referenceShares,actualDebitMinor:-m.bookDeltaMinor,feeMinor:0,feeIncluded:false,rule:selection.differenceRule});
  rows.push({paymentId:p.paymentId,foreignMinor:p.originalMinor,bookCostMinor:-m.bookDeltaMinor,referenceMinor:p.referenceMinor,differenceMinor:cost.differenceMinor,shares:cost.allocations.map(a=>({participantId:a.participantId,minor:a.confirmedMinor})),wallet:m});
  state=m.after;
  if(state.version>MAX)throw Error("Foreign wallet revision exceeds precision");
 }
 const bookCostMinor=sum(rows.map(r=>r.bookCostMinor)),foreignMinor=sum(rows.map(r=>r.foreignMinor));
 if(before.costMinor-state.costMinor!==bookCostMinor||before.foreignMinor-state.foreignMinor!==foreignMinor)throw Error("Split wallet funding conservation failure");
 return {previewOnly:true,kind:"split.wallet-funding",ownerId,splitId,date,currency:fx.currency,before:structuredClone(before),after:structuredClone(state),rows,foreignMinor,bookCostMinor,myrCashDeltaMinor:0,standaloneExpenseMinor:0};
}
// Native debt repayment with actual foreign cash (NOT conversion to MYR).
// For receipts a positive agreed MYR acquisition basis is explicit; for
// payments the existing wallet book basis is released, never a market quote.
// FX result = wallet asset movement - receivable book released + payable
// book released. No ordinary income/expense or fictional bank movements.
export function planV3WalletNativeSettlement({snapshot,ownerId,contactId,currency,date,direction,allocations,expectedWalletVersion,receiptBookMinor=null,allowCrossActivity=false,confirmed}){
 if(confirmed!==true||!["receivable","payable"].includes(direction))throw Error("Explicit native wallet settlement confirmation required");
 v3Uuid(contactId,"contact ID");
 const before=opening(snapshot,{ownerId,currency,date,expectedWalletVersion});
 if(!Array.isArray(snapshot.splits)||!Array.isArray(snapshot.debtEvents))throw Error("Complete debt authority required");
 const projected=projectV3Splits(snapshot.splits,{ownerId,asOfDate:snapshot.asOfDate,activities:snapshot.legacy.activities,refunds:snapshot.refunds??[],fxConfirmations:snapshot.fxConfirmations??[],splitMoves:snapshot.splitMoves??[],debtEvents:snapshot.debtEvents});
 const debt=replayV3DebtEvents(projected.obligations,snapshot.debtEvents,{ownerId,asOfDate:snapshot.asOfDate});
 // Existing native planner requires positive actual cash for its settlement
 // shape. The value below is a calculation-only sentinel, never persisted
 // or reported: book releases are independent of the cash input.
 const plan=planV3NativeAllocations({obligations:debt.obligations,allocations,ownerId,contactId,currency,date,kind:"settlement",direction,actualMyrMinor:1,allowCrossActivity});
 const foreignMinor=direction==="receivable"?plan.receiveForeignMinor:plan.payForeignMinor;
 const m=checkMovement(movement(before,foreignMinor,{date,direction:direction==="receivable"?"in":"out",incomingBookMinor:receiptBookMinor}));
 const gainMinor=signed(m.bookDeltaMinor-plan.receiveBookMinor+plan.payBookMinor);
 return {previewOnly:true,kind:"debt.wallet-settlement",ownerId,contactId,currency,date,direction,allowCrossActivity,rows:plan.rows,foreignMinor,receiveBookMinor:plan.receiveBookMinor,payBookMinor:plan.payBookMinor,wallet:m,realizedFxMinor:gainMinor,myrCashDeltaMinor:0,standaloneExpenseMinor:0};
}

// Merchant refunds received as foreign notes or a foreign wallet balance.
// Initially only a return of cost (no refund FX excess) is supported. The
// MYR allocation is an explicit book-cost reduction, not converted cash.
export function planV3WalletMerchantRefund({snapshot,ownerId,splitId,refundId,currency,date,expectedWalletVersion,shares,confirmed}){
 v3Uuid(splitId,"split ID");v3Uuid(refundId,"refund ID");
 if(confirmed!==true||snapshot?.refundAuthority!==1||!Array.isArray(snapshot.refunds)||!Array.isArray(snapshot.splits))throw Error("Verified refund authority and confirmation required");
 const before=opening(snapshot,{ownerId,currency,date,expectedWalletVersion});
 const ctx={ownerId,asOfDate:snapshot.asOfDate,splits:snapshot.splits,fxConfirmations:snapshot.fxConfirmations??[]};
 const history=verifyV3RefundHistory(snapshot.refunds,ctx);
 const origin=snapshot.splits.find(s=>s.id===splitId);
 if(!origin||origin.ownerId!==ownerId||origin.payload?.fx?.currency!==currency||date<origin.date||!origin.payload.participantIds.includes("self")||history.some(r=>r.refundId===refundId))throw Error("Wallet refund outside original bill or refund identity");
 const prior=history.filter(r=>r.payload.splitId===splitId);
 const limits=new Map(v3RefundCapacity(origin,prior,ctx.fxConfirmations,date).map(a=>[a.participantId,a]));
 if(!Array.isArray(shares)||!shares.length||shares.length>200)throw Error("Explicit wallet refund shares required");
 const ids=new Set(),rows=[];
 for(const s of shares){
  if(!exact(s,["participantId","foreignMinor","bookMinor"])||ids.has(s.participantId)||!positive(s.foreignMinor)||!positive(s.bookMinor))throw Error("Invalid or duplicate wallet refund share");
  const cap=limits.get(s.participantId);
  if(!cap||s.bookMinor>cap.remaining||s.foreignMinor>cap.foreignRemaining)throw Error("Wallet refund exceeds original participant share");
  ids.add(s.participantId);rows.push({...s});
 }
 rows.sort((a,b)=>a.participantId<b.participantId?-1:a.participantId>b.participantId?1:0);
 const foreignMinor=sum(rows.map(s=>s.foreignMinor)),bookMinor=sum(rows.map(s=>s.bookMinor));
 const wallet=checkMovement(movement(before,foreignMinor,{date,direction:"in",incomingBookMinor:bookMinor}));
 const personalExpenseMinor=-(rows.find(s=>s.participantId==="self")?.bookMinor??0)||0;
 const obligations=rows.filter(s=>s.participantId!=="self").map(s=>({contactId:s.participantId,direction:"payable",minor:s.bookMinor}));
 const payableMinor=sum(obligations.map(d=>d.minor));
 if(wallet.bookDeltaMinor!==-personalExpenseMinor+payableMinor)throw Error("Wallet refund conservation failure");
 return {previewOnly:true,kind:"refund.wallet-receipt",ownerId,splitId,refundId,date,currency,expectedRefundVersion:prior.length,foreignMinor,bookMinor,shares:rows,wallet,personalExpenseMinor,obligations,payableMinor,myrCashDeltaMinor:0,standaloneExpenseMinor:0};
}

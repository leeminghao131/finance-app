// V3 unified read model: no fabricated records, no mutation, no UI write enablement.
// Consumers must use personal entries for expense and actual movements for cash.
import {requireCalendarDate} from "./financeCalendar.js";
import {cents} from "./financeStage1Analytics.js";
import {calculateMethodBalances,openingTotal} from "./financeOpeningBalance.js";
import {claimCashMovements,claimCashSenUntil,withClaimMethodBalances} from "./financeClaims.js";
import {projectV3Splits,applyV3MerchantCash} from "./financeV3LedgerProjection.js";
import {replayV3DebtEvents,summarizeV3Debts,projectV3DebtNotifications} from "./financeV3DebtProjection.js";
import {v3Uuid} from "./financeV3Contacts.js";
import {projectV3DebtStates} from "./financeV3DebtState.js";
import {projectV3Wallet,reconcileV3WalletSplitFunding} from "./financeV3Wallet.js";
const safe=(n,label)=>{if(!Number.isSafeInteger(n))throw Error(label+" exceeds integer precision");return n===0?0:n;};
const sum=(rows,get)=>rows.reduce((s,r)=>safe(s+get(r),"Ledger total"),0);
const idKey=(type,id)=>type+":"+encodeURIComponent(String(id));
const methodDefault=x=>String(x||"").trim();
const compare=(a,b)=>a<b?-1:a>b?1:0;
function readLegacyPersonal(legacy,ownerId,asOfDate){
 const seen=new Set(),activityIds=new Set(legacy.activities.map(a=>{
  if(a.userId!==ownerId)throw Error("Activity owner mismatch");
  return a.id;
 })),links=new Map();
 for(const l of legacy.activityLinks){
  if(l.userId!==ownerId||!activityIds.has(l.activityId)||links.has(String(l.recordId)))throw Error("Invalid Activity linkage");
  if(!l.removedAt)links.set(String(l.recordId),l.activityId);
 }
 const rows=[];
 for(const r of legacy.records){
  const id=String(r.id??"");if(!id||seen.has(id)||r.deleted_at||!["income","expense"].includes(r.type))throw Error("Invalid legacy active Record");
  seen.add(id);requireCalendarDate(r.date);
  const minor=cents(r.amount);
  if(minor<=0||typeof r.category!=="string"||!r.category)throw Error("Invalid personal entry");
  if(r.date>asOfDate)continue;
  rows.push({sourceType:"record",sourceId:id,key:idKey("record",id),ownerId,date:r.date,currency:"MYR",kind:r.type,minor,category:r.category,note:r.note??"",method:r.method||null,activityId:r.type==="expense"?links.get(id)??null:null,foreignCurrency:r.fx_currency||null});
 }
 return rows;
}
export function summarizeV3PersonalEntries(entries,{ownerId,first,last,activityId}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(first);requireCalendarDate(last);
 if(first>last||!Array.isArray(entries))throw Error("Invalid personal report range");
 if(activityId!=null)v3Uuid(activityId,"Activity ID");
 let incomeMinor=0,expenseMinor=0,count=0;const categories=new Map(),daily=new Map(),keys=new Set();
 for(const r of entries){
  if(r.ownerId!==ownerId||!["record","split","refund","settlement-adjustment","fx-confirmation","wallet"].includes(r.sourceType)||!["income","expense"].includes(r.kind)||!Number.isSafeInteger(r.minor)||(r.sourceType==="refund"?r.kind!=="expense"||r.minor>=0:r.sourceType==="settlement-adjustment"?r.minor===0:r.sourceType==="fx-confirmation"?r.kind!=="expense"||r.minor===0:r.minor<=0)||typeof r.key!=="string"||!r.key||keys.has(r.key))throw Error("Invalid or duplicate personal entry");
  keys.add(r.key);requireCalendarDate(r.date);
  if(r.date<first||r.date>last||(activityId!=null&&r.activityId!==activityId))continue;
  count++;
  const d=daily.get(r.date)||{date:r.date,incomeMinor:0,expenseMinor:0};
  if(r.kind==="income"){incomeMinor=safe(incomeMinor+r.minor,"Income");d.incomeMinor=safe(d.incomeMinor+r.minor,"Daily income");}
  else{
   if(typeof r.category!=="string"||!r.category)throw Error("Invalid expense category");
   expenseMinor=safe(expenseMinor+r.minor,"Expense");d.expenseMinor=safe(d.expenseMinor+r.minor,"Daily expense");
   categories.set(r.category,safe((categories.get(r.category)||0)+r.minor,"Category expense"));
  }
  daily.set(r.date,d);
 }
 return {incomeMinor,expenseMinor,netMinor:safe(incomeMinor-expenseMinor,"Personal net"),count,
 categories:[...categories].map(([category,minor])=>({category,minor})).sort((a,b)=>b.minor-a.minor||compare(a.category,b.category)),
 daily:[...daily.values()].sort((a,b)=>compare(a.date,b.date))};
}
function applyDebtCash(base,movements,normalize){
 const map=new Map(base.map(r=>[r.method,{...r,settlementInMinor:0,settlementOutMinor:0,balanceMinor:cents(r.balance)}]));
 for(const m of movements){
  const method=normalize(m.method);if(!method||!Number.isSafeInteger(m.minor)||m.minor===0)throw Error("Invalid settlement cash movement");
  if(!map.has(method))map.set(method,{method,openingBalance:0,income:0,expense:0,transferIn:0,transferOut:0,claimOut:0,claimIn:0,splitMerchantOut:0,balanceMinor:0,settlementInMinor:0,settlementOutMinor:0});
  const r=map.get(method),field=m.minor>0?"settlementInMinor":"settlementOutMinor";
  r[field]=safe(r[field]+Math.abs(m.minor),"Settlement method total");r.balanceMinor=safe(r.balanceMinor+m.minor,"Account balance");
 }
 return [...map.values()].map(({balanceMinor,settlementInMinor,settlementOutMinor,...r})=>({...r,balance:balanceMinor/100,settlementIn:settlementInMinor/100,settlementOut:settlementOutMinor/100}));
}
export function buildV3ReadModel({snapshot,ownerId,asOfDate,accountMethods,openingBalances,normalizeMethod=methodDefault,recordMethod=r=>r.method,readRevisions}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 if(snapshot?.ownerId!==ownerId||snapshot.asOfDate!==asOfDate||!snapshot.legacy||!Array.isArray(snapshot.splits))throw Error("Verified unified owner snapshot required");
 const legacy=snapshot.legacy;
 for(const k of ["records","deletedRecords","transfers","deletedTransfers","activities","activityLinks","claims","repayments","monthRows"])if(!Array.isArray(legacy[k]))throw Error("Incomplete legacy snapshot");
 if(!Array.isArray(accountMethods)||!openingBalances||typeof openingBalances!=="object"||Array.isArray(openingBalances))throw Error("Complete account configuration required");
 const projection=projectV3Splits(snapshot.splits,{ownerId,asOfDate,activities:legacy.activities,refunds:snapshot.refunds??[],fxConfirmations:snapshot.fxConfirmations??[],splitMoves:snapshot.splitMoves??[],debtEvents:snapshot.debtEvents,splitChanges:snapshot.splitChanges??[],debtStates:snapshot.debtStates??[],receipts:snapshot.receipts??[]});
 const rawDebt=replayV3DebtEvents(projection.obligations,snapshot.debtEvents,{ownerId,asOfDate});
 const notificationState=snapshot.notificationAuthority===1?projectV3DebtStates(rawDebt.obligations,snapshot.debtStates,ownerId):null;
 const debt=notificationState?{...rawDebt,obligations:notificationState.obligations}:rawDebt;
 const debtSummary=summarizeV3Debts(debt.obligations,{ownerId,asOfDate});
 const wallet=reconcileV3WalletSplitFunding(projectV3Wallet(snapshot.walletEvents??[],{ownerId,asOfDate,activities:legacy.activities}),snapshot.splits,snapshot.refunds??[],snapshot.debtEvents);
 const personalEntries=[...readLegacyPersonal(legacy,ownerId,asOfDate),...projection.personalEntries,...debt.personalEntries,...wallet.personalEntries];
 const first=personalEntries.reduce((earliest,e)=>e.date<earliest?e.date:earliest,asOfDate);
 const personal=summarizeV3PersonalEntries(personalEntries,{ownerId,first,last:asOfDate});
 const claimMovements=claimCashMovements(legacy.claims,legacy.repayments);
 const currentRecords=legacy.records.filter(r=>r.date<=asOfDate).map(r=>({...r,method:recordMethod(r)}));
 const currentTransfers=legacy.transfers.filter(r=>r.date<=asOfDate);
 const oldAccounts=withClaimMethodBalances(calculateMethodBalances(currentRecords,currentTransfers,accountMethods,openingBalances,normalizeMethod),claimMovements,asOfDate,normalizeMethod);
 const merchantAccounts=applyV3MerchantCash(oldAccounts,projection,normalizeMethod);
 const accounts=applyDebtCash(merchantAccounts,debt.cashMovements,normalizeMethod);
 for(const a of accounts){a.walletCashDeltaMinor=0;}
 for(const m of wallet.cashMovements){const method=normalizeMethod(m.method);if(!method)throw Error("Invalid wallet cash account");let a=accounts.find(r=>r.method===method);if(!a){a={method,balance:0,walletCashDeltaMinor:0};accounts.push(a);}a.balance=safe(cents(a.balance)+m.minor,"Wallet MYR account balance")/100;a.walletCashDeltaMinor=safe(a.walletCashDeltaMinor+m.minor,"Wallet account movement");}
 const legacyIncome=sum(currentRecords.filter(r=>r.type==="income"),r=>cents(r.amount));
 const legacyExpense=sum(currentRecords.filter(r=>r.type==="expense"),r=>cents(r.amount));
 const merchantCashMinor=sum(projection.cashMovements,m=>m.minor);
 const settlementCashMinor=sum(debt.cashMovements,m=>m.minor);
 const claimCashMinor=claimCashSenUntil(claimMovements,asOfDate);
 const totalBalanceMinor=[cents(openingTotal(openingBalances)),legacyIncome,-legacyExpense,claimCashMinor,merchantCashMinor,settlementCashMinor,wallet.myrCashDeltaMinor].reduce((s,n)=>safe(s+n,"Cash balance"),0);
 if(sum(accounts,a=>cents(a.balance))!==totalBalanceMinor)throw Error("Account and aggregate cash totals disagree");
 const splitExpense=sum(projection.personalEntries,e=>e.minor)+sum(debt.personalEntries,e=>e.kind==="expense"?e.minor:-e.minor);
 if(safe(-merchantCashMinor-settlementCashMinor+wallet.linkedBookMinor-wallet.linkedRefundBookMinor-wallet.linkedDebtBookMinor,"Split actual outflow")!==safe(splitExpense+debtSummary.receivableMinor-debtSummary.payableMinor-debt.fxGainMinor,"Split conservation"))throw Error("Split/debt conservation failure");
 const notifications=projectV3DebtNotifications(debt.obligations,{ownerId,asOfDate,readRevisions:notificationState?.readRevisions??readRevisions});
 return {ownerId,asOfDate,personalEntries,personal,accounts,totalBalanceMinor,wallet,totalAssetBookMinor:safe(totalBalanceMinor+wallet.bookCostMinor,"Total cash assets at book cost"),merchantCashMinor,settlementCashMinor,claimCashMinor,settlementFxGainMinor:debt.fxGainMinor,
  splitTransactions:projection.transactions,refundTransactions:projection.refundTransactions,fxConfirmationTransactions:projection.fxConfirmationTransactions,estimatedOwnerMinor:sum(projection.transactions,r=>r.estimatedOwnerMinor??0),hasEstimatedFx:projection.transactions.some(r=>r.estimated),debt, debtSummary,notifications};
}

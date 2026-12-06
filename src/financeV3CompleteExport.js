import * as XLSX from "xlsx";
import {buildFinanceWorkbook,verifyFinanceWorkbook} from "./financeExcel.js";
import {deriveV3ReportContext} from "./financeV3Reports.js";
import {activeV3Splits} from "./financeV3SplitChange.js";
const sources={splits:"V3 Split history",splitChanges:"V3 Split corrections",debtEvents:"V3 Debt events",refunds:"V3 Refunds",fxConfirmations:"V3 FX confirmations",walletEvents:"V3 Wallet events",splitMoves:"V3 Split links",contacts:"V3 Contacts",activityOperations:"V3 Activity operations",debtStates:"V3 Debt reminders",receipts:"V3 Receipt metadata",legacyOperations:"V3 Original operations",settingsOperations:"V3 Settings operations"};
function splitText(text){
 const parts=[];
 for(let i=0;i<text.length;){let end=Math.min(i+30000,text.length);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;parts.push(text.slice(i,end));i=end;}
 return parts;
}
export function buildV3CompleteWorkbook(snapshot){
 const ctx=deriveV3ReportContext(snapshot),m=ctx.model,l=snapshot.legacy,s=l.settingsRow??{};
 const {workbook,stats}=buildFinanceWorkbook({records:l.records,deletedRecords:l.deletedRecords,transfers:l.transfers,deletedTransfers:l.deletedTransfers,monthRows:l.monthRows,budgetTemplate:s.category_budgets??{},forecastPlans:s.forecast_plans??[],openingBalances:s.opening_balances??{},savingsGoals:s.savings_goals??[],recurringBills:s.recurring_bills??[],reviewState:s.review_state??{},accountChecks:s.account_checks??[],savedFilters:s.saved_filters??[],customOptions:s.custom_options??{},activities:l.activities,activityLinks:l.activityLinks,claims:l.claims,claimRepayments:l.repayments,scope:"all",includeRecycleBin:true,exportedOn:m.asOfDate});
 verifyFinanceWorkbook(workbook,stats);
 const expected={};
 function sheet(name,rows){
  if(rows.length>1048576||rows.some(r=>r.some(v=>typeof v==="string"&&v.length>32767)))throw Error("Excel source exceeds sheet or cell capacity; no data silently truncated");
  const ws=XLSX.utils.aoa_to_sheet(rows);XLSX.utils.book_append_sheet(workbook,ws,name);expected[name]=rows;
 }
 sheet("Unified Summary",[["Metric","Value"],["As of MY",m.asOfDate],["Personal income MYR",m.personal.incomeMinor/100],["Personal expense MYR",m.personal.expenseMinor/100],["MYR cash balance",m.totalBalanceMinor/100],["Foreign wallet cost MYR",m.wallet.bookCostMinor/100],["Total cash assets book MYR",m.totalAssetBookMinor/100],["Receivable MYR",m.debtSummary.receivableMinor/100],["Payable MYR",m.debtSummary.payableMinor/100],["Settlement FX gain MYR",m.settlementFxGainMinor/100],["Active splits",activeV3Splits(snapshot).length],["Important","Legacy Export Summary is only for original records; use Unified Summary for all V3 balances."],["Estimated FX",m.hasEstimatedFx?"Yes":"No"],["Backup","Not a database restore backup. Receipt files themselves are not included."]]);
 sheet("Unified Personal Ledger",[["Source type","Source ID","Date","Type","Category","Personal MYR","Method","Activity ID"],...m.personalEntries.map(r=>[r.sourceType,String(r.sourceId),r.date,r.kind,r.category,r.minor/100,r.method??"",r.activityId??""])]);
 sheet("Unified Cash Ledger",[["Source type","Source ID","Date","Kind","Method","Cash delta MYR"],...ctx.cash.map(r=>[r.sourceType,String(r.sourceId),r.date,r.kind,r.method,r.minor/100])]);
 sheet("Unified Accounts",[["Method","Balance MYR"],...m.accounts.map(r=>[r.method,r.balance])]);
 sheet("Unified Wallet balances",[["Currency","Foreign minor units","Book MYR","Version"],...m.wallet.wallets.map(r=>[r.currency,r.foreignMinor,r.costMinor/100,r.version])]);
 sheet("Unified Debt balances",[["Debt key","Direction","Contact ID","Outstanding MYR","Activity ID","Version"],...m.debt.obligations.map(r=>[r.key,r.direction,r.contactId,r.outstandingMinor/100,r.activityId??"",r.version])]);
 for(const [key,name] of Object.entries(sources)){
  const list=snapshot[key]??[];
  if(!Array.isArray(list))throw Error("Incomplete export source "+key);
  const rows=[["Source ID","Date","Part","Parts","Exact JSON"]];
  for(const r of list){const id=String(r.id??r.refundId??r.confirmationId??r.operationId??r.payload?.id??""),date=r.date??r.payload?.date??r.createdAt??"",parts=splitText(JSON.stringify(r));for(let i=0;i<parts.length;i++)rows.push([id,date,i+1,parts.length,parts[i]]);}
  sheet(name,rows);
 }
 // Preserve the legacy workbook checks and verify every appended cell after serialization.
 const bytes=verifyFinanceWorkbook(workbook,stats);
 const roundtrip=XLSX.read(bytes,{type:"array",cellDates:false});
 for(const [name,rows] of Object.entries(expected)){
  const actual=XLSX.utils.sheet_to_json(roundtrip.Sheets[name],{header:1,raw:true,defval:"",blankrows:true});
  if(JSON.stringify(actual)!==JSON.stringify(rows))throw Error("Unified Excel verification failed: "+name);
 }
 return {bytes,stats:{...stats,splitCount:snapshot.splits.length,sheets:workbook.SheetNames.length}};
}
export async function downloadV3CompleteWorkbook(snapshot,guard){
 if(!guard())throw Error("Current verified owner required");
 const {bytes,stats}=buildV3CompleteWorkbook(snapshot);
 if(!guard())throw Error("Owner changed before export");
 const url=URL.createObjectURL(new Blob([bytes],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
 try{const a=document.createElement("a");a.href=url;a.download="MH_Finance_V3_"+snapshot.asOfDate+".xlsx";document.body.appendChild(a);a.click();a.remove();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return stats;
}

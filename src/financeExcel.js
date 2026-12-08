import * as XLSX from "xlsx";
import {effectiveActivitySplitEntries} from "./financeActivitySplitService.js";
import {activitySplitTotals,splitMinorText,actualActivitySplitCashMinor} from "./financeActivitySplit.js";
import { requireCalendarDate, localDateMY } from "./financeCalendar.js";
import { openingTotal, parseOpeningAmount } from "./financeOpeningBalance.js";
import {claimCashMovements,claimSummary} from "./financeClaims.js";

const HEADERS = {
  records: ["Record ID","Date","Type","Category","Method","Amount (RM)","Note","Version","Updated At","Original Currency","Original Amount","Reference Rate (to RM)","Rate Date","Rate Source"],
  transfers: ["Transfer ID","Date","From Method","To Method","Amount (RM)","Note","Version","Updated At"],
  budgets: ["Month","Category","Budget (RM)","Snapshot Version"],
  template: ["Category","Default Budget (RM)"],
  planned: ["Plan ID","Expected Date","Description","Expected Amount (RM)","Status"],
  opening: ["Method","Opening Balance (RM)"],
};
const cents = n=>Math.round(Number(n||0)*100);
const rm = c=>Math.round(c)/100;
const inMonth=(r,scope,month)=>scope==="all"||String(r.date??r.month??"").startsWith(month);

export function safeExcelText(value) {
  const text=String(value ?? "");
  // Strings like =SUM, +CMD, @... must remain inert if later copied into CSV.
  return /^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text) ? "'"+text : text;
}
export function excelDateNumber(value) {
  const iso=requireCalendarDate(value);
  const [y,m,d]=iso.split("-").map(Number);
  return Math.round((Date.UTC(y,m-1,d)-Date.UTC(1899,11,30))/86400000);
}
function makeSheet(workbook,name,headers,rows,dateColumns=[],amountColumns=[]) {
  const data=[headers,...rows];
  const ws=XLSX.utils.aoa_to_sheet(data);
  const width=headers.map((title,i)=>({wch:Math.min(46,Math.max(14,title.length+4,...rows.slice(0,100).map(r=>Math.min(40,String(r[i]??"").length+2))))}));
  ws["!cols"]=width;
  if(ws["!ref"]) ws["!autofilter"]={ref:ws["!ref"]};
  for(let row=2;row<=data.length;row++){
    for(const col of dateColumns){
      const cell=ws[XLSX.utils.encode_cell({r:row-1,c:col})];
      if(cell)cell.z="yyyy-mm-dd";
    }
    for(const col of amountColumns){
      const cell=ws[XLSX.utils.encode_cell({r:row-1,c:col})];
      if(cell)cell.z="#,##0.00";
    }
  }
  XLSX.utils.book_append_sheet(workbook,ws,name);
}
function asBudgetAmount(value) {
  if(value==="" || value===null || value===undefined)return "";
  const n=Number(value);
  return Number.isFinite(n)?rm(cents(n)):"";
}

export function buildFinanceWorkbook({
  records=[],deletedRecords=[],transfers=[],deletedTransfers=[],
  monthRows=[],budgetTemplate={},forecastPlans=[],openingBalances={},
  savingsGoals=[],recurringBills=[],reviewState={},accountChecks=[],savedFilters=[],customOptions={},
  activities=[],activityLinks=[],claims=[],claimRepayments=[],splitEntries=[],
  scope="all",month=localDateMY().slice(0,7),includeRecycleBin=false,
  exportedOn=localDateMY(),
} = {}) {
  if(!["all","month"].includes(scope))throw new Error("Unknown export scope");
  if(scope==="month" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Error("Invalid month");
  const effective=effectiveActivitySplitEntries(splitEntries);
  const activeSplits=effective.filter(r=>!r.voided);
  const selectedSplits=activeSplits.filter(r=>inMonth(r,scope,month));
  const splitBills=selectedSplits.filter(r=>r.kind==="expense"),splitPayments=selectedSplits.filter(r=>r.kind==="settlement");
  const allSplit=activitySplitTotals(activeSplits.filter(r=>r.kind==="expense"),activeSplits.filter(r=>r.kind==="settlement"),exportedOn);
  const scopeSplit=activitySplitTotals(splitBills,splitPayments,exportedOn);
  const selectedPersonal=splitBills.reduce((sum,r)=>sum+r.personalMinor,0);
  const validRecords=records.filter(r=>!r.deleted_at&&inMonth(r,scope,month));
  const validTransfers=transfers.filter(r=>!r.deleted_at&&inMonth(r,scope,month));
  const validBudgets=monthRows.filter(r=>scope==="all"||r.month===month);
  const validPlans=forecastPlans.filter(p=>inMonth(p,scope,month));
  const visibleClaims=claims.filter(c=>scope==="all"||c.paid_on.startsWith(month));
  const visibleRepayments=claimRepayments.filter(r=>scope==="all"||r.received_on.startsWith(month));
  const claimStatuses=new Map(claimSummary(claims,claimRepayments,exportedOn).rows.map(c=>[c.id,c]));
  const cashEvents=claimCashMovements(claims,claimRepayments)
    .filter(event=>event.date<=exportedOn&&(scope==="all"||event.date.startsWith(month)));
  const claimCashCents=cashEvents.reduce((sum,event)=>sum+event.sen,0);
  const claimAdvancedCents=cashEvents.filter(event=>event.kind==="advance")
    .reduce((sum,event)=>sum-event.sen,0);
  const claimReceivedCents=cashEvents.filter(event=>event.kind==="reimbursement")
    .reduce((sum,event)=>sum+event.sen,0);

  const recordRows=validRecords.map(r=>[
    safeExcelText(r.id),excelDateNumber(r.date),safeExcelText(r.type),
    safeExcelText(r.category),safeExcelText(r.method),
    rm(cents(r.amount)),safeExcelText(r.note),Number(r.version||1),
    safeExcelText(r.updated_at),safeExcelText(r.fx_currency||""),
    r.fx_currency?safeExcelText(r.fx_amount):"",r.fx_currency?safeExcelText(r.fx_rate):"",
    safeExcelText(r.fx_rate_date||""),safeExcelText(r.fx_provider||""),
  ]);
  const transferRows=validTransfers.map(r=>[
    safeExcelText(r.id),excelDateNumber(r.date),
    safeExcelText(r.fromMethod),safeExcelText(r.toMethod),
    rm(cents(r.amount)),safeExcelText(r.note),Number(r.version||1),
    safeExcelText(r.updated_at),
  ]);
  const monthlyRows=validBudgets.flatMap(row=>Object.entries(row.category_budgets||{})
    .map(([category,budget])=>[
      safeExcelText(row.month),safeExcelText(category),asBudgetAmount(budget),Number(row.version||1),
    ]));
  const claimRows=visibleClaims.map(c=>[
    safeExcelText(c.id),excelDateNumber(c.paid_on),safeExcelText(c.title),
    safeExcelText(c.claimant),safeExcelText(c.method),rm(cents(c.amount)),
    rm(cents(claimStatuses.get(c.id)?.repaid||0)),
    rm(cents(claimStatuses.get(c.id)?.outstanding||0)),
    safeExcelText(c.cancelled_at?"CANCELLED":claimStatuses.get(c.id)?.status||""),
    safeExcelText(c.submitted_on||""),safeExcelText(c.note),
    Number(c.version||1),safeExcelText(c.cancelled_at||""),
  ]);
  const claimRepaymentRows=visibleRepayments.map(r=>[
    safeExcelText(r.id),safeExcelText(r.claim_id),excelDateNumber(r.received_on),
    safeExcelText(r.method),rm(cents(r.amount)),safeExcelText(r.note),
    Number(r.version||1),safeExcelText(r.voided_at||""),
  ]);
  const templateRows=Object.entries(budgetTemplate).map(([category,budget])=>[
    safeExcelText(category),asBudgetAmount(budget),
  ]);
  const plannedRows=validPlans.map(p=>[
    safeExcelText(p.id),excelDateNumber(p.date),safeExcelText(p.note),
    rm(cents(p.amount)),"NOT ACTUAL INCOME",
  ]);
  const initialCents = Math.round(openingTotal(openingBalances) * 100);
  const openingRows = Object.entries(openingBalances).map(([method,amount])=>[
    safeExcelText(method),parseOpeningAmount(amount),
  ]);
  const incomeCents=validRecords.filter(r=>r.type==="income").reduce((n,r)=>n+cents(r.amount),0);
  const expenseCents=validRecords.filter(r=>r.type==="expense").reduce((n,r)=>n+cents(r.amount),0);
  // Export all selected rows faithfully, INCLUDING future-dated source records.
  // Ledger balance is different: only money dated on/before the export date
  // may affect today's cash. Include all historical rows even in month scope.
  const throughDate=rows=>rows.filter(r=>r.date<=exportedOn&&!r.deleted_at);
  const fullActual=throughDate(records);
  const actualIncomeCents=fullActual.filter(r=>r.type==="income").reduce((n,r)=>n+cents(r.amount),0);
  const actualExpenseCents=fullActual.filter(r=>r.type==="expense").reduce((n,r)=>n+cents(r.amount),0);
  const allClaimCashCents=claimCashMovements(claims,claimRepayments)
    .filter(e=>e.date<=exportedOn).reduce((n,e)=>n+e.sen,0);
  const actualLedgerCents=initialCents+actualIncomeCents-actualExpenseCents+allClaimCashCents;
  const scopedActual=throughDate(validRecords);
  const scopedIncomeCents=scopedActual.filter(r=>r.type==="income").reduce((n,r)=>n+cents(r.amount),0);
  const scopedExpenseCents=scopedActual.filter(r=>r.type==="expense").reduce((n,r)=>n+cents(r.amount),0);
  const scopedNetCents=scopedIncomeCents-scopedExpenseCents+claimCashCents;
  const summaryRows=[
    ["Export date (MY)",exportedOn],
    ["Scope",scope==="all"?"All active records":"Selected month "+month],
    ["Active finance records",validRecords.length],
    ["Total income (RM)",rm(incomeCents)],
    ["Total expense (RM)",rm(expenseCents+selectedPersonal)],
    ["Opening balance total (RM)", rm(initialCents)],
    ["Actual ledger-estimated balance through export date (RM)",rm(actualLedgerCents+allSplit.cashDeltaMinor)],
    ["Selected-scope net cash movement through export date (RM)",rm(scopedNetCents+scopeSplit.cashDeltaMinor)],
    ["Future-dated finance records retained in export",validRecords.filter(r=>r.date>exportedOn).length],
    ["Balance calculation cutoff (Asia/Kuala_Lumpur)",exportedOn],
    ["Claim cash advanced in scope (RM)",rm(claimAdvancedCents)],
    ["Claim reimbursements received in scope (RM)",rm(claimReceivedCents)],
    ["Net claim cash movement in scope (RM)",rm(claimCashCents)],
    ["All-account outstanding claims through export date (RM; NOT month-scoped)",claimSummary(claims,claimRepayments,exportedOn).outstanding],
    ["Claim advance rows (incl cancelled)",visibleClaims.length],
    ["Claim repayment rows (incl voided)",visibleRepayments.length],
    ["Opening balances in selected-month subtotal","Excluded: opening amounts are not period income"],
    ["Active transfers",validTransfers.length],
    ["Saved monthly budget snapshots",validBudgets.length],
    ["Expected income plans",validPlans.length],
    ["Recycle Bin included",includeRecycleBin?"Yes":"No"],
    ["Currency","MYR"],
    ["Data protection","Read-only browser export; no database writes"],
    ["Not a full backup","This Excel file does not restore Supabase Auth, RLS or the full schema"],
  ];

  if(splitEntries.length)summaryRows.push(["Personal split expense in scope (RM)",rm(selectedPersonal)],["Split actual cash movement in scope (RM)",rm(scopeSplit.cashDeltaMinor)],["Ordinary expense rows only (RM)",rm(expenseCents)]);
  const wb=XLSX.utils.book_new();
  makeSheet(wb,"Finance Records",HEADERS.records,recordRows,[1],[5]);
  makeSheet(wb,"Transfers",HEADERS.transfers,transferRows,[1],[4]);
  makeSheet(wb,"Claim Advances",
    ["Claim ID","Paid Date","Description","Claim From","Paid Method","Advanced (RM)",
     "Received (RM)","Still Owed (RM)","Status","Submitted On","Note","Version","Cancelled At"],
    claimRows,[1],[5,6,7]);
  makeSheet(wb,"Claim Reimbursements",
    ["Repayment ID","Claim ID","Received Date","Received Method","Amount (RM)","Note","Version","Voided At"],
    claimRepaymentRows,[2],[4]);
  makeSheet(wb,"Opening Balances",HEADERS.opening,openingRows,[],[1]);
  makeSheet(wb,"Monthly Budgets",HEADERS.budgets,monthlyRows,[],[2]);
  makeSheet(wb,"Budget Template",HEADERS.template,templateRows,[],[1]);
  makeSheet(wb,"Expected Income",HEADERS.planned,plannedRows,[1],[3]);
  makeSheet(wb,"Export Summary",["Metric","Value"],summaryRows);
  if(splitEntries.length){
    makeSheet(wb,"Activity Split Bills",["Split ID","Activity ID","Date","Category","Note","Payer ID","Payer name","Actual my account","Currency","Original amount","Reference rate to RM","Rate date","Rate source","Bill RM","My share RM","My cash paid RM","Split mode","Reference cash RM","Bank debit confirmed"],
      splitBills.map(b=>[safeExcelText(b.id),safeExcelText(b.activityId),excelDateNumber(b.date),safeExcelText(b.category),safeExcelText(b.note),safeExcelText(b.payerId),safeExcelText(b.shares.find(p=>p.id===b.payerId)?.name),safeExcelText(b.method),b.currency,splitMinorText(b.foreignMinor,b.foreignDigits),safeExcelText(b.rate),safeExcelText(b.rateDate),safeExcelText(b.rateSource),rm(b.totalMinor),rm(b.personalMinor),rm(actualActivitySplitCashMinor(b)),b.mode,rm(b.cashMinor),b.currency==="MYR"||b.payerId!=="self"?"N/A":b.actualCashMinor===undefined?"No":"Yes"]),[2],[13,14,15,17]);
    makeSheet(wb,"Activity Split Shares",["Split ID","Activity ID","Participant ID","Name","Currency","Original share","Share RM"],
      splitBills.flatMap(b=>b.shares.map(p=>[safeExcelText(b.id),safeExcelText(b.activityId),safeExcelText(p.id),safeExcelText(p.name),b.currency,splitMinorText(p.foreignMinor,b.foreignDigits),rm(p.myrMinor)])),[],[6]);
    if(includeRecycleBin){makeSheet(wb,"Activity Split Trash",["Split ID","Activity ID","Date","Category","Note","Currency","Original amount","Bill RM","My share RM","Version"],effective.filter(r=>r.kind==="expense"&&r.voided&&inMonth(r,scope,month)).map(b=>[safeExcelText(b.id),safeExcelText(b.activityId),excelDateNumber(b.date),safeExcelText(b.category),safeExcelText(b.note),b.currency,splitMinorText(b.foreignMinor,b.foreignDigits),rm(b.totalMinor),rm(b.personalMinor),b.version]),[2],[7,8]);}
    if(includeRecycleBin)makeSheet(wb,"Activity Payment Trash",["Payment ID","Activity ID","Date","From","To","Account","Amount RM","Version"],effective.filter(r=>r.kind==="settlement"&&r.voided&&inMonth(r,scope,month)).map(p=>[safeExcelText(p.id),safeExcelText(p.activityId),excelDateNumber(p.date),safeExcelText(p.from),safeExcelText(p.to),safeExcelText(p.method),rm(p.minor),p.version]),[2],[6]);
    const auditRows=[];
    for(const event of splitEntries.filter(e=>inMonth(e,scope,month))){
      const json=JSON.stringify(event);
      for(let index=0,part=1;index<json.length;part++){
        let end=Math.min(json.length,index+25000);
        if(end<json.length&&json.charCodeAt(end-1)>=0xD800&&json.charCodeAt(end-1)<=0xDBFF)end--;
        auditRows.push([safeExcelText(event.id),safeExcelText(event.activityId),event.kind,excelDateNumber(event.date),safeExcelText(event.targetId),part,"json:"+json.slice(index,end)]);index=end;
      }
    }
    makeSheet(wb,"Activity Split Audit",["Event ID","Activity ID","Kind","Event date","Target ID","Part","JSON fragment (event-date scope)"],auditRows,[3]);
    makeSheet(wb,"Activity Split Payments",["Payment ID","Activity ID","Date","From participant","To participant","My payment account","Amount RM"],
      splitPayments.map(p=>[safeExcelText(p.id),safeExcelText(p.activityId),excelDateNumber(p.date),safeExcelText(p.from),safeExcelText(p.to),safeExcelText(p.method),rm(p.minor)]),[2],[6]);
  }
  // Additional cloud-owned finance metadata. These sheets are READ-ONLY snapshots;
  // never include Supabase Auth secrets, service keys, or local device credentials.
  // Store the complete JSON as split, prefix-marked strings, so even >32K Excel
  // cells and user-supplied leading '=' cannot truncate or execute content.
  const supplemental = [
    ["savings_goals",savingsGoals],["recurring_bills",recurringBills],
    ["review_state",reviewState],["account_checks",accountChecks],
    ["saved_filters",savedFilters],["custom_options",customOptions],
    ["activities",activities],["activity_links",activityLinks],
  ];
  const jsonRows=[];
  for (const [key,value] of supplemental) {
    const json=JSON.stringify(value);
    if (typeof json !== "string") throw new Error("Unable to export "+key);
    for(let index=0,part=1;index<json.length||part===1;part++) {
      let end=Math.min(json.length,index+25000);
      // Avoid splitting a Unicode surrogate pair in two XLSX cells.
      if(end<json.length && end>index) {
        const previous=json.charCodeAt(end-1);
        if(previous>=0xD800 && previous<=0xDBFF)end--;
      }
      jsonRows.push([key,part,"json:"+json.slice(index,end)]);
      index=end;
    }
  }
  makeSheet(wb,"Cloud Settings JSON",["Setting","Part","JSON fragment (remove json: prefix and concatenate)"],jsonRows);
  makeSheet(wb,"Savings Goals",
    ["Goal ID","Goal Name","Target (RM)","Saved (RM)","Target Date","Saved Mode","Budget Multiplier (X)"],
    savingsGoals.map(g=>[safeExcelText(g.id),safeExcelText(g.title),
      rm(cents(g.target)),rm(cents(g.saved)),safeExcelText(g.deadline||""),
      g.savedMode==="auto"?"Auto (live estimate)":"Manual",Number(g.budgetMultiplier??1)]),[],[2,3]);
  makeSheet(wb,"Recurring Bills",
    ["Bill ID","Title","Amount (RM)","Category","Method","Cycle","First Due","Lead Days","Active","Occurrences JSON"],
    recurringBills.map(b=>[safeExcelText(b.id),safeExcelText(b.title),rm(cents(b.amount)),
      safeExcelText(b.category),safeExcelText(b.method),safeExcelText(b.cycle),
      safeExcelText(b.anchorDate),Number(b.leadDays||0),b.active!==false?"Yes":"No",
      "json:"+JSON.stringify(b.occurrences||[])]),[],[2]);
  const hasActivityTrash=activities.some(a=>a.deletedAt);
  makeSheet(wb,"Activities",
    ["ID","Name","Budget (RM)","Status","Started On","Ended On","Version","User ID",...(hasActivityTrash?["Deleted At"]:[])],
    activities.map(a=>[safeExcelText(a.id),safeExcelText(a.title),
      a.budget==null?"":rm(cents(a.budget)),safeExcelText(a.status),
      safeExcelText(a.startedOn),safeExcelText(a.endedOn||""),Number(a.version),
      safeExcelText(a.userId),...(hasActivityTrash?[safeExcelText(a.deletedAt||"")]:[])]),[],[2]);
  makeSheet(wb,"Activity Links",
    ["ID","Activity ID","Record ID","Removed At","Version","User ID"],
    activityLinks.map(l=>[safeExcelText(l.id),safeExcelText(l.activityId),safeExcelText(l.recordId),
      safeExcelText(l.removedAt||""),Number(l.version),safeExcelText(l.userId)]));
  makeSheet(wb,"Review Decisions",
    ["Record ID","Fingerprint","Checked At"],
    (reviewState.decisions||[]).map(d=>[safeExcelText(d.recordId),safeExcelText(d.fingerprint),
      safeExcelText(d.checkedAt)]));
  makeSheet(wb,"Account Checks",
    ["ID","Method","Date","Actual (RM)","Ledger (RM)","Difference (RM)","Note"],
    accountChecks.map(c=>[safeExcelText(c.id),safeExcelText(c.method),safeExcelText(c.date),
      rm(cents(c.actual)),rm(cents(c.ledger)),rm(cents(c.difference)),
      safeExcelText(c.note)]),[],[3,4,5]);
  makeSheet(wb,"Saved Filters",
    ["Filter ID","Name","Criteria JSON"],
    savedFilters.map(f=>[safeExcelText(f.id),safeExcelText(f.name),"json:"+JSON.stringify(f.filters)]));
  makeSheet(wb,"Custom Options",
    ["Kind","JSON Values"],
    Object.entries(customOptions).map(([key,value])=>[safeExcelText(key),"json:"+JSON.stringify(value)]));
  if(includeRecycleBin) {
    const oldRecords=deletedRecords.filter(r=>inMonth(r,scope,month)).map(r=>[
      safeExcelText(r.id),excelDateNumber(r.date),safeExcelText(r.type),
      safeExcelText(r.category),safeExcelText(r.method),rm(cents(r.amount)),
      safeExcelText(r.note),safeExcelText(r.deleted_at),
      safeExcelText(r.fx_currency||""),r.fx_currency?safeExcelText(r.fx_amount):"",
      r.fx_currency?safeExcelText(r.fx_rate):"",safeExcelText(r.fx_rate_date||""),
      safeExcelText(r.fx_provider||""),
    ]);
    makeSheet(wb,"Recycle Bin",
      ["Record ID","Date","Type","Category","Method","Amount (RM)","Note","Deleted At","Original Currency","Original Amount","Reference Rate (to RM)","Rate Date","Rate Source"],
      oldRecords,[1],[5]);
    const oldTransfers=deletedTransfers.filter(r=>inMonth(r,scope,month)).map(r=>[
      safeExcelText(r.id),excelDateNumber(r.date),safeExcelText(r.fromMethod),
      safeExcelText(r.toMethod),rm(cents(r.amount)),safeExcelText(r.note),safeExcelText(r.deleted_at),
    ]);
    makeSheet(wb,"Transfer Trash",
      ["Transfer ID","Date","From Method","To Method","Amount (RM)","Note","Deleted At"],
      oldTransfers,[1],[4]);
  }
  // Capture every cell from every generated sheet as an independent
  // round-trip expectation, not just Income/Expense totals.
  const expectedSheets = Object.fromEntries(wb.SheetNames.map(name => [
    name, XLSX.utils.sheet_to_json(wb.Sheets[name], {header:1,defval:""})
      .map(row => row.map(value => value instanceof Date
        ? excelDateNumber(value.toISOString().slice(0,10)) : value)),
  ]));
  return {workbook:wb,stats:{
    records:validRecords.length,transfers:validTransfers.length,splitBills:splitBills.length,splitPayments:splitPayments.length,
    claims:visibleClaims.length,claimRepayments:visibleRepayments.length,
    claimAdvancedCents,claimReceivedCents,claimCashCents,
    monthlyBudgets:validBudgets.length,plans:validPlans.length,
    savingsGoals:savingsGoals.length,recurringBills:recurringBills.length,
    activities:activities.length,activityLinks:activityLinks.length,
    accountChecks:accountChecks.length,savedFilters:savedFilters.length,
    income:rm(incomeCents),expense:rm(expenseCents),openingTotalCents:initialCents,
    transferTotalCents:validTransfers.reduce((n,r)=>n+cents(r.amount),0),
    plannedTotalCents:validPlans.reduce((n,p)=>n+cents(p.amount),0),
    budgetTotalCents:validBudgets.reduce((n,r)=>n+Object.values(r.category_budgets||{})
      .reduce((s,value)=>s+(value===""?0:cents(value)),0),0),
    expectedSheets,
  }};
}

export function verifyFinanceWorkbook(workbook,stats) {
  // Verify serialization, row counts and cents before offering a download.
  const data=XLSX.write(workbook,{bookType:"xlsx",type:"array"});
  if(!data || data.byteLength<100)throw new Error("Excel generation failed");
  const roundtrip=XLSX.read(data,{type:"array",cellDates:false});
  for (const [name, expected] of Object.entries(stats.expectedSheets || {})) {
    if (!roundtrip.Sheets[name]) throw new Error("Excel verification failed: missing sheet " + name);
    const actual=XLSX.utils.sheet_to_json(roundtrip.Sheets[name],{header:1,defval:""});
    if (JSON.stringify(actual)!==JSON.stringify(expected)) {
      const index=expected.findIndex((row,i)=>JSON.stringify(row)!==JSON.stringify(actual[i]));
      const row=expected[index]||[], other=actual[index]||[];
      const col=row.findIndex((value,i)=>JSON.stringify(value)!==JSON.stringify(other[i]));
      throw new Error("Excel verification failed: cell data changed in " + name
        + " at row " + (index+1) + " column " + (col+1)
        + " (expected type " + typeof row[col] + ", actual type " + typeof other[col] + ")");
    }
  }
  const count=(sheet)=>XLSX.utils.sheet_to_json(roundtrip.Sheets[sheet],{defval:""}).length;
  if(count("Finance Records")!==stats.records || count("Transfers")!==stats.transfers)
    throw new Error("Excel verification failed: an entry was missing");
  if(!roundtrip.SheetNames.includes("Export Summary"))throw new Error("Export Summary missing");
  const moneyRows=XLSX.utils.sheet_to_json(roundtrip.Sheets["Finance Records"],{defval:""});
  const inc=moneyRows.filter(r=>r.Type==="income").reduce((n,r)=>n+cents(r["Amount (RM)"]),0);
  const exp=moneyRows.filter(r=>r.Type==="expense").reduce((n,r)=>n+cents(r["Amount (RM)"]),0);
  if(rm(inc)!==stats.income||rm(exp)!==stats.expense)throw new Error("Export amount total mismatch");
  const sumSheet=(name,field)=>XLSX.utils.sheet_to_json(roundtrip.Sheets[name],{defval:""})
    .reduce((sum,row)=>sum+cents(row[field]),0);
  if(sumSheet("Opening Balances","Opening Balance (RM)")!==stats.openingTotalCents ||
     sumSheet("Transfers","Amount (RM)")!==stats.transferTotalCents ||
     sumSheet("Monthly Budgets","Budget (RM)")!==stats.budgetTotalCents ||
     sumSheet("Expected Income","Expected Amount (RM)")!==stats.plannedTotalCents) {
    throw new Error("Excel verification failed: transfer, budget or expected income amounts differ");
  }
  return data;
}

// V3 Phase 0: frozen fictional pre-upgrade ledger. No DB, network or credentials.
import test from "node:test";
import assert from "node:assert/strict";
import {parseEditedAmount} from "../src/financeData.js";
import {openingTotal,calculateMethodBalances} from "../src/financeOpeningBalance.js";
import {claimCashMovements,claimSummary,withClaimMethodBalances,claimCashSenUntil} from "../src/financeClaims.js";
import {calculateCashForecast,summarizeMonthlyBudget} from "../src/financeInsights.js";
import {compareFinanceMonths,calculateSavingsAvailable} from "../src/financePlanning.js";
import {activitySummary} from "../src/financeActivity.js";
import {financeCalendarEventsForRange,financeCalendarDaySummary} from "../src/financeCalendarEvents.js";
import {convertForeignToMYR,makeFxSnapshot} from "../src/financeFx.js";
import {buildFinanceWorkbook,verifyFinanceWorkbook} from "../src/financeExcel.js";
import {methodBalancesFromSnapshot} from "../src/financeReconciliationTransfers.js";

const day="2026-11-25",methods=["BANK","CASH","TNG"];
const makeLedger=()=>{
 const records=[
  {id:1,type:"income",category:"Salary",method:"BANK",date:"2026-11-01",amount:1000,note:"Fictional salary",version:1},
  {id:2,type:"expense",category:"Food",method:"BANK",date:"2026-11-05",amount:60.25,note:"Fictional lunch",version:1},
  {id:3,type:"expense",category:"Transport",method:"CASH",date:"2026-11-06",amount:20,note:"Fictional taxi",version:1},
  {id:4,type:"expense",category:"Travel",method:"TNG",date:"2026-11-08",note:"Fictional FX",version:1,...makeFxSnapshot({currency:"CNY",foreignAmount:"100",quote:{currency:"CNY",requestedDate:"2026-11-08",date:"2026-11-06",source:"frankfurter-v2",rate:"0.6"},recordDate:"2026-11-08"})}
 ];
 return {records,transfers:[{id:11,fromMethod:"BANK",toMethod:"TNG",date:"2026-11-07",amount:100,version:1}],
  openings:{BANK:"1000.00",CASH:"50.00",TNG:"0.00"},
  claims:[{id:"11111111-1111-4111-8111-111111111111",user_id:"fictional-owner",title:"Fictional reimbursement",claimant:"Fictional company",amount:120,method:"BANK",paid_on:"2026-11-09",version:1}],
  repayments:[{id:"22222222-2222-4222-8222-222222222222",user_id:"fictional-owner",claim_id:"11111111-1111-4111-8111-111111111111",amount:30,method:"TNG",received_on:"2026-11-10",version:1}],
  budgets:{Food:"200",Transport:"100",Travel:"200"},
  plans:[{id:"p1",date:"2026-11-29",amount:500,note:"Fictional expected salary"}]};
};
const balanceTotal=rows=>rows.reduce((n,r)=>n+Math.round(r.balance*100),0)/100;
test("V3 baseline 01: RM parsing and historical FX remain exact",()=>{
 assert.equal(parseEditedAmount("100"),100);
 assert.equal(parseEditedAmount("24.55"),24.55);
 assert.throws(()=>parseEditedAmount("24.551"));
 assert.equal(convertForeignToMYR("100","0.6","CNY"),60);
 assert.equal(makeLedger().records[3].fx_amount,"100");
 assert.equal(makeLedger().records[3].amount,60);
});
test("V3 baseline 02: openings, personal expense and internal transfer preserve actual account balances",()=>{
 const f=makeLedger(),before=JSON.stringify(f);
 assert.equal(openingTotal(f.openings),1050);
 const base=calculateMethodBalances(f.records,f.transfers,methods,f.openings);
 assert.equal(balanceTotal(base),1909.75);
 const rows=withClaimMethodBalances(base,claimCashMovements(f.claims,f.repayments),day);
 assert.equal(balanceTotal(rows),1819.75);
 assert.deepEqual(Object.fromEntries(rows.map(r=>[r.method,r.balance])),{BANK:1719.75,CASH:30,TNG:70});
 assert.equal(JSON.stringify(f),before);
});
test("V3 baseline 03: claim cash is separate from normal income and spending",()=>{
 const f=makeLedger(),events=claimCashMovements(f.claims,f.repayments);
 assert.equal(claimCashSenUntil(events,day),-9000);
 assert.equal(claimSummary(f.claims,f.repayments,day).outstanding,90);
 assert.equal(claimSummary(f.claims,f.repayments,day).reimbursed,30);
 const b=summarizeMonthlyBudget(f.records,f.budgets,"2026-11");
 assert.equal(b.totalExpense,140.25);
 assert.equal(b.remaining,359.75);
 assert.equal(compareFinanceMonths(f.records,"2026-10","2026-11",day).second.income,1000);
});
test("V3 baseline 04: forecast uses actual claim-adjusted cash, not expected income as current cash",()=>{
 const f=makeLedger();
 const x=calculateCashForecast(f.records,{asOfDate:day,selectedMonth:"2026-11",horizon:"monthEnd",trailingDays:30,openingBalanceTotal:1050,claimMovements:claimCashMovements(f.claims,f.repayments),plannedIncomes:f.plans});
 assert.equal(x.currentBalance,1819.75);
 assert.equal(x.expectedIncome,500);
 assert.equal(x.expectedExpense,23.38);
 assert.equal(x.predictedBalance,2296.37);
 assert.equal(x.timeline.find(r=>r.date===day).actual,1819.75);
});
test("V3 baseline 05: activity counts only linked personal expenses; budget remains personal",()=>{
 const f=makeLedger();
 const activity={id:"activity-fictional",title:"Fictional trip",status:"active",budget:300,startedOn:"2026-11-01",endedOn:null};
 const links=[{activityId:activity.id,recordId:"2",removedAt:null},{activityId:activity.id,recordId:"4",removedAt:null}];
 const a=activitySummary(activity,f.records,links,day);
 assert.equal(a.total,120.25);
 assert.equal(a.budget.remaining,179.75);
 assert.equal(a.count,2);
});
test("V3 baseline 06: calendar conserves cash and personal expense; expected income is not actual",()=>{
 const f=makeLedger();
 const events=financeCalendarEventsForRange({records:f.records,transfers:f.transfers,claims:f.claims,repayments:f.repayments,plannedIncomes:f.plans,first:"2026-11-01",last:"2026-11-30",asOfDate:day});
 assert.equal(events.reduce((s,e)=>s+e.cashSen,0),76975);
 assert.equal(financeCalendarDaySummary(events,"2026-11-05").expenseSen,6025);
 assert.equal(financeCalendarDaySummary(events,"2026-11-07").cashSen,0);
 assert.equal(financeCalendarDaySummary(events,"2026-11-09").cashSen,-12000);
 assert.equal(financeCalendarDaySummary(events,"2026-11-10").cashSen,3000);
 assert.equal(financeCalendarDaySummary(events,"2026-11-29").cashSen,0);
});
test("V3 baseline 07: reconciliation and savings use actual balance and remaining budget",()=>{
 const f=makeLedger();
 const base=methodBalancesFromSnapshot({records:f.records,transfers:f.transfers,settingsRow:{opening_balances:f.openings}},methods);
 const verified=withClaimMethodBalances(base,claimCashMovements(f.claims,f.repayments),day);
 assert.equal(balanceTotal(verified),1819.75);
 const available=calculateSavingsAvailable(balanceTotal(verified),f.budgets,f.records.filter(r=>r.type==="expense"));
 assert.equal(available.monthlyBudget,359.75);
 assert.equal(available.available,1460);
});
test("V3 baseline 08: full workbook roundtrip retains personal totals, claim cash and FX",()=>{
 const f=makeLedger(),before=JSON.stringify(f);
 const {workbook,stats}=buildFinanceWorkbook({records:f.records,transfers:f.transfers,openingBalances:f.openings,claims:f.claims,claimRepayments:f.repayments,forecastPlans:f.plans,exportedOn:day});
 assert.equal(stats.records,4);
 assert.equal(stats.income,1000);
 assert.equal(stats.expense,140.25);
 assert.equal(stats.claimCashCents,-9000);
 assert.equal(stats.openingTotalCents,105000);
 assert.equal(stats.plannedTotalCents,50000);
 assert.ok(verifyFinanceWorkbook(workbook,stats).byteLength>100);
 assert.equal(JSON.stringify(f),before);
});
test("V3 baseline 09: deleted and future dated records do not change as-of calendar or comparison",()=>{
 const f=makeLedger();
 f.records.push({id:5,type:"expense",category:"Food",method:"BANK",date:"2026-11-26",amount:999});
 f.records.push({id:6,type:"expense",category:"Food",method:"BANK",date:"2026-11-05",amount:999,deleted_at:"2026-11-06T00:00:00Z"});
 const x=compareFinanceMonths(f.records,"2026-10","2026-11",day);
 assert.equal(x.second.expense,140.25);
 const e=financeCalendarEventsForRange({records:f.records,first:"2026-11-01",last:"2026-11-30",asOfDate:day});
 assert.equal(financeCalendarDaySummary(e,"2026-11-26").cashSen,0);
 assert.equal(financeCalendarDaySummary(e,"2026-11-05").expenseSen,6025);
});

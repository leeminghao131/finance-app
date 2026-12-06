import test from "node:test";
import assert from "node:assert/strict";
import {previewV3Split} from "../src/financeV3SplitCore.js";
import {deriveV3ReportContext,buildV3ActivityReport,buildV3PeriodReport,buildV3ContactSettlementReport,v3ContactReportTable,v3CsvText,hasV3FinancialAuthority} from "../src/financeV3Reports.js";
import {parseV3DraftMinor,suggestV3DraftFunding,buildV3DraftPreview} from "../src/financeV3SplitDraft.js";
import {downloadV3Csv,downloadV3Excel,downloadV3Images,downloadV3Pdf} from "../src/financeV3ReportExport.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),friend=uid(2),other=uid(3),activityId=uid(4),asOfDate="2026-12-06",date="2026-12-01",stamp="2026-12-01T00:00:00.000Z";
const contact=(id,name)=>({ownerId,id,name,version:1,createdAt:stamp,updatedAt:stamp,archivedAt:null});
const contacts=[contact(friend,"Alice"),contact(other,"OTHER PRIVATE FRIEND")];
const activity={id:activityId,userId:ownerId,title:"Trip",budget:300,status:"finished",startedOn:"2026-12-04",endedOn:asOfDate,version:3,plannedMonth:"2027-06",plannedOn:null,defaultCurrency:"CNY",contactIds:[friend,other]};
function split(n,person=friend,selfPays=true,selfShare=6000){
 const payload={schemaVersion:1,kind:"split.create",ownerId,splitId:uid(n*10+1),expectedVersion:0,selfId:"self",date,currency:"MYR",category:"饮食",note:"DO NOT SHARE PRIVATE NOTE",totalMinor:20000,participantIds:["self",person],rule:{mode:"custom",allocations:[{participantId:"self",minor:selfShare},{participantId:person,minor:20000-selfShare}]},payments:[{id:uid(n*10+3),payerId:selfPays?"self":person,minor:20000,methodId:selfPays?"BANK":null}],funding:[{paymentId:uid(n*10+3),participantId:"self",minor:selfShare},{paymentId:uid(n*10+3),participantId:person,minor:20000-selfShare}].filter(x=>x.minor),activityMode:"explicit",activityId,activityVersion:1};
 return {sourceType:"split",ownerId,id:payload.splitId,operationId:uid(n*10+2),version:1,date,payload,computed:previewV3Split(payload)};
}
function fixture(){
 const a=split(1),b=split(2,friend,false),c=split(3,other,true,0);
 const events=[{id:uid(100),operationId:uid(101),sequence:1,ownerId,contactId:friend,date:"2026-12-05",currency:"MYR",kind:"settlement",direction:"receivable",method:"BANK",cashMinor:5000,allocations:[{debtKey:"split:"+a.id+":debt:"+friend+":receivable",minor:5000,expectedVersion:1}],allowCrossActivity:false,reversesEventId:null}];
 return {authoritySchema:1,ownerId,asOfDate,contacts,activityOperations:[],splits:[a,b,c],debtEvents:events,legacy:{
  records:[{id:"1",type:"income",amount:500,method:"BANK",category:"PRIVATE SALARY",date,note:"private"},{id:"2",type:"expense",amount:50,method:"BANK",category:"饮食",date}],
  deletedRecords:[],transfers:[{id:uid(5),fromMethod:"BANK",toMethod:"TNG",amount:100,date}],deletedTransfers:[],
  activities:[activity],activityLinks:[{id:uid(6),userId:ownerId,activityId,recordId:"2",removedAt:null,version:1}],
  claims:[{id:uid(7),user_id:ownerId,amount:80,method:"BANK",paid_on:date}],repayments:[{id:uid(8),user_id:ownerId,claim_id:uid(7),amount:30,method:"TNG",received_on:"2026-12-03"}],
  monthRows:[],settingsRow:{opening_balances:{BANK:1000},custom_options:{expenseMethods:[],incomeMethods:[]}}
 }};
}
test("V3 reports reconcile exact actual cash timeline, transfers and personal expense",()=>{
 const snapshot=fixture(),before=JSON.stringify(snapshot),ctx=deriveV3ReportContext(snapshot);
 const period=buildV3PeriodReport(ctx,{first:date,last:asOfDate});
 assert.equal(period.personal.incomeMinor,50000);assert.equal(period.personal.expenseMinor,17000);
 assert.equal(period.closingMinor,105000);assert.equal(ctx.model.totalBalanceMinor,105000);
 assert.equal(period.cashDeltaMinor,5000);
 assert.equal(period.daily.at(-1).balanceMinor,105000);
 assert.equal(period.movements.filter(x=>x.sourceType==="transfer").reduce((s,x)=>s+x.minor,0),0);
 assert.equal(JSON.stringify(snapshot),before);
 const later=buildV3PeriodReport(ctx,{first:"2026-12-05",last:asOfDate});
 assert.equal(later.personal.expenseMinor,0);assert.equal(later.cashDeltaMinor,5000);
});
test("V3 Activity report counts prepayments and zero-share advances without double counting",()=>{
 const ctx=deriveV3ReportContext(fixture()),r=buildV3ActivityReport(ctx,activityId);
 assert.equal(r.personal.expenseMinor,17000);assert.equal(r.billMinor,65000);
 assert.equal(r.merchantPaidMinor,45000);assert.equal(r.otherShareMinor,48000);
 assert.equal(r.budgetMinor,30000);assert.equal(r.remainingMinor,13000);
 assert.equal(r.receivableMinor,29000);assert.equal(r.payableMinor,6000);
 assert.equal(r.personal.daily[0].date,date);
});
test("V3 contact settlement report excludes salary, other contacts, private notes and cash accounts",()=>{
 const ctx=deriveV3ReportContext(fixture()),r=buildV3ContactSettlementReport(ctx,{contactId:friend,first:date,last:date});
 assert.equal(r.receivableMinor,9000);assert.equal(r.payableMinor,6000);assert.equal(r.netMinor,3000);
 assert.equal(r.rows.length,2);assert.equal(r.settlements.length,1);assert.equal(r.settlements[0].date,"2026-12-05");
 const table=v3ContactReportTable(r),serialized=JSON.stringify(table);
 for(const text of ["OTHER PRIVATE FRIEND","PRIVATE SALARY","DO NOT SHARE PRIVATE NOTE","BANK","1000","TNG",other,ownerId])assert.ok(!serialized.includes(text),text);
 assert.throws(()=>buildV3ContactSettlementReport(ctx,{contactId:uid(99),first:date,last:date}),/Unknown/);
});
test("V3 CSV quotes fields, preserves Unicode and escapes spreadsheet formulas; all downloads require current account",async()=>{
 const csv=v3CsvText([["名称",'x"y',"=SUM(1,2)","  +cmd",-12]]);
 assert.equal(csv,'"名称","x""y","\'=SUM(1,2)","\'  +cmd","-12"');
 assert.throws(()=>downloadV3Csv([["test"]],"test",()=>false),/changed/);
 await assert.rejects(downloadV3Excel([["test"]],"test",()=>false),/changed/);
 await assert.rejects(downloadV3Images([["test"]],"test",()=>false),/changed/);
 assert.throws(()=>downloadV3Pdf([["test"]],"test",()=>false),/changed/);
});
test("V3 legacy guard detects authoritative split/debt or planned activity rather than ignoring it",()=>{
 const snapshot=fixture();
 assert.equal(hasV3FinancialAuthority(snapshot),true);
 const empty={...snapshot,splits:[],debtEvents:[],legacy:{...snapshot.legacy,activities:[]}};
 assert.equal(hasV3FinancialAuthority(empty),false);
 assert.equal(hasV3FinancialAuthority({...empty,legacy:{...empty.legacy,activities:[activity]}}),true);
 assert.throws(()=>hasV3FinancialAuthority({...empty,splits:undefined}),/Complete/);
});
const context={ownerId,contactRows:contacts,methodIds:["BANK","CASH"],categoryIds:["饮食"],asOfDate,activities:[activity]};
const base={ownerId,splitId:uid(71),operationId:uid(72),date,currency:"MYR",category:"饮食",note:"",amount:"200.00",participantIds:["self",friend],rule:{mode:"custom",values:{self:"60", [friend]:"140"}},payments:[{id:uid(73),payerId:"self",methodId:"BANK",amount:"100"},{id:uid(74),payerId:friend,methodId:"",amount:"100"}],funding:{},fundingReviewed:false,activitySelection:{mode:"explicit",activityId}};
test("V3 draft decimal parsing never silently truncates or converts RM100 to RM1",()=>{
 assert.equal(parseV3DraftMinor("100"),10000);assert.equal(parseV3DraftMinor("24.55"),2455);
 assert.equal(parseV3DraftMinor("0.01"),1);assert.equal(parseV3DraftMinor("5",{digits:0}),5);
 for(const x of ["", "1.001", "1e2","-1"," 10","01","1,000","NaN"])assert.throws(()=>parseV3DraftMinor(x));
});
test("V3 draft does not choose a mode or infer accepted funding; supports multiple payer confirmation",()=>{
 const suggestion=suggestV3DraftFunding(base);
 assert.throws(()=>buildV3DraftPreview({...base,funding:suggestion},context),/Review/);
 const result=buildV3DraftPreview({...base,funding:suggestion,fundingReviewed:true},context);
 assert.equal(result.computed.personalExpenseMinor,6000);assert.equal(result.computed.selfMerchantPaidMinor,10000);
 assert.equal(result.computed.receivableMinor,4000);assert.equal(result.computed.payableMinor,0);
 assert.equal(result.payload.activityId,activityId);assert.equal(result.payload.activityVersion,3);
 assert.throws(()=>suggestV3DraftFunding({...base,rule:{mode:""}}),/mode/);
 const altered=structuredClone(suggestion);altered[uid(73)].self="59.99";
 assert.throws(()=>buildV3DraftPreview({...base,funding:altered,fundingReviewed:true},context),/Funding/);
});
test("V3 draft can explicitly preview all six modes including itemized adjustments",()=>{
 const modes=[
  {mode:"equal"},
  {mode:"custom",values:{self:"60",[friend]:"140"}},
  {mode:"percentage",values:{self:"30",[friend]:"70"}},
  {mode:"weighted",values:{self:"3",[friend]:"7"}},
  {mode:"individual",participantId:friend},
  {mode:"itemized",lines:[{id:uid(81),kind:"item",description:"Meal",quantity:"2",amount:"105",rule:{mode:"equal"}},{id:uid(82),kind:"discount",description:"Discount",amount:"10",rule:{mode:"equal"}}]}
 ];
 for(const rule of modes){
  const draft={...base,rule,payments:[{id:uid(73),payerId:"self",methodId:"BANK",amount:"200"}]};
  const funding=suggestV3DraftFunding(draft),r=buildV3DraftPreview({...draft,funding,fundingReviewed:true},context);
  assert.equal(r.computed.personalExpenseMinor+r.computed.receivableMinor-r.computed.payableMinor,20000);
  assert.equal(r.payload.rule.mode,rule.mode);
 }
});

import {v3BudgetForMonth,v3MerchantMethodRatio,v3SearchTransactions,v3CalendarMonth,v3CashForecast,v3SavingsAndChecks} from "../src/financeV3Analytics.js";
test("V3 natural-month budgets count personal shares, exclude settlements, preserve saved historical snapshots and threshold warnings",()=>{
 const snapshot=fixture();
 snapshot.legacy.monthRows=[{month:"2026-12",category_budgets:{"饮食":"200","交通":"100"}},{month:"2026-10",category_budgets:{"饮食":"99"}}];
 const ctx=deriveV3ReportContext(snapshot),b=v3BudgetForMonth(ctx,"2026-12");
 assert.equal(b.source,"saved");assert.equal(b.expenseMinor,17000);assert.equal(b.budgetTotalMinor,30000);
 assert.equal(b.reserveMinor,13000);assert.equal(b.items.find(x=>x.category==="饮食").status,"near");
 assert.equal(v3BudgetForMonth(ctx,"2026-11").source,"missing");assert.equal(v3BudgetForMonth(ctx,"2026-11").budgetTotalMinor,0);
 assert.equal(v3BudgetForMonth(ctx,"2026-10").budgetTotalMinor,9900);
 assert.equal(v3BudgetForMonth(ctx,"2027-01").source,"template");
 const s=v3SavingsAndChecks(ctx);assert.equal(s.availableMinor,92000);
 const over=structuredClone(snapshot);over.legacy.monthRows[0].category_budgets["饮食"]="170";
 assert.equal(v3BudgetForMonth(deriveV3ReportContext(over),"2026-12").items.find(x=>x.category==="饮食").status,"exceeded");
});
test("V3 merchant ratio and search distinguish personal expense from owner-paid cash, including zero share",()=>{
 const ctx=deriveV3ReportContext(fixture()),r=v3MerchantMethodRatio(ctx,{first:date,last:asOfDate});
 assert.equal(r.totalMinor,45000);assert.deepEqual(r.rows,[{method:"BANK",minor:45000,percent:100}]);
 const all=v3SearchTransactions(ctx,{from:date,to:asOfDate});
 assert.equal(all.length,5);assert.equal(all.filter(x=>x.sourceType==="split").length,3);
 assert.equal(all.filter(x=>x.kind==="expense").reduce((n,x)=>n+x.personalMinor,0),17000);
 const zero=v3SearchTransactions(ctx,{sourceType:"split",max:"0"});
 assert.equal(zero.length,1);assert.equal(zero[0].merchantMinor,20000);
 const paid=v3SearchTransactions(ctx,{sourceType:"split",methods:["BANK"]});
 assert.equal(paid.length,2);assert.equal(paid.reduce((n,x)=>n+x.merchantMinor,0),40000);
 const friendPaid=v3SearchTransactions(ctx,{keyword:"Alice",sourceType:"split"});assert.equal(friendPaid.length,2);
 assert.ok(friendPaid.some(r=>r.methods.length===0&&r.personalMinor===6000));
 assert.equal(v3SearchTransactions(ctx,{activityId:null}).length,1);
 assert.throws(()=>v3SearchTransactions(ctx,{activityId:uid(999)}),/Unknown Activity/);
});
test("V3 calendar and heatmap reconcile personal amounts with separate actual cash and expected income",()=>{
 const snapshot=fixture();snapshot.legacy.settingsRow.forecast_plans=[{id:uid(501),date:"2026-12-10",amount:800,note:"future"}];
 const ctx=deriveV3ReportContext(snapshot),c=v3CalendarMonth(ctx,"2026-12");
 const sum=(key)=>c.daily.reduce((n,r)=>n+r[key],0);
 assert.equal(sum("incomeSen"),50000);assert.equal(sum("expenseSen"),17000);assert.equal(sum("cashSen"),5000);
 const settlement=c.daily.find(d=>d.date==="2026-12-05");
 assert.equal(settlement.cashSen,5000);assert.equal(settlement.incomeSen,0);assert.equal(settlement.expenseSen,0);
 const future=c.daily.find(d=>d.date==="2026-12-10");
 assert.equal(future.events.length,1);assert.equal(future.events[0].planned,true);assert.equal(future.cashSen,0);assert.equal(future.incomeSen,0);
 assert.ok(c.events.some(e=>e.sourceType==="split"&&e.amountSen===0&&e.cashSen===-20000));
});
test("V3 forecast starts at reconciled actual cash, uses personal expense rate and never books expected income",()=>{
 const snapshot=fixture();snapshot.legacy.settingsRow.forecast_plans=[{id:uid(501),date:"2026-12-10",amount:800,note:"future"}];
 const ctx=deriveV3ReportContext(snapshot),before=JSON.stringify(snapshot);
 const f=v3CashForecast(ctx,{month:"2026-12",trailingDays:30});
 assert.equal(f.currentMinor,105000);assert.equal(f.daysLeft,25);assert.equal(f.expectedIncomeMinor,80000);assert.equal(f.expectedExpenseMinor,14167);
 assert.equal(f.predictedMinor,170833);assert.equal(f.timeline.at(-1).forecast,1708.33);
 assert.equal(f.timeline.find(r=>r.date===asOfDate).actual,1050);
 const historic=v3CashForecast(ctx,{month:"2026-11",trailingDays:30});
 assert.equal(historic.historical,true);assert.equal(historic.predictedMinor,100000);assert.equal(historic.expectedIncomeMinor,0);
 assert.equal(JSON.stringify(snapshot),before);
});

import {buildV3RefundCommand,computeV3Refund,verifyV3RefundHistory} from "../src/financeV3Refund.js";
import {buildV3DebtEvent} from "../src/financeV3DebtService.js";
function refundAck(p){return {status:"committed",ownerId,operationId:p.operationId,refundId:p.refundId,version:p.expectedVersion+1,payload:p,computed:computeV3Refund(p)};}
test("MYR merchant refund after full repayment preserves original bill, settlement, and opposite debt",()=>{
 const s={...fixture(),refundAuthority:1,refunds:[]};
 const original=structuredClone(s.splits[0]),settlement=s.debtEvents[0];
 settlement.cashMinor=14000;settlement.allocations[0].minor=14000;
 const p=buildV3RefundCommand({snapshot:s,splitId:original.id,refundId:uid(701),operationId:uid(702),date:asOfDate,recipientId:"self",method:"BANK",shares:[{participantId:"self",amount:"30"},{participantId:friend,amount:"70"}]});
 const ack=refundAck(p);assert.deepEqual(ack.computed,{personalExpenseMinor:-3000,cashMinor:10000,receivableMinor:0,payableMinor:7000,obligations:[{contactId:friend,direction:"payable",minor:7000}]});
 const n={...s,refunds:[ack]},ctx=deriveV3ReportContext(n),m=ctx.model;
 assert.deepEqual(n.splits[0],original);assert.equal(m.personal.expenseMinor,14000);assert.equal(m.totalBalanceMinor,124000);
 assert.equal(m.debt.obligations.find(d=>d.key===settlement.allocations[0].debtKey).outstandingMinor,0);
 const refundDebt=m.debt.obligations.find(d=>d.sourceType==="refund");assert.equal(refundDebt.outstandingMinor,7000);
 const a=buildV3ActivityReport(ctx,activityId);assert.equal(a.billMinor,55000);assert.equal(a.personal.expenseMinor,14000);assert.equal(a.merchantPaidMinor,35000);
 const period=buildV3PeriodReport(ctx,{first:asOfDate,last:asOfDate});assert.equal(period.personal.expenseMinor,-3000);assert.equal(period.cashDeltaMinor,10000);
 const c=v3CalendarMonth(ctx,"2026-12");assert.equal(c.daily.find(r=>r.date===asOfDate).expenseSen,-3000);assert.equal(c.daily.find(r=>r.date===asOfDate).cashSen,10000);
 const report=buildV3ContactSettlementReport(ctx,{contactId:friend,first:date,last:asOfDate});assert.ok(report.rows.some(r=>r.sourceType==="refund"&&r.billMinor===-10000&&r.outstandingMinor===7000));
 const search=v3SearchTransactions(ctx,{sourceType:"refund"});assert.equal(search.length,1);assert.equal(search[0].personalMinor,-3000);
 assert.equal(v3BudgetForMonth(ctx,"2026-12").expenseMinor,14000);
 assert.equal(v3CashForecast(ctx).currentMinor,124000);
 const d=buildV3DebtEvent({id:uid(703),operationId:uid(704),ownerId,contactId:friend,date:asOfDate,currency:"MYR",kind:"settlement",direction:"payable",method:"BANK",cashMinor:-7000,allocations:[{debtKey:refundDebt.key,minor:7000,expectedVersion:1}],allowCrossActivity:false,reversesEventId:null},{snapshot:n,ownerId,asOfDate});
 const paid=deriveV3ReportContext({...n,debtEvents:[...n.debtEvents,d]});assert.equal(paid.model.totalBalanceMinor,117000);assert.equal(paid.model.personal.expenseMinor,14000);assert.equal(paid.model.debt.obligations.find(d=>d.key===refundDebt.key).outstandingMinor,0);
});
test("Cumulative full refund caps each person's share, friend recipient never credits owner cash",()=>{
 const s={...fixture(),refundAuthority:1,refunds:[]},origin=s.splits[0];
 const a=buildV3RefundCommand({snapshot:s,splitId:origin.id,refundId:uid(711),operationId:uid(712),date:asOfDate,recipientId:friend,method:null,shares:[{participantId:"self",amount:"60"},{participantId:friend,amount:"140"}]});
 const r=refundAck(a);assert.equal(r.computed.cashMinor,0);assert.equal(r.computed.personalExpenseMinor,-6000);assert.equal(r.computed.receivableMinor,6000);
 const next={...s,refunds:[r]};assert.throws(()=>buildV3RefundCommand({snapshot:next,splitId:origin.id,refundId:uid(713),operationId:uid(714),date:asOfDate,recipientId:"self",method:"BANK",shares:[{participantId:"self",amount:"0.01"}]}),/exceeds/);
 assert.throws(()=>verifyV3RefundHistory([{...r,version:2}],{ownerId,asOfDate,splits:s.splits}),/Unverified/);
 const ctx=deriveV3ReportContext(next);assert.equal(ctx.model.totalBalanceMinor,105000);assert.equal(ctx.model.personal.expenseMinor,11000);assert.equal(ctx.model.debt.obligations.find(d=>d.sourceType==="refund").direction,"receivable");
});

import {buildV3SettlementDraft} from "../src/financeV3SettlementDraft.js";
for(const disposition of ["refundable","credit","gift","rounding"]){
 test("Explicit MYR excess "+disposition+" preserves full cash and exact reversal",()=>{
  const s=fixture(),m=deriveV3ReportContext(s).model,key=s.debtEvents[0].allocations[0].debtKey;
  const d=buildV3SettlementDraft({id:uid(801),operationId:uid(802),ownerId,contactId:friend,date:asOfDate,kind:"settlement",direction:"receivable",method:"BANK",allocations:[{debtKey:key,amount:"90"}],actualAmount:"95",excessDisposition:disposition,excessActivityId:activityId},{snapshot:{...s,debt:m.debt},methods:["BANK"]});
  assert.equal(d.cashMinor,9500);assert.equal(d.excess.minor,500);
  const n={...s,debtEvents:[...s.debtEvents,d]},ctx=deriveV3ReportContext(n),debt=ctx.model.debt;
  const isDebt=["refundable","credit"].includes(disposition);
  assert.equal(ctx.model.totalBalanceMinor,114500);
  assert.equal(ctx.model.personal.incomeMinor,isDebt?50000:50500);
  assert.equal(ctx.model.personal.expenseMinor,17000);
  assert.equal(debt.obligations.find(x=>x.key===key).outstandingMinor,0);
  assert.equal(debt.obligations.filter(x=>x.sourceType==="overpayment").length,isDebt?1:0);
  if(isDebt)assert.equal(debt.obligations.find(x=>x.sourceType==="overpayment").outstandingMinor,500);
  const report=buildV3ContactSettlementReport(ctx,{contactId:friend,first:date,last:asOfDate});
  assert.equal(report.excesses[0].amountMinor,500);assert.equal(report.excesses[0].disposition,disposition);
  assert.ok(!JSON.stringify(v3ContactReportTable(report)).includes("BANK"));
  assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(x=>x.date===asOfDate).cashSen,9500);
  const reverse=buildV3SettlementDraft({id:uid(803),operationId:uid(804),ownerId,contactId:friend,date:asOfDate,kind:"reverse",reversesEventId:d.id},{snapshot:{...n,debt},methods:["BANK"]});
  const restored=deriveV3ReportContext({...n,debtEvents:[...n.debtEvents,reverse]});
  assert.equal(restored.model.totalBalanceMinor,105000);assert.equal(restored.model.personal.incomeMinor,50000);assert.equal(restored.model.personal.expenseMinor,17000);
  assert.equal(restored.model.debt.obligations.find(x=>x.key===key).outstandingMinor,9000);
  if(isDebt){const cancelled=restored.model.debt.obligations.find(x=>x.sourceType==="overpayment");assert.equal(cancelled.outstandingMinor,0);assert.equal(cancelled.cancelled,true);}
 });
 test("Paid MYR excess "+disposition+" does not misstate personal expense",()=>{
  const s=fixture(),m=deriveV3ReportContext(s).model,debt=m.debt.obligations.find(d=>d.contactId===friend&&d.direction==="payable");
  const d=buildV3SettlementDraft({id:uid(811),operationId:uid(812),ownerId,contactId:friend,date:asOfDate,kind:"settlement",direction:"payable",method:"BANK",allocations:[{debtKey:debt.key,amount:"60"}],actualAmount:"65",excessDisposition:disposition,excessActivityId:activityId},{snapshot:{...s,debt:m.debt},methods:["BANK"]});
  const ctx=deriveV3ReportContext({...s,debtEvents:[...s.debtEvents,d]}),isDebt=["refundable","credit"].includes(disposition);
  assert.equal(ctx.model.totalBalanceMinor,98500);assert.equal(ctx.model.personal.expenseMinor,isDebt?17000:17500);
  assert.equal(v3BudgetForMonth(ctx,"2026-12").expenseMinor,isDebt?17000:17500);
  if(isDebt)assert.equal(ctx.model.debt.obligations.find(x=>x.sourceType==="overpayment").direction,"receivable");
 });
}
test("Excess requires explicit valid disposition and full allocated debt; a used credit blocks parent reversal",()=>{
 const s=fixture(),m=deriveV3ReportContext(s).model,key=s.debtEvents[0].allocations[0].debtKey;
 const args={snapshot:{...s,debt:m.debt},methods:["BANK"]},draft={id:uid(821),operationId:uid(822),ownerId,contactId:friend,date:asOfDate,kind:"settlement",direction:"receivable",method:"BANK",allocations:[{debtKey:key,amount:"90"}],actualAmount:"95",excessActivityId:activityId};
 assert.throws(()=>buildV3SettlementDraft(draft,args),/disposition/);
 assert.throws(()=>buildV3SettlementDraft({...draft,excessDisposition:"credit",allocations:[{debtKey:key,amount:"80"}]},args),/settle selected/);
 const d=buildV3SettlementDraft({...draft,excessDisposition:"credit"},args);
 const n={...s,debtEvents:[...s.debtEvents,d]},ctx=deriveV3ReportContext(n),extra=ctx.model.debt.obligations.find(x=>x.sourceType==="overpayment");
 const use=buildV3SettlementDraft({id:uid(823),operationId:uid(824),ownerId,contactId:friend,date:asOfDate,kind:"settlement",direction:"payable",method:"BANK",allocations:[{debtKey:extra.key,amount:"5"}]},{snapshot:{...n,debt:ctx.model.debt},methods:["BANK"]});
 const used={...n,debtEvents:[...n.debtEvents,use]},usedCtx=deriveV3ReportContext(used);
 assert.throws(()=>buildV3SettlementDraft({id:uid(825),operationId:uid(826),ownerId,contactId:friend,date:asOfDate,kind:"reverse",reversesEventId:d.id},{snapshot:{...used,debt:usedCtx.model.debt},methods:["BANK"]}),/Reverse applications/);
});

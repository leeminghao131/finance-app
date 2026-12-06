import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {buildV3DraftPreview,suggestV3DraftFunding} from "../src/financeV3SplitDraft.js";
import {deriveV3FxBill,verifyV3FxSplitPayload,v3ReferencePaymentMinor} from "../src/financeV3FxSplit.js";
import {buildV3FxConfirmation,verifyV3FxConfirmationReceipt} from "../src/financeV3FxConfirmation.js";
import {deriveV3ReportContext,buildV3PeriodReport,buildV3ContactSettlementReport,buildV3ActivityReport,v3ActivityReportTable} from "../src/financeV3Reports.js";
import {v3BudgetForMonth,v3CalendarMonth,v3CashForecast,v3MerchantMethodRatio,v3SearchTransactions} from "../src/financeV3Analytics.js";
import {fingerprintV3Command} from "../src/financeV3SplitCommand.js";
import {validateV3SavedSplit} from "../src/financeV3SplitService.js";
import {buildV3SettlementDraft} from "../src/financeV3SettlementDraft.js";
import {createV3OfflineJournal,enqueueV3OfflineOperation,claimV3OfflineOperation,confirmV3OfflineOperation,reconcileV3OfflineSnapshot,inspectV3OfflineQueue} from "../src/financeV3OfflineJournal.js";
import {hydrateV3WorkspaceSnapshot} from "../src/financeV3Workspace.js";
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0"),ownerId=id(1),friend=id(2),other=id(3),activityId=id(4),date="2026-11-30",asOfDate="2026-12-06",stamp="2026-11-30T00:00:00.000Z";
const contacts=[{id:friend,ownerId,name:"Friend",version:1,createdAt:stamp,updatedAt:stamp,archivedAt:null},{id:other,ownerId,name:"Other",version:1,createdAt:stamp,updatedAt:stamp,archivedAt:null}];
const activity={id:activityId,userId:ownerId,title:"Trip",budget:1000,status:"finished",startedOn:date,endedOn:asOfDate,version:3,plannedMonth:null,plannedOn:null,defaultCurrency:"CNY",contactIds:[friend,other]};
const context={ownerId,contactRows:contacts,methodIds:["BANK","CASH"],categoryIds:["饮食"],activities:[activity],asOfDate};
const base={ownerId,splitId:id(5),operationId:id(6),date,currency:"CNY",category:"饮食",note:"",amount:"100",participantIds:["self",friend],rule:{mode:"equal"},payments:[{id:id(7),payerId:"self",methodId:"BANK",amount:"60"},{id:id(8),payerId:friend,methodId:"",amount:"40"}],funding:{[id(7)]:{self:"30",[friend]:"30"},[id(8)]:{self:"20",[friend]:"20"}},fundingReviewed:true,activitySelection:{mode:"explicit",activityId},fx:{rate:"0.6",rateDate:date,source:"manual",costs:{[id(7)]:{status:"estimated"},[id(8)]:{status:"estimated"}}}};
const build=d=>buildV3DraftPreview(d,context);
function snapshot(d=base){
 const c=build(d);return {authoritySchema:1,fxConfirmationAuthority:1,fxConfirmations:[],ownerId,asOfDate,contacts,activityOperations:[],splits:[{sourceType:"split",id:c.payload.splitId,operationId:c.operationId,ownerId,version:1,date:c.payload.date,payload:c.payload,computed:c.computed}],debtEvents:[],legacy:{records:[],deletedRecords:[],transfers:[],deletedTransfers:[],activities:[activity],activityLinks:[],claims:[],repayments:[],monthRows:[{month:"2026-11",category_budgets:{"饮食":"1000"}}],settingsRow:{opening_balances:{BANK:1000},custom_options:{expenseMethods:[],incomeMethods:[]}}}};
}
function confirmation(s,{paymentId=id(7),actualDebitMinor=3500,feeMinor=100,feeIncluded=true,rule={mode:"equal"},confirmationId=id(20),operationId=id(21)}={}){
 const p=buildV3FxConfirmation({ownerId,operationId,confirmationId,splitId:s.splits[0].id,paymentId,date:"2026-12-03",actualDebitMinor,feeMinor,feeIncluded,rule},s);
 return {...p,receipt:{status:"committed",ownerId,operationId,confirmationId,version:1,payload:p.payload,computed:p.computed}};
}
test("FX original bill and per-payment reference/actual MYR matrix are independently verified",async()=>{
 const d=structuredClone(base);d.fx.costs[id(7)]={status:"actual",actualDebit:"37",fee:"1",feeIncluded:false,rule:{mode:"equal"}};
 const c=build(d),fx=c.fxPreview;
 assert.equal(c.payload.fx.totalMinor,10000);assert.equal(c.payload.totalMinor,6200);
 assert.equal(c.computed.personalExpenseMinor,3100);assert.equal(c.computed.selfMerchantPaidMinor,3800);assert.equal(c.computed.receivableMinor,1900);assert.equal(c.computed.payableMinor,1200);
 assert.equal(fx.estimatedOwnerMinor,0);assert.equal(fx.details[0].feeMinor,100);
 const hash=await fingerprintV3Command(c,webcrypto);
 const row={id:c.payload.splitId,user_id:ownerId,operation_id:c.operationId,version:1,expense_date:date,payload:c.payload,computed:c.computed,fingerprint:hash,created_at:stamp};
 assert.equal((await validateV3SavedSplit(row,ownerId,webcrypto)).payload.fx.currency,"CNY");
 const forged=structuredClone(c.payload);forged.fx.rate="0.7";assert.throws(()=>verifyV3FxSplitPayload(forged),/disagrees/);
 assert.throws(()=>build({...d,fx:{...d.fx,rateDate:"2026-12-01"}}),/date mismatch/);
});
test("JPY zero-decimal bill and CNY three-way rounding conserve original and MYR minor units",()=>{
 const d={...base,currency:"JPY",amount:"100",participantIds:["self",friend,other],payments:[{id:id(7),payerId:"self",methodId:"BANK",amount:"100"}],fx:{rate:"0.03",rateDate:date,source:"manual",costs:{[id(7)]:{status:"estimated"}}}};
 d.funding=suggestV3DraftFunding(d);const c=build(d);
 assert.equal(c.payload.fx.totalMinor,100);assert.equal(c.payload.totalMinor,300);
 assert.equal(c.fxPreview.original.allocations.reduce((n,a)=>n+a.minor,0),100);
 assert.equal(c.computed.allocations.reduce((n,a)=>n+a.minor,0),300);
 assert.throws(()=>build({...d,amount:"100.1"}),/decimal places/);
 const cn={...d,currency:"CNY",fx:{...d.fx,rate:"0.6"}};cn.funding=suggestV3DraftFunding(cn);
 const q=build(cn);assert.deepEqual(q.fxPreview.original.allocations.map(a=>a.minor),[3334,3333,3333]);assert.equal(q.payload.totalMinor,6000);assert.equal(q.computed.allocations.reduce((n,a)=>n+a.minor,0),6000);
 assert.equal(v3ReferencePaymentMinor(101,"JPY","0.035"),354);
});
for(const [mode,rule,expected] of [["proportional",{mode:"proportional"},1850],["self",{mode:"self"},1900],["contact",{mode:"contact",contactId:friend},1800],["equal",{mode:"equal"},1850],["manual",{mode:"manual",allocations:[{participantId:friend,minor:1700},{participantId:"self",minor:2000}]},2000]]){
 test("FX difference rule "+mode+" applies fee exactly once",()=>{
  const s=snapshot(),q=confirmation(s,{actualDebitMinor:3700,feeMinor:100,feeIncluded:true,rule});
  assert.equal(q.computed.actualMinor,3700);assert.equal(q.computed.merchantCostMinor,100);
  assert.equal(q.computed.personalExpenseMinor,expected-1800);assert.equal(q.computed.cashMinor,-100);
 });
}
test("Actual debit correction after prior settlement preserves historical repayment and original month budget",()=>{
 const s=snapshot(),initial=hydrateV3WorkspaceSnapshot(s),old=deriveV3ReportContext(initial);
 assert.equal(old.model.totalBalanceMinor,96400);assert.equal(old.model.personal.expenseMinor,3000);assert.equal(old.model.estimatedOwnerMinor,3600);
 const original=structuredClone(s.splits[0]);
 const originalPay=initial.debt.obligations.find(d=>d.direction==="payable");
 const settled=buildV3SettlementDraft({id:id(30),operationId:id(31),ownerId,contactId:friend,date:"2026-12-02",kind:"settlement",direction:"payable",method:"BANK",allocations:[{debtKey:originalPay.key,amount:"12"}]},{snapshot:initial,methods:["BANK"]});
 const prior={...s,debtEvents:[settled]};
 const a=confirmation(prior),b=confirmation(prior,{paymentId:id(8),actualDebitMinor:2100,feeMinor:0,confirmationId:id(22),operationId:id(23)});
 assert.deepEqual(a.computed.obligations,[{contactId:friend,direction:"payable",minor:50}]);assert.equal(a.computed.cashMinor,100);assert.equal(a.computed.personalExpenseMinor,-50);
 assert.deepEqual(b.computed.obligations,[{contactId:friend,direction:"receivable",minor:150}]);assert.equal(b.computed.cashMinor,0);
 const next={...prior,fxConfirmations:[a.receipt,b.receipt]},ctx=deriveV3ReportContext(next),m=ctx.model;
 assert.deepEqual(next.splits[0],original);assert.deepEqual(next.debtEvents[0],settled);
 assert.equal(m.totalBalanceMinor,95300);assert.equal(m.personal.expenseMinor,2800);assert.equal(m.estimatedOwnerMinor,0);assert.equal(m.hasEstimatedFx,false);
 assert.equal(m.debt.obligations.find(d=>d.key===originalPay.key).outstandingMinor,0);
 assert.equal(v3BudgetForMonth(ctx,"2026-11").expenseMinor,2800);assert.equal(v3BudgetForMonth(ctx,"2026-12").expenseMinor,0);
 assert.equal(v3CalendarMonth(ctx,"2026-11").daily.at(-1).expenseSen,2800);
 assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(d=>d.date==="2026-12-03").cashSen,100);
 assert.equal(v3CashForecast(ctx).currentMinor,95300);
 assert.equal(v3MerchantMethodRatio(ctx,{first:date,last:date}).totalMinor,3500);
 assert.equal(buildV3ActivityReport(ctx,activityId).personal.expenseMinor,2800);
 assert.ok(JSON.stringify(v3ActivityReportTable(ctx,{activityId,first:date,last:date})).includes("CNY"));
 assert.equal(v3SearchTransactions(ctx,{from:date,to:date}).reduce((n,r)=>n+r.personalMinor,0),2800);
 const report=buildV3ContactSettlementReport(ctx,{contactId:friend,first:date,last:asOfDate});assert.ok(report.rows.some(r=>r.sourceType==="fx-confirmation"));assert.ok(report.rows.some(r=>r.fxOriginalBill===100));
 assert.throws(()=>confirmation(next),/already confirmed/);
 assert.throws(()=>deriveV3ReportContext({...next,fxConfirmations:[a.receipt,{...a.receipt}]}),/Duplicate/);
 assert.throws(()=>verifyV3FxConfirmationReceipt(a.payload,{...a.receipt,computed:{...a.computed,cashMinor:101}},{ownerId,splits:s.splits,asOfDate}),/Unverified/);
});
test("FX confirmation journal persists exact command and rejects history regression",async()=>{
 const s=snapshot(),a=confirmation(s);let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
 j=await enqueueV3OfflineOperation(j,{kind:"fx.confirm",id:a.payload.operationId,intent:a.payload,cryptoProvider:webcrypto});
 assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,true);
 const claim=claimV3OfflineOperation(j,{leaseId:id(50),now:Date.parse(stamp)});assert.deepEqual(claim.operation.intent,a.payload);
 j=await confirmV3OfflineOperation(claim.journal,{id:a.payload.operationId,leaseId:id(50),receipt:a.receipt,cryptoProvider:webcrypto});
 const next={...s,fxConfirmations:[a.receipt]};
 j=reconcileV3OfflineSnapshot(j,next);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
 assert.throws(()=>reconcileV3OfflineSnapshot(j,s),/regressed/);
});

import {validateV3SettlementFx} from "../src/financeV3SettlementFx.js";
test("Converted foreign repayment records locked MYR principal, real bank cash and separate realized FX loss",()=>{
 const s=snapshot(),initial=hydrateV3WorkspaceSnapshot(s),debt=initial.debt.obligations.find(d=>d.direction==="receivable");
 const draft={ownerId,id:id(100),operationId:id(101),contactId:friend,date:"2026-12-02",kind:"settlement",direction:"receivable",method:"BANK",allocations:[{debtKey:debt.key,amount:"12"}],fx:{currency:"CNY",foreignAmount:"20",rate:"0.6",actualMyrAmount:"11.8",confirmDifference:true}};
 const event=buildV3SettlementDraft(draft,{snapshot:initial,methods:["BANK"]}),fx=validateV3SettlementFx(event);
 assert.equal(fx.principalMinor,1200);assert.equal(fx.gainMinor,-20);assert.equal(event.cashMinor,1180);
 const n={...s,debtEvents:[event]},ctx=deriveV3ReportContext(n);
 assert.equal(ctx.model.totalBalanceMinor,97580);assert.equal(ctx.model.personal.expenseMinor,3000);assert.equal(ctx.model.personal.incomeMinor,0);
 assert.equal(ctx.model.debt.obligations.find(d=>d.key===debt.key).outstandingMinor,600);
 assert.equal(ctx.model.settlementFxGainMinor,-20);
 assert.equal(buildV3PeriodReport(ctx,{first:"2026-12-01",last:asOfDate}).settlementFxGainMinor,-20);
 assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(d=>d.date==="2026-12-02").cashSen,1180);
 const report=buildV3ContactSettlementReport(ctx,{contactId:friend,first:date,last:asOfDate});
 assert.equal(report.fxSettlements.length,1);assert.equal(report.fxSettlements[0].foreignMinor,2000);assert.ok(!Object.hasOwn(report.fxSettlements[0],"method"));
 const reverse=buildV3SettlementDraft({ownerId,id:id(102),operationId:id(103),contactId:friend,date:asOfDate,kind:"reverse",reversesEventId:event.id},{snapshot:hydrateV3WorkspaceSnapshot(n),methods:["BANK"]});
 const restored=deriveV3ReportContext({...n,debtEvents:[event,reverse]});
 assert.equal(restored.model.totalBalanceMinor,96400);assert.equal(restored.model.settlementFxGainMinor,0);assert.equal(restored.model.debt.obligations.find(d=>d.key===debt.key).outstandingMinor,1800);
 assert.deepEqual(restored.model.debt.fxAdjustments.map(x=>x.foreignMinor),[2000,-2000]);
 assert.throws(()=>buildV3SettlementDraft({...draft,fx:{...draft.fx,confirmDifference:false}},{snapshot:initial,methods:["BANK"]}),/confirmation required/);
 assert.throws(()=>buildV3SettlementDraft({...draft,fx:{...draft.fx,rate:"0.61"}},{snapshot:initial,methods:["BANK"]}),/principal does not match/);
 assert.throws(()=>buildV3SettlementDraft({...draft,actualAmount:"12"},{snapshot:initial,methods:["BANK"]}),/not excess/);
});
test("Cross-currency payable uses actual MYR debit and zero personal expense; exact encrypted receipt replay",async()=>{
 const s=snapshot(),initial=hydrateV3WorkspaceSnapshot(s),d=initial.debt.obligations.find(x=>x.direction==="payable");
 const event=buildV3SettlementDraft({ownerId,id:id(110),operationId:id(111),contactId:friend,date:asOfDate,kind:"settlement",direction:"payable",method:"BANK",allocations:[{debtKey:d.key,amount:"12"}],fx:{currency:"JPY",foreignAmount:"400",rate:"0.03",actualMyrAmount:"12.50",confirmDifference:true}},{snapshot:initial,methods:["BANK"]});
 const next={...s,debtEvents:[event]},ctx=deriveV3ReportContext(next);
 assert.equal(ctx.model.totalBalanceMinor,95150);assert.equal(ctx.model.personal.expenseMinor,3000);
 assert.equal(ctx.model.settlementFxGainMinor,-50);assert.equal(ctx.model.debt.obligations.find(x=>x.key===d.key).outstandingMinor,0);
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});j=await enqueueV3OfflineOperation(j,{kind:"debt.append",id:event.operationId,intent:event,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(112),now:Date.parse(stamp)});assert.deepEqual(claim.operation.intent,event);
 const receipt={status:"committed",ownerId,operationId:event.operationId,id:event.id,sequence:event.sequence,payload:event};
 j=await confirmV3OfflineOperation(claim.journal,{id:event.operationId,leaseId:id(112),receipt,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,next);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
});

import {submitV3FxConfirmationTest} from "../src/financeV3FxConfirmation.js";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";
test("FX confirmation on next Malaysian day can persist and verify exact receipt without advancing cached snapshot",async()=>{
 const s=snapshot(),nextDate="2026-12-07";
 const draft={ownerId,operationId:id(130),confirmationId:id(131),splitId:s.splits[0].id,paymentId:id(7),date:nextDate,actualDebitMinor:3500,feeMinor:0,feeIncluded:true,rule:{mode:"equal"}};
 assert.throws(()=>buildV3FxConfirmation(draft,s),/date scope/);
 const cmd=buildV3FxConfirmation(draft,{...s,asOfDate:nextDate});
 const ack={status:"committed",ownerId,operationId:draft.operationId,confirmationId:draft.confirmationId,version:1,payload:cmd.payload,computed:cmd.computed};
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});j=await enqueueV3OfflineOperation(j,{kind:"fx.confirm",id:draft.operationId,intent:cmd.payload,cryptoProvider:webcrypto});
 assert.equal(j.confirmedSnapshot.asOfDate,asOfDate);assert.equal(j.confirmedSnapshot.fxConfirmations.length,0);
 const lease=claimV3OfflineOperation(j,{leaseId:id(132),now:Date.parse("2026-12-06T16:01:00Z")});
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc:async(name,{p_payload})=>{assert.equal(name,"finance_v3_confirm_fx");assert.deepEqual(p_payload,cmd.payload);return {data:ack};}};
 const receipt=await submitV3FxConfirmationTest(client,{target:"test",ownerId,command:lease.operation.intent,snapshot:s});
 j=await confirmV3OfflineOperation(lease.journal,{id:draft.operationId,leaseId:id(132),receipt,cryptoProvider:webcrypto});
 assert.equal(j.confirmedSnapshot.asOfDate,asOfDate);assert.equal(inspectV3OfflineQueue(j).awaitingSnapshotCount,1);
 j=reconcileV3OfflineSnapshot(j,{...s,asOfDate:nextDate,fxConfirmations:[ack]});assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
});

import {buildV3SplitMove,verifyV3SplitMoveReceipt,canV3MoveSplit} from "../src/financeV3SplitMove.js";
test("Split Activity move, unlink and relink preserve original FX bill, adjustments, cash and principal",async()=>{
 const initial=snapshot(),b={...activity,id:id(150),title:"Other trip",status:"planned",startedOn:null,endedOn:null,version:1,plannedMonth:"2027-06"};
 const a=confirmation(initial);
 const s={...initial,fxConfirmations:[a.receipt],splitMoveAuthority:1,splitMoves:[],legacy:{...initial.legacy,activities:[activity,b]}};
 let current=s;const original=structuredClone(s.splits[0]),before=deriveV3ReportContext(s),beforeDebt=before.model.debt.obligations.map(d=>({key:d.key,minor:d.outstandingMinor})),acks=[];
 for(const [i,destination] of [b.id,null,activityId].entries()){
  const p=buildV3SplitMove({snapshot:current,operationId:id(151+i),splitId:original.id,activityId:destination});
  const ack=verifyV3SplitMoveReceipt(p,{status:"committed",ownerId,operationId:p.operationId,splitId:p.splitId,version:p.expectedVersion+1,debtSequence:0,payload:p},ownerId);
  acks.push(ack);current={...current,splitMoves:[...current.splitMoves,ack]};
  const ctx=deriveV3ReportContext(current),m=ctx.model;
  assert.deepEqual(current.splits[0],original);
  assert.deepEqual(current.fxConfirmations[0],a.receipt);
  assert.equal(m.totalBalanceMinor,before.model.totalBalanceMinor);
  assert.equal(m.personal.expenseMinor,before.model.personal.expenseMinor);
  assert.deepEqual(m.debt.obligations.map(d=>({key:d.key,minor:d.outstandingMinor})),beforeDebt);
  assert.ok(m.debt.obligations.every(d=>d.activityId===destination&&d.version===i+2));
  assert.ok(m.personalEntries.every(e=>e.activityId===destination));
  assert.equal(m.splitTransactions[0].associationVersion,i+2);
  assert.equal(buildV3ActivityReport(ctx,b.id).personal.expenseMinor,destination===b.id?m.personal.expenseMinor:0);
 }
 const old=hydrateV3WorkspaceSnapshot(s),debt=old.debt.obligations.find(d=>d.direction==="receivable"),draft={ownerId,id:id(155),operationId:id(156),contactId:friend,date:asOfDate,kind:"settlement",direction:"receivable",method:"BANK",allocations:[{debtKey:debt.key,amount:"1"}]};
 const oldEvent=buildV3SettlementDraft(draft,{snapshot:old,methods:["BANK"]});
 assert.throws(()=>deriveV3ReportContext({...current,debtEvents:[oldEvent]}),/version conflict/);
 const freshEvent=buildV3SettlementDraft(draft,{snapshot:hydrateV3WorkspaceSnapshot(current),methods:["BANK"]});
 assert.equal(freshEvent.allocations[0].expectedVersion,4);
 const settled={...current,debtEvents:[freshEvent]};
 assert.equal(canV3MoveSplit(settled,original.id),false);
 assert.throws(()=>buildV3SplitMove({snapshot:settled,operationId:id(159),splitId:original.id,activityId:b.id}),/settlement history/);
 assert.throws(()=>deriveV3ReportContext({...settled,splitMoves:[...settled.splitMoves,{...acks[0],version:5,operationId:id(160),debtSequence:1,payload:{...acks[0].payload,operationId:id(160),expectedVersion:4}}]}),/settled debt/);
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
 const ack=acks[0];j=await enqueueV3OfflineOperation(j,{kind:"split.relink",id:ack.operationId,intent:ack.payload,cryptoProvider:webcrypto});
 const lease=claimV3OfflineOperation(j,{leaseId:id(161),now:Date.parse(stamp)});
 j=await confirmV3OfflineOperation(lease.journal,{id:ack.operationId,leaseId:id(161),receipt:ack,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,{...s,splitMoves:[ack]});
 assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);assert.throws(()=>reconcileV3OfflineSnapshot(j,s),/regressed/);
});

import {buildV3WalletCommand,verifyV3WalletReceipt,projectV3Wallet} from "../src/financeV3Wallet.js";
import {v3PersonalReportTable} from "../src/financeV3Reports.js";
function walletStart(){const s=snapshot();return {...s,splits:[],walletAuthority:1,walletEvents:[],legacy:{...s.legacy,settingsRow:{...s.legacy.settingsRow,opening_balances:{BANK:2000}}}};}
function walletEvent(s,fields){const draft={ownerId,operationId:id(200+s.walletEvents.length),kind:"wallet.acquire",currency:"CNY",date:"2026-12-01",foreignMinor:100000,myrMinor:60000,method:"BANK",category:null,note:"",...fields};const p=buildV3WalletCommand(draft,s),r=verifyV3WalletReceipt(p.payload,{status:"committed",ownerId,operationId:p.payload.operationId,version:p.payload.expectedVersion+1,payload:p.payload,computed:p.computed},ownerId);return {event:r,snapshot:{...s,walletEvents:[...s.walletEvents,r]}};}
test("Foreign cash acquisition, weighted consumption, Activity budget and exchange-back conserve total assets",()=>{
 const start=walletStart(),a=walletEvent(start,{}),b=walletEvent(a.snapshot,{date:"2026-12-02",myrMinor:64000});
 const m=deriveV3ReportContext(b.snapshot).model;
 assert.equal(m.totalBalanceMinor,76000);assert.equal(m.wallet.bookCostMinor,124000);assert.equal(m.totalAssetBookMinor,200000);assert.equal(m.personal.expenseMinor,0);
 const c=walletEvent(b.snapshot,{kind:"wallet.spend",date:"2026-12-03",foreignMinor:50000,myrMinor:null,method:null,category:"饮食",activitySelection:{mode:"explicit",activityId}}),ctx=deriveV3ReportContext(c.snapshot);
 assert.equal(ctx.model.totalBalanceMinor,76000);assert.equal(ctx.model.wallet.bookCostMinor,93000);assert.equal(ctx.model.totalAssetBookMinor,169000);assert.equal(ctx.model.personal.expenseMinor,31000);
 assert.equal(v3BudgetForMonth(ctx,"2026-12").expenseMinor,31000);
 assert.equal(buildV3ActivityReport(ctx,activityId).personal.expenseMinor,31000);
 assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(d=>d.date==="2026-12-03").expenseSen,31000);
 assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(d=>d.date==="2026-12-03").cashSen,0);
 assert.equal(v3SearchTransactions(ctx,{sourceType:"wallet"})[0].personalMinor,31000);
 assert.equal(v3MerchantMethodRatio(ctx,{first:"2026-12-01",last:asOfDate}).totalMinor,31000);
 assert.equal(v3MerchantMethodRatio(ctx,{first:"2026-12-01",last:asOfDate}).rows[0].method,"CNY CASH");
 assert.ok(v3ActivityReportTable(ctx,{activityId,first:"2026-12-01",last:asOfDate}).some(r=>r[2]==="wallet"&&r[3]===310&&r[7]===500));
 const d=walletEvent(c.snapshot,{kind:"wallet.exchange-back",date:"2026-12-04",foreignMinor:150000,myrMinor:95000}),end=deriveV3ReportContext(d.snapshot);
 assert.equal(end.model.totalBalanceMinor,171000);assert.equal(end.model.totalAssetBookMinor,171000);assert.equal(end.model.wallet.bookCostMinor,0);assert.equal(end.model.wallet.realizedFxMinor,2000);assert.equal(end.model.personal.expenseMinor,31000);assert.equal(end.model.personal.incomeMinor,0);
 assert.equal(buildV3PeriodReport(end,{first:"2026-12-01",last:asOfDate}).cashDeltaMinor,-29000);
 assert.equal(buildV3PeriodReport(end,{first:"2026-12-01",last:asOfDate}).walletFxGainMinor,2000);
 assert.equal(v3CashForecast(end).currentMinor,171000);
 assert.ok(JSON.stringify(v3PersonalReportTable(end,{first:"2026-12-01",last:asOfDate})).includes("wallet.exchange-back"));
 assert.equal(d.snapshot.legacy.records.length,0);
});
test("Foreign cash rejects stale or missing history, overspending, double debit and future dates",()=>{
 const s=walletStart(),a=walletEvent(s,{}),ctx={ownerId,asOfDate,activities:s.legacy.activities};
 assert.throws(()=>walletEvent(a.snapshot,{kind:"wallet.spend",foreignMinor:100001,myrMinor:null,method:null,category:"饮食",activitySelection:{mode:"exclude"}}),/Insufficient/);
 assert.throws(()=>walletEvent(a.snapshot,{kind:"wallet.spend",foreignMinor:100,myrMinor:60,method:"BANK",category:"饮食",activitySelection:{mode:"exclude"}}),/not MYR debit/);
 assert.throws(()=>walletEvent(a.snapshot,{date:"2026-11-30"}),/chronological/);
 assert.throws(()=>walletEvent(a.snapshot,{date:"2026-12-07"}),/chronological/);
 const b=walletEvent(a.snapshot,{date:"2026-12-02"});assert.throws(()=>projectV3Wallet([b.event],ctx),/missing/);
 assert.throws(()=>projectV3Wallet([a.event,a.event],ctx),/duplicated/);
 assert.throws(()=>verifyV3WalletReceipt(a.event.payload,{...a.event,computed:{...a.event.computed,myrCashDeltaMinor:-1}},ownerId),/disagrees/);
});
test("Wallet exact encrypted command and receipt reconcile only against verified history",async()=>{
 const s=walletStart(),a=walletEvent(s,{}),p=a.event.payload;
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});j=await enqueueV3OfflineOperation(j,{kind:p.kind,id:p.operationId,intent:p,cryptoProvider:webcrypto});
 assert.equal(j.confirmedSnapshot.walletEvents.length,0);
 const claim=claimV3OfflineOperation(j,{leaseId:id(220),now:Date.parse(stamp)});
 j=await confirmV3OfflineOperation(claim.journal,{id:p.operationId,leaseId:id(220),receipt:a.event,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,a.snapshot);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
 assert.throws(()=>reconcileV3OfflineSnapshot(j,s),/regressed/);
});

import {buildV3RefundCommand,computeV3Refund,verifyV3RefundReceipt,v3RefundCapacity} from "../src/financeV3Refund.js";
function foreignRefundStart(){
 const s=snapshot(),a=confirmation(s),b=confirmation(s,{paymentId:id(8),actualDebitMinor:2100,feeMinor:0,confirmationId:id(22),operationId:id(23)});
 return {...s,refundAuthority:1,refunds:[],fxConfirmations:[a.receipt,b.receipt]};
}
function foreignRefund(s,overrides={}){
 const p=buildV3RefundCommand({snapshot:s,splitId:s.splits[0].id,refundId:id(300+s.refunds.length),operationId:id(310+s.refunds.length),date:"2026-12-04",recipientId:"self",method:"BANK",shares:[{participantId:"self",amount:"5.50"},{participantId:friend,amount:"5.50"}],foreignShares:[{participantId:"self",amount:"10"},{participantId:friend,amount:"10"}],actualMyrAmount:"11",...overrides});
 const ack=verifyV3RefundReceipt(p,{status:"committed",ownerId,operationId:p.operationId,refundId:p.refundId,version:p.expectedVersion+1,payload:p,computed:computeV3Refund(p)},ownerId);
 return {ack,snapshot:{...s,refunds:[...s.refunds,ack]}};
}
test("Converted foreign refund after existing repayment preserves original bill and reduces only actual personal cost",()=>{
 const s=foreignRefundStart(),initial=hydrateV3WorkspaceSnapshot(s),debt=initial.debt.obligations.find(d=>d.direction==="receivable"&&d.sourceType==="split");
 const repayment=buildV3SettlementDraft({ownerId,id:id(320),operationId:id(321),contactId:friend,date:"2026-12-03",kind:"settlement",direction:"receivable",method:"BANK",allocations:[{debtKey:debt.key,amount:"18"}]},{snapshot:initial,methods:["BANK"]});
 const prior={...s,debtEvents:[repayment]},before=deriveV3ReportContext(prior),a=foreignRefund(prior),ctx=deriveV3ReportContext(a.snapshot);
 assert.equal(a.ack.payload.originalMinor,2000);assert.equal(a.ack.payload.totalMinor,1100);
 assert.equal(a.ack.computed.personalExpenseMinor,-550);assert.equal(a.ack.computed.cashMinor,1100);
 assert.deepEqual(a.ack.computed.obligations,[{contactId:friend,direction:"payable",minor:550}]);
 assert.equal(ctx.model.personal.expenseMinor,before.model.personal.expenseMinor-550);assert.equal(ctx.model.totalBalanceMinor,before.model.totalBalanceMinor+1100);
 assert.deepEqual(a.snapshot.splits,s.splits);assert.deepEqual(a.snapshot.debtEvents,[repayment]);assert.deepEqual(a.snapshot.fxConfirmations,s.fxConfirmations);
 assert.equal(ctx.model.debt.obligations.find(d=>d.key===debt.key).outstandingMinor,0);
 assert.equal(ctx.model.refundTransactions[0].foreignTotalMinor,-2000);
 assert.equal(v3BudgetForMonth(ctx,"2026-12").expenseMinor,-550);
 assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(d=>d.date==="2026-12-04").cashSen,1100);
 assert.equal(buildV3ActivityReport(ctx,activityId).personal.expenseMinor,before.model.personal.expenseMinor-550);
 const report=buildV3ContactSettlementReport(ctx,{contactId:friend,first:date,last:asOfDate});
 const row=report.rows.find(r=>r.sourceType==="refund");assert.equal(row.fxOriginalBill,-20);assert.equal(row.fxContactShare,-10);assert.equal(row.fxStatus,"actual-refund");
 const b=foreignRefund(a.snapshot,{recipientId:friend,method:null,shares:[{participantId:"self",amount:"22.50"}],foreignShares:[{participantId:"self",amount:"40"}],actualMyrAmount:"22.50"});
 assert.equal(b.ack.computed.cashMinor,0);assert.equal(b.ack.computed.receivableMinor,2250);assert.equal(deriveV3ReportContext(b.snapshot).model.personal.expenseMinor,0);
});
test("Foreign refund rejects unconfirmed or later actual costs, nominal and MYR overrefund, and missing actual receipt",()=>{
 const s=foreignRefundStart();
 assert.throws(()=>foreignRefund({...s,fxConfirmations:[]}),/Confirm every/);
 assert.throws(()=>foreignRefund(s,{date:"2026-12-02"}),/Confirm every/);
 assert.throws(()=>foreignRefund(s,{actualMyrAmount:"10"}),/actual converted MYR/);
 const a=foreignRefund(s);
 assert.throws(()=>foreignRefund(a.snapshot,{shares:[{participantId:"self",amount:"1"}],foreignShares:[{participantId:"self",amount:"40.01"}],actualMyrAmount:"1"}),/original foreign participant share/);
 assert.throws(()=>foreignRefund(a.snapshot,{shares:[{participantId:"self",amount:"22.51"}],foreignShares:[{participantId:"self",amount:"40"}],actualMyrAmount:"22.51"}),/original participant share/);
 assert.throws(()=>foreignRefund(a.snapshot,{shares:[{participantId:"self",amount:"1"}],foreignShares:[{participantId:friend,amount:"1"}],actualMyrAmount:"1"}),/match MYR bearers/);
});
test("Foreign refund encrypted command preserves both currency evidence and exact acknowledgement",async()=>{
 const s=foreignRefundStart(),a=foreignRefund(s),p=a.ack.payload;
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
 j=await enqueueV3OfflineOperation(j,{kind:p.kind,id:p.operationId,intent:p,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(330),now:Date.parse(stamp)});assert.deepEqual(claim.operation.intent.fx,p.fx);
 j=await confirmV3OfflineOperation(claim.journal,{id:p.operationId,leaseId:id(330),receipt:a.ack,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,a.snapshot);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
 assert.throws(()=>reconcileV3OfflineSnapshot(j,s),/regressed/);
});

import {v3NativeBookRelease} from "../src/financeV3NativeDebt.js";
function nativeDraft(s,kind,fields={}){
 return buildV3SettlementDraft({ownerId,id:id(400+s.debtEvents.length),operationId:id(410+s.debtEvents.length),contactId:friend,kind,date:"2026-12-04",nativeDebtKey:hydrateV3WorkspaceSnapshot(s).debt.obligations.find(d=>d.sourceType==="split"&&d.direction==="receivable").key,nativeCurrency:"CNY",nativeAmount:"30",nativeMyrAmount:"18",method:"BANK",confirmNative:true,...fields},{snapshot:hydrateV3WorkspaceSnapshot(s),methods:["BANK"]});
}
test("Native denomination is a noncash agreement; nominal partial, full and reversed repayments preserve MYR ledger",()=>{
 const s=foreignRefundStart(),before=deriveV3ReportContext(s),agreement=nativeDraft(s,"denominate"),a={...s,debtEvents:[agreement]},ctx=deriveV3ReportContext(a);
 const key=agreement.allocations[0].debtKey,d=ctx.model.debt.obligations.find(d=>d.key===key);
 assert.equal(d.outstandingMinor,1800);assert.equal(d.native.outstandingMinor,3000);assert.equal(d.native.currency,"CNY");assert.equal(d.version,2);
 assert.equal(ctx.model.totalBalanceMinor,before.model.totalBalanceMinor);assert.equal(ctx.model.personal.expenseMinor,before.model.personal.expenseMinor);
 assert.equal(ctx.model.debtSummary.groups.find(g=>g.currency==="CNY").nativeReceivableMinor,3000);
 assert.equal(ctx.model.notifications.find(n=>n.id==="debt:"+key).native.outstandingMinor,3000);
 const repayment=nativeDraft(a,"native-settlement",{nativeAmount:"10",nativeMyrAmount:"6.20"}),b={...a,debtEvents:[agreement,repayment]},after=deriveV3ReportContext(b),remaining=after.model.debt.obligations.find(d=>d.key===key);
 assert.equal(repayment.allocations[0].minor,600);assert.equal(remaining.outstandingMinor,1200);assert.equal(remaining.native.outstandingMinor,2000);assert.equal(after.model.totalBalanceMinor,before.model.totalBalanceMinor+620);assert.equal(after.model.settlementFxGainMinor,20);assert.equal(after.model.personal.expenseMinor,before.model.personal.expenseMinor);
 const report=buildV3ContactSettlementReport(after,{contactId:friend,first:date,last:asOfDate});
 assert.equal(report.rows.find(r=>r.key===key).native.outstandingMinor,2000);assert.equal(report.settlements.find(r=>r.kind==="denominate").amountMinor,0);assert.equal(report.fxSettlements[0].foreignMinor,1000);assert.equal(report.fxSettlements[0].gainMinor,20);
 const reverse=nativeDraft(b,"reverse",{reversesEventId:repayment.id}),c={...b,debtEvents:[...b.debtEvents,reverse]},restored=deriveV3ReportContext(c);
 assert.equal(restored.model.debt.obligations.find(d=>d.key===key).native.outstandingMinor,3000);assert.equal(restored.model.totalBalanceMinor,before.model.totalBalanceMinor);assert.equal(restored.model.settlementFxGainMinor,0);
 const full=nativeDraft(c,"native-settlement",{nativeAmount:"30",nativeMyrAmount:"17.50"}),final=deriveV3ReportContext({...c,debtEvents:[...c.debtEvents,full]});
 assert.equal(final.model.debt.obligations.find(d=>d.key===key).native.outstandingMinor,0);assert.equal(final.model.debt.obligations.find(d=>d.key===key).outstandingMinor,0);assert.equal(final.model.settlementFxGainMinor,-50);
 assert.deepEqual(c.splits,s.splits);assert.deepEqual(c.fxConfirmations,s.fxConfirmations);
});
test("Native agreement and repayment fail closed on ordinary settlement, wrong denomination, stale version or overpayment",()=>{
 const s=foreignRefundStart();assert.throws(()=>nativeDraft(s,"denominate",{confirmNative:false}),/Confirm explicit/);
 const agreement=nativeDraft(s,"denominate"),a={...s,debtEvents:[agreement]},key=agreement.allocations[0].debtKey;
 assert.throws(()=>nativeDraft(a,"denominate"),/untouched/);
 assert.throws(()=>nativeDraft(a,"settlement",{direction:"receivable",allocations:[{debtKey:key,amount:"6"}]}),/original-currency repayment/);
 assert.throws(()=>nativeDraft(a,"native-settlement",{nativeAmount:"30.01"}),/exceeds outstanding/);
 assert.throws(()=>nativeDraft(a,"reverse",{reversesEventId:agreement.id}),/unavailable/);
 assert.throws(()=>v3NativeBookRelease({outstandingMinor:1,native:{outstandingMinor:10}},1),/too small/);
 const p=nativeDraft(a,"native-settlement",{nativeAmount:"10",nativeMyrAmount:"6.20"});assert.throws(()=>deriveV3ReportContext({...a,debtEvents:[agreement,{...p,native:{...p.native,currency:"JPY"}}]}),/original-currency repayment/);
 assert.throws(()=>deriveV3ReportContext({...a,debtEvents:[agreement,{...p,allocations:[{...p.allocations[0],minor:620}]}]}),/book release mismatch/);
});
test("Native debt agreement encrypted exact intent and receipt reconcile with cloud history",async()=>{
 const s=foreignRefundStart(),p=nativeDraft(s,"denominate");let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
 j=await enqueueV3OfflineOperation(j,{kind:"debt.append",id:p.operationId,intent:p,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(440),now:Date.parse(stamp)});assert.deepEqual(claim.operation.intent.native,p.native);
 const ack={status:"committed",ownerId,operationId:p.operationId,id:p.id,sequence:p.sequence,payload:p};j=await confirmV3OfflineOperation(claim.journal,{id:p.operationId,leaseId:id(440),receipt:ack,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,{...s,debtEvents:[p]});assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);assert.throws(()=>reconcileV3OfflineSnapshot(j,s),/regressed/);
});

test("Native batch draft, nominal offset, unified ledger, scoped reporting and offline exact receipt agree",async()=>{
 const start=foreignRefundStart(),before=deriveV3ReportContext(start),debts=hydrateV3WorkspaceSnapshot(start).debt.obligations;
 const rec=debts.find(d=>d.sourceType==="split"&&d.direction==="receivable"),pay=debts.find(d=>d.sourceType==="split"&&d.direction==="payable"),extra=debts.find(d=>d.sourceType==="fx-confirmation"&&d.direction==="receivable");
 assert.equal(rec.originalMinor,1800);assert.equal(pay.originalMinor,1200);assert.equal(extra.originalMinor,150);
 let agreed=start;
 for(const [d,amount] of [[rec,"30"],[pay,"10"],[extra,"2"]]){
  const e=nativeDraft(agreed,"denominate",{nativeDebtKey:d.key,nativeAmount:amount});
  agreed={...agreed,debtEvents:[...agreed.debtEvents,e]};
 }
 const offset=nativeDraft(agreed,"native-offset",{nativeAllocations:[{debtKey:rec.key,amount:"10"},{debtKey:pay.key,amount:"10"}]});
 assert.equal(offset.kind,"offset");assert.equal(offset.cashMinor,0);assert.deepEqual(offset.allocations.map(a=>a.minor),[600,1200]);
 const afterOffset={...agreed,debtEvents:[...agreed.debtEvents,offset]},off=deriveV3ReportContext(afterOffset);
 assert.equal(off.model.totalBalanceMinor,before.model.totalBalanceMinor);assert.equal(off.model.personal.expenseMinor,before.model.personal.expenseMinor);assert.equal(off.model.settlementFxGainMinor,600);
 const args={direction:"receivable",nativeAllocations:[{debtKey:rec.key,amount:"20"},{debtKey:extra.key,amount:"2"}],nativeMyrAmount:"13.75"};
 assert.throws(()=>nativeDraft(afterOffset,"native-batch-settlement",{...args,confirmNative:false}),/Confirm explicit/);
 const batch=nativeDraft(afterOffset,"native-batch-settlement",args);
 assert.deepEqual(batch.allocations.map(a=>a.minor),[1200,150]);assert.equal(batch.cashMinor,1375);
 const next={...afterOffset,debtEvents:[...afterOffset.debtEvents,batch]},ctx=deriveV3ReportContext(next);
 assert.equal(ctx.model.totalBalanceMinor,before.model.totalBalanceMinor+1375);
 assert.equal(ctx.model.personal.expenseMinor,before.model.personal.expenseMinor);assert.equal(ctx.model.personal.incomeMinor,before.model.personal.incomeMinor);
 assert.equal(ctx.model.settlementFxGainMinor,625);assert.equal(v3CashForecast(ctx).currentMinor,ctx.model.totalBalanceMinor);
 assert.equal(v3BudgetForMonth(ctx,"2026-11").expenseMinor,v3BudgetForMonth(before,"2026-11").expenseMinor);
 const report=buildV3ContactSettlementReport(ctx,{contactId:friend,first:date,last:asOfDate});
 const o=report.fxSettlements.find(e=>e.kind==="offset");
 assert.equal(o.receiveBookMinor,600);assert.equal(o.payBookMinor,1200);assert.equal(o.foreignMinor,1000);assert.equal(o.gainMinor,600);assert.equal(o.actualMyrMinor,0);
 assert.ok(!Object.hasOwn(o,"method"));
 assert.ok(JSON.stringify(v3ActivityReportTable(ctx,{activityId,first:date,last:asOfDate})).includes("Gross book principal released MYR"));
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:afterOffset});
 j=await enqueueV3OfflineOperation(j,{kind:"debt.append",id:batch.operationId,intent:batch,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(490),now:Date.parse(stamp)});assert.deepEqual(claim.operation.intent.native,batch.native);
 const ack={status:"committed",ownerId,operationId:batch.operationId,id:batch.id,sequence:batch.sequence,payload:batch};
 j=await confirmV3OfflineOperation(claim.journal,{id:batch.operationId,leaseId:id(490),receipt:ack,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,next);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);assert.throws(()=>reconcileV3OfflineSnapshot(j,afterOffset),/regressed/);
 const reversal=nativeDraft(next,"reverse",{reversesEventId:batch.id}),restored=deriveV3ReportContext({...next,debtEvents:[...next.debtEvents,reversal]});
 assert.equal(restored.model.totalBalanceMinor,off.model.totalBalanceMinor);assert.equal(restored.model.settlementFxGainMinor,off.model.settlementFxGainMinor);assert.deepEqual(restored.model.debt.obligations.map(d=>[d.key,d.outstandingMinor,d.native?.outstandingMinor]),off.model.debt.obligations.map(d=>[d.key,d.outstandingMinor,d.native?.outstandingMinor]));
});

import {planV3WalletSplitFunding,planV3WalletNativeSettlement,planV3WalletMerchantRefund} from "../src/financeV3WalletLinkPlan.js";
function fundedWallet(s=walletStart()){
 const a=walletEvent(s,{});return walletEvent(a.snapshot,{date:"2026-12-02",myrMinor:64000}).snapshot;
}
function walletSplitPlan(s,overrides={}){
 const day="2026-12-04",draft={...base,date:day,payments:base.payments.map(p=>({...p,payerId:"self",methodId:"BANK"})),fx:{...base.fx,rateDate:day}};
 const bill=build(draft);
 return planV3WalletSplitFunding({snapshot:s,ownerId,splitId:bill.payload.splitId,date:day,fx:bill.payload.fx,participantIds:bill.payload.participantIds,selectedPayments:bill.payload.fx.payments.map(p=>({paymentId:p.id,differenceRule:{mode:"proportional"}})),expectedWalletVersion:2,...overrides});
}
test("Wallet-funded multi-payment split quote releases weighted cost exactly once and never emits MYR cash or a second expense",()=>{
 const s=fundedWallet(),original=structuredClone(s),p=walletSplitPlan(s);
 assert.equal(p.previewOnly,true);assert.equal(p.before.foreignMinor,200000);assert.equal(p.before.costMinor,124000);
 assert.deepEqual(p.rows.map(r=>r.bookCostMinor),[3720,2480]);assert.equal(p.bookCostMinor,6200);
 assert.deepEqual(p.rows.map(r=>r.shares.find(a=>a.participantId==="self").minor),[1860,1240]);
 assert.equal(p.after.foreignMinor,190000);assert.equal(p.after.costMinor,117800);assert.equal(p.after.version,4);
 assert.equal(p.myrCashDeltaMinor,0);assert.equal(p.standaloneExpenseMinor,0);assert.deepEqual(s,original);
 const reversed=walletSplitPlan(s,{selectedPayments:[{paymentId:id(8),differenceRule:{mode:"proportional"}},{paymentId:id(7),differenceRule:{mode:"proportional"}}]});
 assert.deepEqual(reversed,p);
 const selected=walletSplitPlan(s,{selectedPayments:[{paymentId:id(7),differenceRule:{mode:"self"}}]});
 assert.equal(selected.bookCostMinor,3720);assert.equal(selected.rows[0].shares.find(a=>a.participantId==="self").minor,1920);
});
test("Wallet split quote rejects stale revisions, previous split, insufficient foreign cash, duplicate payment and nonowner payment",()=>{
 const s=fundedWallet();
 assert.throws(()=>walletSplitPlan(s,{expectedWalletVersion:1}),/revision conflict/);
 assert.throws(()=>walletSplitPlan({...s,splits:snapshot().splits}),/new split preview/);
 assert.throws(()=>walletSplitPlan({...s,ownerId:friend}),/owner wallet authority/);
 assert.throws(()=>walletSplitPlan({...s,walletEvents:[],walletAuthority:1},{expectedWalletVersion:0}),/Insufficient foreign cash/);
 assert.throws(()=>walletSplitPlan(s,{selectedPayments:[{paymentId:id(7),differenceRule:{mode:"equal"}},{paymentId:id(7),differenceRule:{mode:"equal"}}]}),/Duplicate/);
 assert.throws(()=>walletSplitPlan(s,{date:"2026-12-01"}),/chronological/);
 const other=build({...base,date:"2026-12-04",fx:{...base.fx,rateDate:"2026-12-04"}});
 assert.throws(()=>walletSplitPlan(s,{fx:other.payload.fx,selectedPayments:[{paymentId:id(8),differenceRule:{mode:"equal"}}]}),/Only owner/);
});
function walletDebtStart(){
 let s=fundedWallet({...foreignRefundStart(),walletAuthority:1,walletEvents:[]});
 const debts=hydrateV3WorkspaceSnapshot(s).debt.obligations;
 const rec=debts.find(d=>d.sourceType==="split"&&d.direction==="receivable"),pay=debts.find(d=>d.sourceType==="split"&&d.direction==="payable");
 for(const [d,amount] of [[rec,"30"],[pay,"20"]]){
  const e=nativeDraft(s,"denominate",{nativeDebtKey:d.key,nativeAmount:amount});s={...s,debtEvents:[...s.debtEvents,e]};
 }
 return {s,rec,pay};
}
test("Native wallet repayment uses actual foreign assets, book releases and separate gain or loss without MYR cash",()=>{
 const {s,rec,pay}=walletDebtStart(),original=structuredClone(s);
 const opts={snapshot:s,ownerId,contactId:friend,currency:"CNY",date:"2026-12-05",expectedWalletVersion:2,confirmed:true};
 const out=planV3WalletNativeSettlement({...opts,direction:"payable",allocations:[{debtKey:pay.key,foreignMinor:2000,expectedVersion:2}]});
 assert.equal(out.payBookMinor,1200);assert.equal(out.wallet.bookDeltaMinor,-1240);assert.equal(out.realizedFxMinor,-40);assert.equal(out.wallet.after.foreignMinor,198000);
 const inc=planV3WalletNativeSettlement({...opts,direction:"receivable",allocations:[{debtKey:rec.key,foreignMinor:1000,expectedVersion:2}],receiptBookMinor:620});
 assert.equal(inc.receiveBookMinor,600);assert.equal(inc.wallet.bookDeltaMinor,620);assert.equal(inc.realizedFxMinor,20);
 assert.equal(inc.wallet.after.foreignMinor,201000);assert.equal(inc.wallet.after.costMinor,124620);
 for(const p of [out,inc]){assert.equal(p.previewOnly,true);assert.equal(p.myrCashDeltaMinor,0);assert.equal(p.standaloneExpenseMinor,0);}
 assert.deepEqual(s,original);
 assert.throws(()=>planV3WalletNativeSettlement({...opts,direction:"receivable",allocations:[{debtKey:rec.key,foreignMinor:1000,expectedVersion:2}]}),/book basis required/);
 assert.throws(()=>planV3WalletNativeSettlement({...opts,direction:"payable",allocations:[{debtKey:pay.key,foreignMinor:2000,expectedVersion:1}]}),/version conflict/);
 assert.throws(()=>planV3WalletNativeSettlement({...opts,direction:"payable",allocations:[{debtKey:pay.key,foreignMinor:2001,expectedVersion:2}]}),/exceeds outstanding/);
});
test("Wallet merchant refund retains original caps, creates only appropriate new liability, and never fabricates bank receipt",()=>{
 const s=fundedWallet(foreignRefundStartWithWallet()),original=structuredClone(s);
 const args={snapshot:s,ownerId,splitId:s.splits[0].id,refundId:id(501),currency:"CNY",date:"2026-12-05",expectedWalletVersion:2,confirmed:true,shares:[{participantId:"self",foreignMinor:1000,bookMinor:550},{participantId:friend,foreignMinor:1000,bookMinor:550}]};
 const p=planV3WalletMerchantRefund(args);
 assert.equal(p.wallet.after.foreignMinor,202000);assert.equal(p.wallet.after.costMinor,125100);assert.equal(p.personalExpenseMinor,-550);
 assert.deepEqual(p.obligations,[{contactId:friend,direction:"payable",minor:550}]);assert.equal(p.payableMinor,550);
 assert.equal(p.myrCashDeltaMinor,0);assert.equal(p.standaloneExpenseMinor,0);assert.deepEqual(s,original);
 assert.throws(()=>planV3WalletMerchantRefund({...args,shares:[{participantId:"self",foreignMinor:5001,bookMinor:550}]}),/exceeds original/);
 assert.throws(()=>planV3WalletMerchantRefund({...args,shares:[{participantId:"self",foreignMinor:1000,bookMinor:2801}]}),/exceeds original/);
 assert.throws(()=>planV3WalletMerchantRefund({...args,snapshot:{...s,fxConfirmations:[]}}),/Confirm every/);
 const prior=foreignRefund(s);assert.throws(()=>planV3WalletMerchantRefund({...args,snapshot:prior.snapshot,shares:[{participantId:"self",foreignMinor:4001,bookMinor:2250}]}),/exceeds original/);
});
function foreignRefundStartWithWallet(){return {...foreignRefundStart(),walletAuthority:1,walletEvents:[]};}

test("Wallet-paid split has one personal expense, one physical wallet debit and no phantom MYR account",async()=>{
 const s=fundedWallet(),day="2026-12-04",draft={...base,date:day,fx:{...base.fx,rateDate:day},payments:[{id:id(7),payerId:"self",methodId:"WALLET:CNY",amount:"100"}],funding:{[id(7)]:{self:"50",[friend]:"50"}}};
 const c=buildV3DraftPreview(draft,{...context,snapshot:s});
 assert.deepEqual(c.payload.walletFunding,{paymentId:id(7),expectedVersion:2});assert.equal(c.computed.selfMerchantPaidMinor,6200);assert.equal(c.computed.personalExpenseMinor,3100);assert.equal(c.computed.receivableMinor,3100);
 const row={id:c.payload.splitId,user_id:ownerId,operation_id:c.operationId,version:1,expense_date:day,payload:c.payload,computed:c.computed,fingerprint:await fingerprintV3Command(c,webcrypto),created_at:stamp};
 const saved=await validateV3SavedSplit(row,ownerId,webcrypto);
 const w=walletEvent(s,{operationId:id(7),kind:"wallet.spend",date:day,foreignMinor:10000,myrMinor:null,method:null,category:"饮食",note:"Linked split: "+saved.id,activitySelection:{mode:"exclude"}});
 const next={...w.snapshot,splits:[saved]},ctx=deriveV3ReportContext(next);
 assert.equal(ctx.model.totalBalanceMinor,76000);assert.equal(ctx.model.wallet.bookCostMinor,117800);assert.equal(ctx.model.totalAssetBookMinor,193800);assert.equal(ctx.model.personal.expenseMinor,3100);assert.equal(ctx.model.debtSummary.receivableMinor,3100);
 assert.deepEqual(ctx.model.wallet.linkedSplitPaymentIds,[id(7)]);assert.equal(ctx.model.wallet.personalEntries.length,0);
 assert.equal(v3BudgetForMonth(ctx,"2026-12").expenseMinor,3100);assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(d=>d.date===day).expenseSen,3100);
 assert.equal(v3MerchantMethodRatio(ctx,{first:day,last:day}).totalMinor,6200);assert.equal(v3SearchTransactions(ctx,{sourceType:"split"})[0].personalMinor,3100);
 assert.equal(buildV3ActivityReport(ctx,activityId).personal.expenseMinor,3100);
 assert.throws(()=>deriveV3ReportContext({...next,walletEvents:s.walletEvents}),/Missing or mismatched atomic/);
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
 j=await enqueueV3OfflineOperation(j,{kind:"split.create",id:c.operationId,intent:c.payload,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(900),now:Date.parse(stamp)});
 const ack={status:"committed",ownerId,operationId:c.operationId,splitId:saved.id,version:1,kind:"split.create",fingerprint:row.fingerprint};
 j=await confirmV3OfflineOperation(claim.journal,{id:c.operationId,leaseId:id(900),receipt:ack,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,next);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
});

test("Foreign wallet refund credits only wallet assets, reverses personal cost once and retains friend obligation",async()=>{
 const s=fundedWallet(foreignRefundStartWithWallet()),before=deriveV3ReportContext(s);
 const a=foreignRefund(s,{walletReceipt:true,method:"WALLET:CNY"}),p=a.ack.payload;
 assert.deepEqual(p.walletFunding,{expectedVersion:2});
 const w=walletEvent(s,{operationId:p.refundId,kind:"wallet.refund",date:p.date,foreignMinor:p.originalMinor,myrMinor:p.totalMinor,method:null,category:null,note:"Linked refund: "+p.refundId});
 const next={...a.snapshot,walletEvents:w.snapshot.walletEvents},ctx=deriveV3ReportContext(next);
 assert.equal(ctx.model.wallet.bookCostMinor,before.model.wallet.bookCostMinor+1100);
 assert.equal(ctx.model.wallet.wallets.find(w=>w.currency==="CNY").foreignMinor,202000);
 assert.equal(ctx.model.totalBalanceMinor,before.model.totalBalanceMinor);
 assert.equal(ctx.model.personal.expenseMinor,before.model.personal.expenseMinor-550);
 assert.equal(ctx.model.debtSummary.payableMinor,before.model.debtSummary.payableMinor+550);
 assert.equal(v3CalendarMonth(ctx,"2026-12").daily.find(d=>d.date===p.date).cashSen,0);
 assert.equal(v3BudgetForMonth(ctx,"2026-12").expenseMinor,-550);
 assert.throws(()=>deriveV3ReportContext(a.snapshot),/Missing or mismatched atomic wallet refund/);
 assert.throws(()=>deriveV3ReportContext(w.snapshot),/Missing linked refund authority/);
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
 j=await enqueueV3OfflineOperation(j,{kind:"refund.create",id:p.operationId,intent:p,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(950),now:Date.parse(stamp)});
 j=await confirmV3OfflineOperation(claim.journal,{id:p.operationId,leaseId:id(950),receipt:a.ack,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,next);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
});

test("Saved wallet debt payment and receipt change assets only, and reverse exactly",async()=>{
 const {s,rec,pay}=walletDebtStart(),before=deriveV3ReportContext(s);
 const append=(state,event,qty)=>{
  const w=walletEvent(state,{operationId:event.id,kind:event.cashMinor>0?"wallet.debt-in":"wallet.debt-out",date:event.date,foreignMinor:qty,myrMinor:Math.abs(event.cashMinor),method:null,category:null,note:"Linked debt: "+event.id});
  return {...w.snapshot,debtEvents:[...state.debtEvents,event]};
 };
 const payment=nativeDraft(s,"native-settlement",{nativeDebtKey:pay.key,nativeAmount:"20",method:"WALLET:CNY"});
 assert.equal(payment.cashMinor,-1240);assert.deepEqual(payment.walletFunding,{expectedVersion:2});
 const paid=append(s,payment,2000),pc=deriveV3ReportContext(paid);
 assert.equal(pc.model.totalBalanceMinor,before.model.totalBalanceMinor);
 assert.equal(pc.model.personal.expenseMinor,before.model.personal.expenseMinor);
 assert.equal(pc.model.wallet.bookCostMinor,before.model.wallet.bookCostMinor-1240);
 assert.equal(pc.model.debtSummary.payableMinor,before.model.debtSummary.payableMinor-1200);
 assert.equal(pc.model.settlementFxGainMinor,-40);
 const rev=nativeDraft(paid,"reverse",{reversesEventId:payment.id}),restored=append(paid,rev,2000);
 assert.equal(deriveV3ReportContext(restored).model.wallet.bookCostMinor,before.model.wallet.bookCostMinor);
 assert.equal(deriveV3ReportContext(restored).model.settlementFxGainMinor,0);
 const receipt=nativeDraft(restored,"native-settlement",{nativeDebtKey:rec.key,nativeAmount:"10",nativeMyrAmount:"6.50",method:"WALLET:CNY"});
 const received=append(restored,receipt,1000),rc=deriveV3ReportContext(received);
 assert.equal(rc.model.wallet.bookCostMinor,before.model.wallet.bookCostMinor+650);
 assert.equal(rc.model.debtSummary.receivableMinor,before.model.debtSummary.receivableMinor-600);
 assert.equal(rc.model.settlementFxGainMinor,50);
 assert.equal(rc.model.totalBalanceMinor,before.model.totalBalanceMinor);
 assert.equal(v3CalendarMonth(rc,"2026-12").daily.find(d=>d.date===receipt.date).cashSen,v3CalendarMonth(before,"2026-12").daily.find(d=>d.date===receipt.date).cashSen);
 assert.throws(()=>deriveV3ReportContext({...received,walletEvents:restored.walletEvents}),/Missing or mismatched atomic wallet debt/);
 const later=walletEvent(received,{date:"2026-12-05"}).snapshot;
 assert.throws(()=>nativeDraft(later,"reverse",{date:"2026-12-05",reversesEventId:receipt.id}),/Reverse later wallet movements/);
 const receiptReverse=nativeDraft(received,"reverse",{reversesEventId:receipt.id}),end=deriveV3ReportContext(append(received,receiptReverse,1000));
 assert.equal(end.model.wallet.bookCostMinor,before.model.wallet.bookCostMinor);
 assert.equal(end.model.wallet.wallets[0].foreignMinor,before.model.wallet.wallets[0].foreignMinor);
 assert.equal(end.model.settlementFxGainMinor,0);
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
 j=await enqueueV3OfflineOperation(j,{kind:"debt.append",id:payment.operationId,intent:payment,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(970),now:Date.parse(stamp)});
 j=await confirmV3OfflineOperation(claim.journal,{id:payment.operationId,leaseId:id(970),receipt:{status:"committed",ownerId,id:payment.id,operationId:payment.operationId,sequence:payment.sequence,payload:payment},cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,paid);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
});

import {buildV3SplitChange,verifyV3SplitChangeReceipt,activeV3Splits} from "../src/financeV3SplitChange.js";
test("MYR split edit, recycle bin and restore preserve immutable history and reconcile financial totals",async()=>{
 const s={...snapshot({...base,currency:"MYR"}),splitChangeAuthority:1,splitChanges:[]},before=deriveV3ReportContext(s),original=structuredClone(s);
 function apply(state,kind,operationId,replacement=null){
  const p=buildV3SplitChange({snapshot:state,splitId:s.splits[0].id,operationId,kind,replacement});
  const ack=verifyV3SplitChangeReceipt(p,{status:"committed",ownerId,operationId,splitId:p.splitId,version:p.expectedVersion+1,payload:p},ownerId);
  return {p,ack,snapshot:{...state,splitChanges:[...state.splitChanges,ack]}};
 }
 const v=apply(s,"split.void",id(980)),deleted=deriveV3ReportContext(v.snapshot);
 assert.equal(deleted.model.personal.expenseMinor,0);assert.equal(deleted.model.totalBalanceMinor,before.model.totalBalanceMinor+6000);
 assert.equal(deleted.model.debtSummary.receivableMinor,0);assert.equal(deleted.model.debtSummary.payableMinor,0);
 assert.equal(activeV3Splits(v.snapshot).length,0);
 const restored=apply(v.snapshot,"split.restore",id(981)),rest=deriveV3ReportContext(restored.snapshot);
 assert.equal(rest.model.personal.expenseMinor,before.model.personal.expenseMinor);assert.equal(rest.model.totalBalanceMinor,before.model.totalBalanceMinor);
 const replacement=build({...base,currency:"MYR",splitId:id(982),operationId:id(983),amount:"80",payments:[{id:id(984),payerId:"self",methodId:"BANK",amount:"80"}],funding:{[id(984)]:{self:"40",[friend]:"40"}}});
 const e=apply(restored.snapshot,"split.replace",id(985),replacement);
 const row={sourceType:"split",id:replacement.payload.splitId,operationId:replacement.operationId,ownerId,version:1,date:replacement.payload.date,payload:replacement.payload,computed:replacement.computed};
 assert.throws(()=>deriveV3ReportContext(e.snapshot),/Missing exact replacement/);
 const next={...e.snapshot,splits:[...s.splits,row]},ctx=deriveV3ReportContext(next);
 assert.equal(ctx.model.personal.expenseMinor,4000);assert.equal(ctx.model.debtSummary.receivableMinor,4000);assert.equal(ctx.model.debtSummary.payableMinor,0);
 assert.equal(ctx.model.totalBalanceMinor,before.model.totalBalanceMinor-2000);assert.equal(activeV3Splits(next)[0].id,row.id);
 assert.deepEqual(s,original);
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:restored.snapshot});
 j=await enqueueV3OfflineOperation(j,{kind:e.p.kind,id:e.p.operationId,intent:e.p,cryptoProvider:webcrypto});
 const claim=claimV3OfflineOperation(j,{leaseId:id(986),now:Date.parse(stamp)});
 j=await confirmV3OfflineOperation(claim.journal,{id:e.p.operationId,leaseId:id(986),receipt:e.ack,cryptoProvider:webcrypto});
 j=reconcileV3OfflineSnapshot(j,next);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
});

import {deriveV3Dashboard} from "../src/financeV3Dashboard.js";
test("Unified dashboard filters personal totals but never changes cash, natural-month budget or forecast",()=>{
 const s=foreignRefundStart(),prior=deriveV3ReportContext(s);
 const month=deriveV3Dashboard(s),all=deriveV3Dashboard(s,{all:true}),day=deriveV3Dashboard(s,{first:asOfDate,last:asOfDate});
 assert.equal(month.period.first,"2026-12-01");assert.equal(all.period.first,date);
 assert.equal(all.period.personal.expenseMinor,prior.model.personal.expenseMinor);
 assert.equal(all.period.personal.expenseMinor,2800);
 assert.equal(day.period.personal.expenseMinor,0);
 for(const d of [month,all,day]){
  assert.equal(d.ctx.model.totalBalanceMinor,prior.model.totalBalanceMinor);
  assert.deepEqual(d.budget,month.budget);assert.deepEqual(d.forecast,month.forecast);
  assert.equal(d.today.date,asOfDate);assert.equal(d.today.count,0);
 }
 assert.equal(all.topCategories[0].category,"饮食");assert.equal(all.topCategories[0].minor,2800);
 assert.throws(()=>deriveV3Dashboard(s,{first:asOfDate,last:"2026-12-07"}),/Invalid confirmed report range/);
});
test("Wallet-only unified dashboard shows actual book assets without inventing income or expense",()=>{
 const s=fundedWallet(),d=deriveV3Dashboard(s,{all:true}),m=d.ctx.model;
 assert.equal(m.totalBalanceMinor,76000);assert.equal(m.wallet.bookCostMinor,124000);assert.equal(m.totalAssetBookMinor,200000);
 assert.equal(d.period.personal.incomeMinor,0);assert.equal(d.period.personal.expenseMinor,0);
 assert.equal(d.today.count,0);assert.equal(d.budget.expenseMinor,0);
});

import {buildV3SettingsOperation,verifyV3SettingsReceipt,verifyV3SettingsHistory} from "../src/financeV3SettingsService.js";
test("Custom options, savings and saved filters use immutable versioned settings without changing money",async()=>{
 let s={...snapshot(),settingsAuthority:1,settingsOperations:[]};
 s={...s,legacy:{...s.legacy,settingsRow:{...s.legacy.settingsRow,version:1}}};
 const before=deriveV3ReportContext(s),cases=[
 ["options.custom","custom_options",{expenseCategories:["旅行"],incomeCategories:["Bonus"],expenseMethods:["Travel card"],incomeMethods:["Travel card"]}],
 ["goals.savings","savings_goals",[{id:"synthetic-goal",title:"Trip",target:"3000",saved:"100",deadline:"2027-06-01",savedMode:"auto",budgetMultiplier:"2"}]],
 ["filters.saved","saved_filters",[{id:"synthetic-filter",name:"Food",filters:{from:date,to:asOfDate,type:"expense",categories:["饮食"],methods:["BANK"],min:"10",max:"",keyword:"",sort:"newest"}}]]
 ];
 for(const [i,[kind,field,value]] of cases.entries()){
  const p=buildV3SettingsOperation({snapshot:s,kind,operationId:id(1000+i),value});
  const ack=verifyV3SettingsReceipt(p,{status:"committed",ownerId,operationId:p.operationId,payload:p,result:{version:p.expectedVersion+1,kind,month:null,value:p.value}},ownerId);
  const next={...s,legacy:{...s.legacy,settingsRow:{...s.legacy.settingsRow,[field]:p.value,version:ack.result.version}},settingsOperations:[...s.settingsOperations,ack]};
  verifyV3SettingsHistory(next.settingsOperations,{ownerId,legacy:next.legacy});
  let j=createV3OfflineJournal({ownerId,confirmedSnapshot:s});
  j=await enqueueV3OfflineOperation(j,{kind,id:p.operationId,intent:p,cryptoProvider:webcrypto});
  const claim=claimV3OfflineOperation(j,{leaseId:id(1010+i),now:Date.parse(stamp)});
  j=await confirmV3OfflineOperation(claim.journal,{id:p.operationId,leaseId:id(1010+i),receipt:ack,cryptoProvider:webcrypto});
  j=reconcileV3OfflineSnapshot(j,next);assert.equal(inspectV3OfflineQueue(j).hasUnconfirmed,false);
  s=next;
 }
 const after=deriveV3ReportContext(s);
 assert.equal(after.model.totalBalanceMinor,before.model.totalBalanceMinor);
 assert.equal(after.model.personal.expenseMinor,before.model.personal.expenseMinor);
 assert.deepEqual(s.legacy.settingsRow.custom_options,cases[0][2]);
 assert.equal(s.legacy.settingsRow.savings_goals[0].target,3000);
 assert.equal(s.legacy.settingsRow.saved_filters[0].filters.min,"10.00");
 assert.equal(v3SearchTransactions(after,s.legacy.settingsRow.saved_filters[0].filters).length,1);
 assert.throws(()=>buildV3SettingsOperation({snapshot:s,kind:"options.custom",operationId:id(1020),value:{...cases[0][2],expenseMethods:["X","X"]}}),/duplicate custom option/);
});

import {buildV3CompleteWorkbook} from "../src/financeV3CompleteExport.js";
import {saveV3OnlineSetting,reconcileV3OnlineTransfers} from "../src/financeV3OnlineTools.js";
import {planReconciliationTransfers} from "../src/financeReconciliationTransfers.js";
import * as XLSX from "xlsx";
test("Complete V3 workbook roundtrips all sources and distinguishes personal expenses from actual MYR cash",()=>{
 const s=fundedWallet({...foreignRefundStartWithWallet(),splitChangeAuthority:1,splitChanges:[]});
 const model=deriveV3ReportContext(s).model;
 const {bytes,stats}=buildV3CompleteWorkbook(s);
 const wb=XLSX.read(bytes,{type:"array"});
 const summary=Object.fromEntries(XLSX.utils.sheet_to_json(wb.Sheets["Unified Summary"],{header:1,raw:true}).slice(1));
 assert.equal(summary["MYR cash balance"],model.totalBalanceMinor/100);
 assert.equal(summary["Personal expense MYR"],model.personal.expenseMinor/100);
 assert.equal(summary["Total cash assets book MYR"],model.totalAssetBookMinor/100);
 assert.equal(stats.splitCount,s.splits.length);
 assert.ok(wb.Sheets["V3 Wallet events"]);assert.ok(wb.Sheets["V3 Split history"]);assert.ok(wb.Sheets["V3 Refunds"]);
 const walletRows=XLSX.utils.sheet_to_json(wb.Sheets["V3 Wallet events"],{header:1,raw:true}).slice(1);
 assert.deepEqual(walletRows.map(r=>JSON.parse(r[4])),s.walletEvents);
});
test("Online account correction rejects stale or Production writes before any table mutation",async()=>{
 const s=fundedWallet(),m=deriveV3ReportContext(s).model;
 let writes=0;
 const client={supabaseUrl:"https://hlkciowyusbhwcwjzfsr.supabase.co",auth:{getUser:async()=>({data:{user:{id:ownerId}}})},from(){writes++;throw Error("Unexpected table write");}};
 const plan=planReconciliationTransfers(m.accounts,Object.fromEntries(m.accounts.map(a=>[a.method,a.balance+(a.method==="BANK"?-10:a.method==="CASH"?10:0)])));
 assert.equal(plan.transfers.length,1);
 const wrong=structuredClone(plan);wrong.rows[0].ledger+=1;
 await assert.rejects(()=>reconcileV3OnlineTransfers({client,ownerId,snapshot:s,plan:wrong,guard:()=>true}),/Reconciliation changed/);
 await assert.rejects(()=>saveV3OnlineSetting({client,ownerId,snapshot:s,column:"account_checks",value:[],baseline:"[]",guard:()=>true}),/TEST only/);
 assert.equal(writes,0);
});

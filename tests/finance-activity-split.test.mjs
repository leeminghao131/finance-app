import test from "node:test";
import assert from "node:assert/strict";
import {allocateSplitMinor,calculateActivitySplit,activitySplitPositions,activitySplitTotals} from "../src/financeActivitySplit.js";
const activityId="00000000-0000-4000-8000-000000000001",friend="00000000-0000-4000-8000-000000000002",other="00000000-0000-4000-8000-000000000003",date="2026-12-07";
const participants=[{id:"self",name:"Me"},{id:friend,name:"Friend"}];
const base={activityId,date,category:"饮食",note:"Dinner",currency:"MYR",amount:"200",participants,payerId:"self",method:"BANK",mode:"equal"};
const split=overrides=>calculateActivitySplit({...base,...overrides});
test("Activity split separates actual cash from personal expense for either payer",()=>{
 const a=split({}),b=split({payerId:friend,method:null,amount:"300"});
 assert.equal(a.personalMinor,10000);assert.equal(a.cashMinor,20000);
 assert.equal(b.personalMinor,15000);assert.equal(b.cashMinor,0);
 assert.deepEqual(activitySplitPositions([a,b]).payments,[{from:"self",to:friend,minor:5000}]);
 const totals=activitySplitTotals([a,b],[],date);
 assert.equal(totals.personalMinor,25000);assert.equal(totals.cashDeltaMinor,-20000);
});
test("All four split methods conserve exact minor units for multiple people",()=>{
 const people=[...participants,{id:other,name:"Other"}];
 for(const [mode,values,expected] of [
 ["equal",{},[3334,3333,3333]],
 ["amount",{self:"20", [friend]:"30",[other]:"50"},[2000,3000,5000]],
 ["percent",{self:"20",[friend]:"30",[other]:"50"},[2000,3000,5000]],
 ["ratio",{self:"2",[friend]:"3",[other]:"5"},[2000,3000,5000]]
 ]){
  const s=split({participants:people,mode,values,amount:"100"});
  assert.deepEqual(s.shares.map(p=>p.myrMinor),expected);
  assert.equal(s.shares.reduce((a,p)=>a+p.myrMinor,0),10000);
 }
 assert.deepEqual(allocateSplitMinor(1,[1,1,1]),[1,0,0]);
 assert.throws(()=>split({mode:"percent",values:{self:"60",[friend]:"50"}}),/100%/);
 assert.throws(()=>split({mode:"amount",values:{self:"50",[friend]:"50"}}),/exactly equal/);
 assert.throws(()=>split({payerId:friend,method:"BANK"}),/actual payment account/);
});
test("Foreign split stores original amount and reference rate without changing historic MYR",()=>{
 const s=split({currency:"CNY",amount:"201.01",quote:{currency:"CNY",requestedDate:date,date,rate:"0.62",source:"frankfurter-v2"}});
 assert.equal(s.foreignMinor,20101);assert.equal(s.totalMinor,12463);assert.equal(s.rate,"0.62");
 assert.equal(s.shares.reduce((a,p)=>a+p.foreignMinor,0),20101);
 assert.equal(s.shares.reduce((a,p)=>a+p.myrMinor,0),12463);
 assert.equal(s.cashMinor,12463);
 assert.throws(()=>split({currency:"CNY",amount:"201",quote:null}),/rate is missing/);
});
test("Partial and full repayments change cash and debt but not personal expense",()=>{
 const a=split({}),b=split({payerId:friend,method:null,amount:"300"});
 const p={from:"self",to:friend,minor:2000,date,method:"BANK"};
 assert.deepEqual(activitySplitPositions([a,b],[p]).payments,[{from:"self",to:friend,minor:3000}]);
 const q={...p,minor:3000};
 assert.deepEqual(activitySplitPositions([a,b],[p,q]).payments,[]);
 assert.equal(activitySplitTotals([a,b],[p,q],date).personalMinor,25000);
 assert.equal(activitySplitTotals([a,b],[p,q],date).cashDeltaMinor,-25000);
});
test("Friend-to-friend settlement does not change my cash, and net positions conserve all debts",()=>{
 const a=split({participants:[...participants,{id:other,name:"Other"}],payerId:friend,method:null,amount:"300"});
 const p={from:other,to:friend,minor:10000,date,method:null};
 assert.deepEqual(activitySplitPositions([a],[p]).payments,[{from:"self",to:friend,minor:10000}]);
 assert.equal(activitySplitTotals([a],[p],date).cashDeltaMinor,0);
 assert.equal(activitySplitTotals([a],[p],date).personalMinor,10000);
});
test("No split data has no influence on legacy totals",()=>{
 assert.deepEqual(activitySplitTotals([],[],date),{personalMinor:0,cashDeltaMinor:0,movements:[]});
 assert.deepEqual(activitySplitPositions([]),{positions:[],payments:[]});
});

import {verifyActivitySplitEntry,validateActivitySplitEntries,projectActivitySplitReadOnly,saveActivitySplitEntryTest} from "../src/financeActivitySplitService.js";
const owner="00000000-0000-4000-8000-000000000010",entry1="00000000-0000-4000-8000-000000000011",entry2="00000000-0000-4000-8000-000000000012",entry3="00000000-0000-4000-8000-000000000013";
const activities=[{id:activityId,userId:owner,status:"active"}];
const wire=(id,kind,payload)=>({id,user_id:owner,activity_id:activityId,kind,payload,version:1,created_at:date+"T00:00:00Z"});
test("Split read adapter keeps personal expense rows separate from real cash and never changes raw records",()=>{
 const a=wire(entry1,"expense",split({})),b=wire(entry2,"expense",split({payerId:friend,method:null,amount:"300"})),c=wire(entry3,"settlement",{activityId,date,from:"self",to:friend,minor:2000,method:"BANK"});
 const original=structuredClone([a,b,c]),rows=validateActivitySplitEntries([a,b,c],owner,activities);
 const projected=projectActivitySplitReadOnly(rows,date);
 assert.deepEqual(projected.personalRows.map(r=>[r.id,r.amount,r.method]),[["activity-split:"+entry1,100,"BANK"],["activity-split:"+entry2,150,"Split · Friend paid"]]);
 assert.equal(projected.personalMinor,25000);
 assert.equal(projected.cashDeltaMinor,-22000);
 assert.equal(-projected.personalMinor+projected.adjustments.reduce((s,x)=>s+x.sen,0),projected.cashDeltaMinor);
 assert.deepEqual(projected.movements.map(m=>[m.method,m.minor]),[["BANK",-20000],["BANK",-2000]]);
 assert.deepEqual([a,b,c],original);
 assert.throws(()=>verifyActivitySplitEntry({...a,payload:{...a.payload,personalMinor:20000}},owner,activities),/does not reconcile/);
 assert.throws(()=>verifyActivitySplitEntry({...a,user_id:friend},owner,activities),/identity/);
 assert.throws(()=>validateActivitySplitEntries([a,a],owner,activities),/Duplicate/);
});
test("Split service rejects production before authentication or any write",async()=>{
 let calls=0;
 const client={supabaseUrl:"https://hlkciowyusbhwcwjzfsr.supabase.co",auth:{getSession(){calls++;throw Error("unexpected")}},rpc(){calls++;throw Error("unexpected")}};
 await assert.rejects(()=>saveActivitySplitEntryTest(client,{ownerId:owner,activities,id:entry1,kind:"expense",payload:split({})}),/TEST only/);
 assert.equal(calls,0);
});

import {activitySplitPersonalRecords,activitySplitPersonalLinks,withActivitySplitMethodBalances,prepareActivitySplitRequest,confirmActivitySplitRequest} from "../src/financeActivitySplitService.js";
import {activitySummary} from "../src/financeActivity.js";
import {calculateMethodBalances} from "../src/financeOpeningBalance.js";
import {calculateCashForecast} from "../src/financeInsights.js";
import {financeCalendarEventsForRange,financeCalendarDaySummary} from "../src/financeCalendarEvents.js";
import {buildFinanceWorkbook,verifyFinanceWorkbook} from "../src/financeExcel.js";
import {webcrypto} from "node:crypto";
import * as XLSX from "xlsx";
test("Existing Activity, forecast, accounts, calendar and Excel agree on personal expense and actual cash",()=>{
 const a=wire(entry1,"expense",split({})),b=wire(entry2,"expense",split({payerId:friend,method:null,amount:"300"})),c=wire(entry3,"settlement",{activityId,date,from:"self",to:friend,minor:2000,method:"BANK"});
 const entries=validateActivitySplitEntries([a,b,c],owner,activities),p=projectActivitySplitReadOnly(entries,date);
 const raw=[{id:1,type:"income",amount:1000,date,category:"Salary",method:"BANK"},{id:2,type:"expense",amount:10,date,category:"饮食",method:"BANK"}];
 const links=[{id:"old-link",recordId:"2",activityId,removedAt:null}];
 const old=structuredClone({raw,links}),account=calculateMethodBalances(raw,[],["BANK"]);
 const projected=activitySplitPersonalRecords(raw,p),projectedLinks=activitySplitPersonalLinks(links,p);
 assert.equal(activitySummary({id:activityId,startedOn:date,budget:500},projected,projectedLinks,date).total,260);
 assert.equal(withActivitySplitMethodBalances(account,p)[0].balance,770);
 const forecast=calculateCashForecast(projected,{asOfDate:date,selectedMonth:date.slice(0,7),claimMovements:p.adjustments});
 assert.equal(forecast.currentBalance,770);
 const calendar=financeCalendarDaySummary(financeCalendarEventsForRange({records:raw,splitEntries:entries,first:date,last:date,asOfDate:date}),date);
 assert.equal(calendar.expenseSen,26000);assert.equal(calendar.cashSen,77000);
 const {workbook,stats}=buildFinanceWorkbook({records:raw,splitEntries:entries,exportedOn:date});
 const wb=XLSX.read(verifyFinanceWorkbook(workbook,stats),{type:"array"});
 const summary=Object.fromEntries(XLSX.utils.sheet_to_json(wb.Sheets["Export Summary"],{header:1}).slice(1));
 assert.equal(summary["Total expense (RM)"],260);
 assert.equal(summary["Actual ledger-estimated balance through export date (RM)"],770);
 assert.equal(stats.records,2);assert.equal(stats.splitBills,2);assert.equal(stats.splitPayments,1);
 assert.deepEqual({raw,links},old);
});
test("No split records returns original input arrays and preserves old workbook and cash results",()=>{
 const p=projectActivitySplitReadOnly([],date),raw=[],links=[],account=[];
 assert.equal(activitySplitPersonalRecords(raw,p),raw);
 assert.equal(activitySplitPersonalLinks(links,p),links);
 assert.equal(withActivitySplitMethodBalances(account,p),account);
 const {workbook,stats}=buildFinanceWorkbook({records:raw,splitEntries:[],exportedOn:date});
 assert.ok(!workbook.SheetNames.includes("Activity Split Bills"));
 verifyFinanceWorkbook(workbook,stats);
});
test("Unknown split result cannot create a second request or change its payload",async()=>{
 const data=new Map(),storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 const p=split({}),id=await prepareActivitySplitRequest(owner,"expense",p,storage,webcrypto);
 assert.equal(await prepareActivitySplitRequest(owner,"expense",p,storage,webcrypto),id);
 await assert.rejects(()=>prepareActivitySplitRequest(owner,"expense",{...p,note:"Other"},storage,webcrypto),/unconfirmed/);
 assert.ok(![...data.values()].join("").includes("Dinner"));
 confirmActivitySplitRequest(owner,id,storage);
 assert.notEqual(await prepareActivitySplitRequest(owner,"expense",p,storage,webcrypto),id);
});

import {effectiveActivitySplitEntries,activeActivitySplitEntries,buildActivitySplitCorrection,canCorrectActivitySplit} from "../src/financeActivitySplitService.js";
test("Split edits, removal and restore recalculate original charts, activity, balances and export exactly once",()=>{
 const first=wire(entry1,"expense",split({})),second=wire(entry2,"expense",split({payerId:friend,method:null,amount:"300"}));
 const source=structuredClone([first,second]),entries=validateActivitySplitEntries([first,second],owner,activities);
 const original=effectiveActivitySplitEntries(entries)[0],replacement=split({amount:"240"});
 const edit=buildActivitySplitCorrection(original,"edit",replacement,date,entries);
 const editRow=wire(entry3,"correction",edit);
 let raw=[first,second,editRow],confirmed=validateActivitySplitEntries(raw,owner,activities);
 let effective=effectiveActivitySplitEntries(confirmed),target=effective.find(e=>e.id===entry1);
 assert.equal(target.version,2);assert.equal(target.personalMinor,12000);
 assert.equal(projectActivitySplitReadOnly(confirmed,date).personalMinor,27000);
 assert.equal(projectActivitySplitReadOnly(confirmed,date).cashDeltaMinor,-24000);
 assert.throws(()=>buildActivitySplitCorrection(original,"void",null,date,confirmed),/changed/);
 const voidId="00000000-0000-4000-8000-000000000014",restoreId="00000000-0000-4000-8000-000000000015";
 raw.push(wire(voidId,"correction",buildActivitySplitCorrection(target,"void",null,date,confirmed)));
 confirmed=validateActivitySplitEntries(raw,owner,activities);
 target=effectiveActivitySplitEntries(confirmed).find(e=>e.id===entry1);
 assert.equal(target.voided,true);assert.equal(activeActivitySplitEntries(confirmed).length,1);
 assert.equal(projectActivitySplitReadOnly(confirmed,date).personalMinor,15000);assert.equal(projectActivitySplitReadOnly(confirmed,date).cashDeltaMinor,0);
 const x=buildFinanceWorkbook({records:[],splitEntries:confirmed,includeRecycleBin:true,exportedOn:date});
 assert.ok(x.workbook.SheetNames.includes("Activity Split Trash"));assert.equal(x.stats.splitBills,1);verifyFinanceWorkbook(x.workbook,x.stats);
 raw.push(wire(restoreId,"correction",buildActivitySplitCorrection(target,"restore",null,date,confirmed)));
 confirmed=validateActivitySplitEntries(raw,owner,activities);
 assert.equal(projectActivitySplitReadOnly(confirmed,date).personalMinor,27000);
 assert.equal(projectActivitySplitReadOnly(confirmed,date).cashDeltaMinor,-24000);
 assert.equal(activeActivitySplitEntries(confirmed).length,2);
 assert.deepEqual([first,second],source);
 assert.throws(()=>validateActivitySplitEntries([first,second,raw.at(-1)],owner,activities),/correction chain/);
 const settlement={...wire("00000000-0000-4000-8000-000000000016","settlement",{activityId,date,from:"self",to:friend,minor:3000,method:"BANK"})};
 const settled=validateActivitySplitEntries([...raw,settlement],owner,activities);
 assert.equal(canCorrectActivitySplit(effectiveActivitySplitEntries(settled)[0],settled),true);
 const next=validateActivitySplitEntries([...raw,settlement,wire("00000000-0000-4000-8000-000000000017","correction",buildActivitySplitCorrection(effectiveActivitySplitEntries(settled)[0],"void",null,date,settled))],owner,activities);
 assert.equal(projectActivitySplitReadOnly(next,date).personalMinor,15000);
 assert.equal(projectActivitySplitReadOnly(next,date).cashDeltaMinor,-3000);
 assert.equal(activeActivitySplitEntries(next).filter(e=>e.kind==="settlement").length,1);
 assert.deepEqual(activitySplitPositions(activeActivitySplitEntries(next).filter(e=>e.kind==="expense"),activeActivitySplitEntries(next).filter(e=>e.kind==="settlement")).payments,[{from:"self",to:friend,minor:12000}]);
});
test("Foreign correction retains original dated rate and preserves integer original-currency shares",()=>{
 const foreign=split({currency:"CNY",amount:"201.01",quote:{currency:"CNY",requestedDate:date,date,rate:"0.62",source:"frankfurter-v2"}});
 const original=wire(entry1,"expense",foreign),entries=validateActivitySplitEntries([original],owner,activities);
 const replacement=split({currency:"CNY",amount:"300",quote:{currency:"CNY",requestedDate:date,date,rate:"0.62",source:"frankfurter-v2"}});
 assert.throws(()=>buildActivitySplitCorrection(entries[0],"edit",{...replacement,rate:"0.63"},date,entries),/FX quote/);
 const corrected=validateActivitySplitEntries([original,wire(entry2,"correction",buildActivitySplitCorrection(entries[0],"edit",replacement,date,entries))],owner,activities);
 assert.equal(activeActivitySplitEntries(corrected)[0].foreignMinor,30000);
 assert.equal(projectActivitySplitReadOnly(corrected,date).personalMinor,9300);
});

import {completeSplitAmounts} from "../src/financeActivitySplit.js";
import {activityAnalysisScope} from "../src/financeActivitySplitService.js";
test("One missing exact share fills CNY remainder, including ongoing changes and explicit zero",()=>{
 assert.deepEqual(completeSplitAmounts("65","CNY",["self",friend],{self:"41.5"}),{values:{self:"41.5",[friend]:"23.50"},autoId:friend});
 assert.equal(completeSplitAmounts("65","CNY",["self",friend],{self:"42",[friend]:"23.50"},friend).values[friend],"23.00");
 assert.equal(completeSplitAmounts("65","CNY",["self",friend],{self:"65"}).values[friend],"0.00");
 assert.equal(completeSplitAmounts("65","CNY",["self",friend],{self:"66"}).values[friend],"");
 const third="00000000-0000-4000-8000-000000000021";
 assert.equal(completeSplitAmounts("65","CNY",["self",friend,third],{self:"41.5"}).autoId,null);
 assert.equal(completeSplitAmounts("65","CNY",["self",friend,third],{self:"41.5",[friend]:"10"}).values[third],"13.50");
});
test("Activity filter uses explicit links, not all transactions in the same calendar period",()=>{
 const bill=validateActivitySplitEntries([wire(entry1,"expense",split({}))],owner,activities);
 const records=[{id:1,type:"expense",amount:10,date},{id:2,type:"expense",amount:90,date},{id:3,type:"income",amount:1000,date}];
 const scope=activityAnalysisScope(activityId,records,[{recordId:"1",activityId,removedAt:null}],bill,date);
 assert.deepEqual(scope.ordinary,[records[0]]);
 assert.equal(scope.records.length,2);
 assert.equal(scope.records.reduce((n,r)=>n+r.amount,0),110);
 assert.equal(scope.adjustments.reduce((n,e)=>n+e.sen,0),-10000);
 assert.equal(activityAnalysisScope("other",records,[],bill,date).records.length,0);
});
test("Removing the final settled split retains repayment and produces reverse net obligation",()=>{
 const raw=[wire(entry1,"expense",split({})),wire(entry2,"settlement",{activityId,date,from:friend,to:"self",minor:10000,method:"BANK"})];
 const entries=validateActivitySplitEntries(raw,owner,activities);
 const correction=buildActivitySplitCorrection(entries[0],"void",null,date,entries);
 const next=validateActivitySplitEntries([...raw,wire(entry3,"correction",correction)],owner,activities);
 const effective=activeActivitySplitEntries(next);
 assert.equal(projectActivitySplitReadOnly(next,date).personalMinor,0);
 assert.equal(projectActivitySplitReadOnly(next,date).cashDeltaMinor,10000);
 assert.deepEqual(activitySplitPositions(effective.filter(e=>e.kind==="expense"),effective.filter(e=>e.kind==="settlement")).payments,[{from:"self",to:friend,minor:10000}]);
});

import {editSplitAmountDraft} from "../src/financeActivitySplit.js";
import {visibleActivities,activeActivity,activityRecoveryDeadline,canRestoreActivity,ACTIVITY_RECOVERY_MS} from "../src/financeActivity.js";
import {setFinanceActivityDeletedTest} from "../src/financeActivityService.js";
test("Editing a saved RM650 exact bill keeps my RM400 share and recalculates the other after changing total to RM500",()=>{
 const ids=["self",friend];
 let draft={mode:"amount",values:{self:"400.00",[friend]:"250.00"},remainderId:friend};
 let result=completeSplitAmounts("500","MYR",ids,draft.values,draft.remainderId);
 assert.equal(result.values[friend],"100.00");
 draft=editSplitAmountDraft({...draft,values:result.values},ids,"self","350");
 result=completeSplitAmounts("500","MYR",ids,draft.values,draft.remainderId);
 assert.equal(result.values[friend],"150.00");
 draft=editSplitAmountDraft({...draft,values:result.values},ids,friend,"200");
 result=completeSplitAmounts("500","MYR",ids,draft.values,draft.remainderId);
 assert.equal(result.values.self,"300.00");
 assert.equal(completeSplitAmounts("550","MYR",ids,draft.values,draft.remainderId).values.self,"350.00");
 assert.equal(completeSplitAmounts("100","MYR",ids,draft.values,draft.remainderId).values.self,"");
});
test("Activity trash preserves full split and ordinary projections and enforces exact 30-day recovery window",()=>{
 const at="2026-12-08T02:00:00.000Z",now=Date.parse(at),a={...activities[0],status:"paused",deletedAt:at},b={...activities[0],id:friend,status:"active"};
 assert.equal(activityRecoveryDeadline(a),now+ACTIVITY_RECOVERY_MS);
 assert.equal(canRestoreActivity(a,now+ACTIVITY_RECOVERY_MS-1),true);
 assert.equal(canRestoreActivity(a,now+ACTIVITY_RECOVERY_MS),false);
 assert.equal(canRestoreActivity(b,now),false);
 assert.deepEqual(visibleActivities([a,b]),[b]);assert.equal(activeActivity([a,b]),b);
 const wireRows=[wire(entry1,"expense",split({})),wire(entry2,"settlement",{activityId,date,from:friend,to:"self",minor:10000,method:"BANK"})];
 assert.deepEqual(projectActivitySplitReadOnly(validateActivitySplitEntries(wireRows,owner,[a]),date),projectActivitySplitReadOnly(validateActivitySplitEntries(wireRows,owner,activities),date));
});
test("Activity delete and restore service does not even contact production",async()=>{
 let calls=0;const client={supabaseUrl:"https://hlkciowyusbhwcwjzfsr.supabase.co",from(){calls++;throw Error("Unexpected call")}};
 await assert.rejects(()=>setFinanceActivityDeletedTest(client,owner,activities[0],true),/TEST/);
 assert.equal(calls,0);
});

import {splitPercentValues,adjustSplitPercent} from "../src/financeActivitySplit.js";
test("Two-person percentage slider sets both shares automatically, including 0 and 100 percent",()=>{
 const ids=["self",friend];
 assert.deepEqual(splitPercentValues(ids),{self:"50.00",[friend]:"50.00"});
 for(const bp of [0,100,7000,10000]){
  const values=adjustSplitPercent(ids,{},"self",bp);
  assert.equal(Number(values.self),bp/100);
  assert.equal(Math.round(Number(values[friend])*100),10000-bp);
  const bill=split({amount:"100",mode:"percent",values,payerId:friend,method:null});
  assert.equal(bill.personalMinor,bp);
  assert.equal(bill.cashMinor,0);
  assert.equal(bill.shares.reduce((n,p)=>n+p.myrMinor,0),10000);
 }
});
test("Multi-person percentage sliders conserve 100%, rebalance other shares proportionally and handle zero remainder",()=>{
 const third="00000000-0000-4000-8000-000000000021",ids=["self",friend,third];
 let values=splitPercentValues(ids);
 assert.deepEqual(Object.values(values),["33.34","33.33","33.33"]);
 values=adjustSplitPercent(ids,values,"self",7000);
 assert.deepEqual(Object.values(values),["70.00","15.00","15.00"]);
 values=adjustSplitPercent(ids,values,friend,10000);
 assert.deepEqual(Object.values(values),["0.00","100.00","0.00"]);
 values=adjustSplitPercent(ids,values,friend,5000);
 assert.deepEqual(Object.values(values),["25.00","50.00","25.00"]);
 for(const bp of [1,3333,9999,0,10000]){
  values=adjustSplitPercent(ids,values,third,bp);
  assert.equal(Object.values(values).reduce((a,v)=>a+Math.round(Number(v)*100),0),10000);
 }
 assert.deepEqual(splitPercentValues(ids.slice(0,2),{}),{self:"50.00",[friend]:"50.00"});
});

import {durableActivitySplitStorage,activitySplitPendingMatches,matchingActivitySplitEntries,activitySplitParticipantHistory,activitySplitReviewRows,activitySplitAccountHistory,projectEffectiveActivitySplitReadOnly} from "../src/financeActivitySplitService.js";
import {resizeSplitPercent,percentFromSavedShares} from "../src/financeActivitySplit.js";
import {reconciliationRecentActivity} from "../src/financeReconciliationActivity.js";
function testStorage(){const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};}
test("PR102 persistent split receipt survives tab closure and verifies complete payload before confirmation",async()=>{
 const legacy=testStorage(),persistent=testStorage(),p=split({});
 const id=await prepareActivitySplitRequest(owner,"expense",p,legacy,webcrypto);
 const storage=durableActivitySplitStorage(owner,persistent,legacy);
 assert.equal(await prepareActivitySplitRequest(owner,"expense",p,storage,webcrypto),id);
 const saved=verifyActivitySplitEntry(wire(id,"expense",p),owner,activities);
 const pending=JSON.parse(persistent.getItem("mh-activity-split-pending:"+owner));
 assert.equal(await activitySplitPendingMatches(owner,saved,pending,webcrypto),true);
 assert.equal(await activitySplitPendingMatches(owner,{...saved,note:"changed"},pending,webcrypto),false);
 assert.equal(legacy.getItem("mh-activity-split-pending:"+owner),null);
 await assert.rejects(()=>prepareActivitySplitRequest(owner,"expense",{...p,note:"other"},persistent,webcrypto),/unconfirmed/);
});
test("PR102 duplicate warning uses effective immutable bills and settlement receipts",()=>{
 const p=split({}),pay={activityId,date,from:friend,to:"self",minor:3000,method:"BANK"};
 const entries=validateActivitySplitEntries([wire(entry1,"expense",p),wire(entry2,"settlement",pay)],owner,activities);
 assert.equal(matchingActivitySplitEntries(entries,"expense",p).length,1);
 assert.equal(matchingActivitySplitEntries(entries,"expense",{...p,note:"another"}).length,0);
 assert.equal(matchingActivitySplitEntries(entries,"settlement",pay).length,1);
 const voided=validateActivitySplitEntries([wire(entry1,"expense",p),wire(entry2,"settlement",pay),wire(entry3,"correction",buildActivitySplitCorrection(entries[0],"void",null,date,entries))],owner,activities);
 assert.equal(matchingActivitySplitEntries(voided,"expense",p).length,0);
 assert.equal(matchingActivitySplitEntries(voided,"settlement",pay).length,1);
 assert.ok(activitySplitParticipantHistory(voided,activityId).some(p=>p.id===friend));
});
test("PR102 preserves original relative slider allocations when roster changes",()=>{
 const ids=["self",friend],v=adjustSplitPercent(ids,{},"self",7000),third=[...ids,other];
 const expanded=resizeSplitPercent(ids,third,v);
 assert.deepEqual(Object.values(expanded),["46.67","20.00","33.33"]);
 const restored=resizeSplitPercent(third,ids,expanded);
 assert.deepEqual(Object.values(restored),["70.00","30.00"]);
 const bill=split({mode:"percent",amount:"100",values:v});
 assert.deepEqual(percentFromSavedShares(bill.shares),v);
});
test("PR102 cash-only advance is not personal spending but is reviewable and reconciles actual account",()=>{
 const p=split({mode:"percent",values:{self:"0",[friend]:"100"}});
 const pay={activityId,date,from:friend,to:"self",minor:3000,method:"BANK"};
 const entries=validateActivitySplitEntries([wire(entry1,"expense",p),wire(entry2,"settlement",pay)],owner,activities);
 const active=activeActivitySplitEntries(entries);
 const proj=projectEffectiveActivitySplitReadOnly(active,date);
 assert.deepEqual(proj,projectActivitySplitReadOnly(entries,date));
 assert.equal(proj.personalRows.length,0);assert.equal(proj.cashDeltaMinor,-17000);
 assert.equal(activitySplitReviewRows(active)[0].amount,200);
 const history=reconciliationRecentActivity([],[],[],"BANK",date,12,activitySplitAccountHistory(active,date));
 assert.equal(history.reduce((n,r)=>n+r.amount,0),-170);
 assert.ok(history.some(r=>r.kind==="split-settlement"));
});
test("PR102 audit workbook includes immutable correction history without altering source ledger",()=>{
 const p=split({}),original=wire(entry1,"expense",p);
 const rows=validateActivitySplitEntries([original],owner,activities);
 const correction=wire(entry2,"correction",buildActivitySplitCorrection(rows[0],"edit",split({amount:"240"}),date,rows));
 const entries=validateActivitySplitEntries([original,correction],owner,activities);
 const {workbook,stats}=buildFinanceWorkbook({records:[],splitEntries:entries,exportedOn:date});
 const audit=XLSX.utils.sheet_to_json(workbook.Sheets["Activity Split Audit"],{header:1});
 assert.equal(audit.length,3);assert.equal(JSON.parse(audit[2][6].slice(5)).targetId,entry1);
 verifyFinanceWorkbook(workbook,stats);assert.equal(original.payload.totalMinor,20000);
});

import {readFileSync} from "node:fs";
test("PR102 stale split draft never falls through to ordinary write and review cannot edit projected record IDs",()=>{
 const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
 const app=read("App.jsx"),review=read("FinanceReviewInbox.jsx"),hub=read("FinanceStage2Hub.jsx");
 assert.match(app,/const splitMode=Boolean\(isActivityProtocolEnvironment&&splitForActivity\)/);
 assert.match(app,/onSubmit=\{splitMode\?submitActivitySplit:addRecord\}/);
 assert.match(app,/if\(splitActivityChanged\)\{localizedFinanceAlert/);
 assert.match(app,/disabled=\{splitBusy\|\|\(splitMode&&\(dataLoading\|\|splitActivityChanged\|\|form\.date>localToday\)\)\}/);
 assert.match(app,/durableActivitySplitStorage\(owner,localStorage,sessionStorage\)/);
 assert.match(app,/activeCloudReadRef\.current!==null/);
 assert.match(review,/c\.record\.source==="activity-split"\?<button[^>]*[\s\S]*?onEditSplit\(c\.record\)/);
 assert.match(hub,/FinanceReviewInbox records=\{reviewRecords\}/);
 assert.match(hub,/FinanceRecurringBills bills=\{bills\} records=\{records\}/);
});

import {activitySplitDuplicateConflict,checkActivitySplitSafetyCapability,cancelActivitySplitRequestTest} from "../src/financeActivitySplitService.js";
test("PR103 repayment correction folds cash and debt but retains original immutable payment",()=>{
 const bill=wire(entry1,"expense",split({})),pay={activityId,date,from:friend,to:"self",minor:3000,method:"BANK"};
 const original=wire(entry2,"settlement",pay),raw=validateActivitySplitEntries([bill,original],owner,activities);
 const edit=buildActivitySplitCorrection(raw[1],"edit",{...pay,minor:2000,method:"CASH"},date,raw);
 const changed=validateActivitySplitEntries([bill,original,wire(entry3,"correction",edit)],owner,activities);
 assert.equal(projectActivitySplitReadOnly(changed,date).cashDeltaMinor,-18000);
 assert.equal(projectActivitySplitReadOnly(changed,date).personalMinor,10000);
 assert.equal(original.payload.minor,3000);
 const e=effectiveActivitySplitEntries(changed).find(x=>x.id===entry2);
 assert.equal(e.version,2);assert.equal(e.method,"CASH");
 assert.throws(()=>buildActivitySplitCorrection(raw[1],"void",null,date,changed),/changed/);
 const voided=validateActivitySplitEntries([bill,original,wire(entry3,"correction",edit),wire("00000000-0000-4000-8000-000000000014","correction",buildActivitySplitCorrection(e,"void",null,date,changed))],owner,activities);
 assert.equal(projectActivitySplitReadOnly(voided,date).cashDeltaMinor,-20000);
 assert.equal(activitySplitAccountHistory(effectiveActivitySplitEntries(voided),date).length,1);
 const restored=validateActivitySplitEntries([bill,original,...voided.slice(2).map(x=>wire(x.id,x.kind,{activityId:x.activityId,date:x.date,targetId:x.targetId,expectedVersion:x.expectedVersion,action:x.action,replacement:x.replacement})),wire("00000000-0000-4000-8000-000000000015","correction",buildActivitySplitCorrection(effectiveActivitySplitEntries(voided).find(x=>x.id===entry2),"restore",null,date,voided))],owner,activities);
 assert.equal(projectActivitySplitReadOnly(restored,date).cashDeltaMinor,-18000);
 assert.throws(()=>validateActivitySplitEntries([bill,original,wire(entry3,"correction",{...edit,replacement:split({})})],owner,activities),/kind mismatch/);
});
test("PR103 server duplicate confirmation is bound to a valid conflict snapshot",()=>{
 const msg="Possible duplicate split or repayment; confirm current matching entries";
 assert.deepEqual(activitySplitDuplicateConflict({code:"P0001",message:msg,details:JSON.stringify([{id:entry1,version:2}])}),[{id:entry1,version:2}]);
 assert.equal(activitySplitDuplicateConflict({code:"P0001",message:msg,details:'[{"id":"bad","version":1}]'}),null);
 assert.equal(activitySplitDuplicateConflict({code:"P0001",message:"other",details:"[]"}),null);
});
test("PR103 old TEST server has no capability and cancelled request is verified before clearing",async()=>{
 const target=(await import("../src/financeSupabaseTarget.js")).FINANCE_TEST_PROJECT_URL;
 const storage=testStorage(),payload=split({}),id=await prepareActivitySplitRequest(owner,"expense",payload,storage,webcrypto);
 const pending=JSON.parse(storage.getItem("mh-activity-split-pending:"+owner));
 let response={data:null,error:{code:"PGRST202"}};
 const client={supabaseUrl:target,auth:{getSession:async()=>({data:{session:{user:{id:owner},access_token:"synthetic-token"}}}),getUser:async()=>({data:{user:{id:owner}}})},rpc:()=>({setHeader:async()=>response})};
 assert.equal(await checkActivitySplitSafetyCapability(client,owner),false);
 response={data:true,error:null};assert.equal(await checkActivitySplitSafetyCapability(client,owner),true);
 response={data:{id,status:"cancelled"},error:null};
 assert.deepEqual(await cancelActivitySplitRequestTest(client,{ownerId:owner,activities,pending,cryptoProvider:webcrypto}),{id,status:"cancelled"});
 response={data:{id,status:"committed",receipt:wire(id,"expense",payload)},error:null};
 assert.equal((await cancelActivitySplitRequestTest(client,{ownerId:owner,activities,pending,cryptoProvider:webcrypto})).status,"committed");
 response={data:{id,status:"committed",receipt:wire(id,"expense",{...payload,note:"other"})},error:null};
 await assert.rejects(()=>cancelActivitySplitRequestTest(client,{ownerId:owner,activities,pending,cryptoProvider:webcrypto}),/differs/);
 assert.equal(JSON.parse(storage.getItem("mh-activity-split-pending:"+owner)).id,id);
});

import {actualActivitySplitCashMinor,splitPercentEvidence} from "../src/financeActivitySplit.js";
test("PR103 confirmed FX debit leaves reference expense and friend debt locked; resetting is explicit",()=>{
 const b=split({currency:"CNY",amount:"200",mode:"percent",values:{self:"70",[friend]:"30"},quote:{currency:"CNY",requestedDate:date,date,rate:"0.6",source:"frankfurter-v2"}});
 const bill={...b,percentBps:splitPercentEvidence(b,{self:"70",[friend]:"30"})};
 const original=wire(entry1,"expense",bill),raw=validateActivitySplitEntries([original],owner,activities);
 const correction=wire(entry2,"correction",buildActivitySplitCorrection(raw[0],"edit",{...bill,actualCashMinor:12500},date,raw));
 const entries=validateActivitySplitEntries([original,correction],owner,activities);
 const e=effectiveActivitySplitEntries(entries)[0];
 assert.equal(actualActivitySplitCashMinor(e),12500);
 assert.equal(projectActivitySplitReadOnly(entries,date).cashDeltaMinor,-12500);
 assert.equal(projectActivitySplitReadOnly(entries,date).personalMinor,8400);
 assert.deepEqual(activitySplitPositions([e]).payments,activitySplitPositions([bill]).payments);
 const reset=wire(entry3,"correction",buildActivitySplitCorrection(e,"edit",bill,date,entries));
 assert.equal(projectActivitySplitReadOnly(validateActivitySplitEntries([original,correction,reset],owner,activities),date).cashDeltaMinor,-12000);
 assert.throws(()=>verifyActivitySplitEntry(wire(entry1,"expense",{...bill,percentBps:{self:6000,[friend]:4000}}),owner,activities),/rounding/);
 assert.equal(original.payload.actualCashMinor,undefined);
});
test("PR103 voided settlement exports safely in separate trash sheet",()=>{
 const b=wire(entry1,"expense",split({})),p=wire(entry2,"settlement",{activityId,date,from:friend,to:"self",minor:3000,method:"BANK"});
 const raw=validateActivitySplitEntries([b,p],owner,activities);
 const c=wire(entry3,"correction",buildActivitySplitCorrection(raw[1],"void",null,date,raw));
 const entries=validateActivitySplitEntries([b,p,c],owner,activities);
 const {workbook,stats}=buildFinanceWorkbook({records:[],splitEntries:entries,includeRecycleBin:true,exportedOn:date});
 assert.ok(workbook.Sheets["Activity Payment Trash"]);verifyFinanceWorkbook(workbook,stats);
});

import {activitySplitRequestHash,withActivitySplitRequestLock,probeActivitySplitSafetyCapability,readPendingActivitySplit} from "../src/financeActivitySplitService.js";
import {preserveOriginalSplitMethod,activitySplitPositionsOnDate} from "../src/financeActivitySplit.js";
test("B01: acknowledged immutable receipt retains pending ID until same draft is safely retried",async()=>{
 const storage=testStorage(),p=split({}),id=await prepareActivitySplitRequest(owner,"expense",p,storage,webcrypto);
 const marker=readPendingActivitySplit(owner,storage);
 const receipt=verifyActivitySplitEntry(wire(id,"expense",p),owner,activities);
 assert.equal(await activitySplitPendingMatches(owner,receipt,marker,webcrypto),true);
 assert.equal(await activitySplitRequestHash(owner,"expense",p,webcrypto),marker.hash);
 assert.equal(await prepareActivitySplitRequest(owner,"expense",p,storage,webcrypto),id);
 await assert.rejects(()=>prepareActivitySplitRequest(owner,"expense",{...p,note:"new draft"},storage,webcrypto),/unconfirmed/);
 assert.equal(readPendingActivitySplit(owner,storage).id,id);
 const app=readFileSync(new URL("../src/App.jsx",import.meta.url),"utf8");
 const recovery=app.slice(app.indexOf("// Read only here: marker migration"),app.indexOf("return snapshot;",app.indexOf("// Read only here: marker migration")));
 assert.doesNotMatch(recovery,/confirmActivitySplitRequest\(/);
 assert.match(app,/This will NOT save the current draft/);
});
test("B03: origin-wide exclusive request lock rejects a second tab without queueing a stale click",async()=>{
 let held=false,release;const locks={request:async(name,opts,cb)=>{
  assert.equal(name,"mh-finance-split:"+owner);assert.deepEqual(opts,{mode:"exclusive",ifAvailable:true});
  if(held)return cb(null);held=true;try{return await cb({name});}finally{held=false;}
 }};
 const first=withActivitySplitRequestLock(owner,locks,()=>new Promise(r=>release=r));
 await assert.rejects(()=>withActivitySplitRequestLock(owner,locks,()=>{throw Error("must not execute");}),/Another tab/);
 release(1);assert.equal(await first,1);
 assert.equal(await withActivitySplitRequestLock(owner,locks,()=>2),2);
 await assert.rejects(()=>withActivitySplitRequestLock(owner,null,()=>3),/unavailable/);
 const broken=testStorage();broken.setItem("mh-activity-split-pending:"+owner,"not-json");
 assert.throws(()=>readPendingActivitySplit(owner,broken));
});
test("B04: metadata-only edit preserves original method; changing shares or explicitly choosing a method does not",()=>{
 const original=split({mode:"percent",values:{self:"70",[friend]:"30"}});
 const exact={...original,mode:"amount",note:"updated"};
 assert.equal(preserveOriginalSplitMethod(original,exact,true).mode,"percent");
 assert.equal(preserveOriginalSplitMethod(original,exact,false).mode,"amount");
 assert.equal(preserveOriginalSplitMethod(original,{...exact,shares:exact.shares.map((p,i)=>({...p,foreignMinor:p.foreignMinor+(i?1:-1)}))},true).mode,"amount");
});
test("B05: earlier repayment suggestions exclude later expenses and repayments",()=>{
 const old=split({date:"2026-12-01"}),later=split({date:"2026-12-03"});
 const pay={activityId,date:"2026-12-04",from:friend,to:"self",minor:5000,method:"BANK"};
 assert.equal(activitySplitPositionsOnDate([old,later],[pay],"2026-12-01").payments[0].minor,10000);
 assert.equal(activitySplitPositionsOnDate([old,later],[pay],"2026-12-04").payments[0].minor,15000);
 assert.equal(activitySplitPositionsOnDate([old,later],[pay],"2026-11-30").payments.length,0);
});
test("B06: recycle-bin deep link focuses matching voided bill rather than editing or auto-restoring",()=>{
 const ui=readFileSync(new URL("../src/FinanceActivitySplitHistory.jsx",import.meta.url),"utf8");
 assert.match(ui,/if\(b\?\.voided\)\{setEditing\(null\);setTrashTarget\(\{id:b.id\}\);\}/);
 assert.match(ui,/trashTargetRef\.current\?\.scrollIntoView/);
 const panel=readFileSync(new URL("../src/FinanceActivityPanel.jsx",import.meta.url),"utf8");
 assert.match(panel,/if\(!activityOpenRequest\|\|disabled\)return/);
 assert.match(panel,/\[activityOpenRequest,disabled,openSplitRequest\?\.activityId\]/);
 assert.match(ui,/ref=\{trashTarget\?\.id===b.id\?trashTargetRef:null\}/);
});
test("B07/B10: capability probe distinguishes old server, temporary failure, and subsequent success",async()=>{
 const target=(await import("../src/financeSupabaseTarget.js")).FINANCE_TEST_PROJECT_URL;
 let response={error:{code:"PGRST202",message:"Could not find finance_split_safety_capability"}};
 const client={supabaseUrl:target,auth:{getSession:async()=>({data:{session:{user:{id:owner},access_token:"synthetic"}}}),getUser:async()=>({data:{user:{id:owner}}})},rpc:()=>({setHeader:async()=>response})};
 assert.equal(await probeActivitySplitSafetyCapability(client,owner),"legacy");
 response={error:{code:"503",message:"temporary failure"}};assert.equal(await probeActivitySplitSafetyCapability(client,owner),"unknown");
 response={data:true,error:null};assert.equal(await probeActivitySplitSafetyCapability(client,owner),"ready");
 const app=readFileSync(new URL("../src/App.jsx",import.meta.url),"utf8");
 assert.match(app,/protocol==="unknown"\|\|\(isProductionEnvironment\|\|splitSafetyEnabled\)&&protocol!=="ready"/);
 assert.match(app,/window.addEventListener\("online",refresh\)/);
});

import {buildActivityWorkbook} from "../src/financeActivityExcel.js";
test("Activity-only Excel roundtrip exports personal spending, original FX, repayment and net settlement without unrelated data",()=>{
 const activity={...activities[0],title:"四川旅游",startedOn:date,budget:500};
 const otherActivityId="00000000-0000-4000-8000-000000000041";
 const a=wire(entry1,"expense",split({amount:"200",note:"火锅"}));
 const b=wire(entry2,"expense",split({currency:"CNY",amount:"300",note:"酒店",payerId:friend,method:null,quote:{currency:"CNY",requestedDate:date,date,rate:"0.62",source:"frankfurter-v2"}}));
 const c=wire(entry3,"settlement",{activityId,date,from:friend,to:"self",minor:500,method:"BANK"});
 const entries=validateActivitySplitEntries([a,b,c],owner,activities);
 const otherEntry={...entries[0],id:"00000000-0000-4000-8000-000000000042",activityId:otherActivityId,note:"OTHER-ACTIVITY-SECRET",shares:[entries[0].shares[0],{...entries[0].shares[1],name:"OTHER-FRIEND-SECRET"}]};
 const records=[{id:1,type:"expense",amount:10,date,category:"饮食",method:"BANK",note:"普通消费"},{id:2,type:"expense",amount:999,date,category:"Private",method:"CASH",note:"PRIVATE-EXPENSE"},{id:3,type:"income",amount:5000,date,category:"Salary",method:"BANK",note:"PRIVATE-SALARY"},{id:4,type:"expense",amount:123,date,category:"Private",method:"CASH",note:"OTHER-LINKED-EXPENSE"}];
 const links=[{recordId:"1",activityId,removedAt:null},{recordId:"4",activityId:otherActivityId,removedAt:null}];
 const original=structuredClone({records,links,entries});
 const {bytes,stats}=buildActivityWorkbook({activity,records,links,splitEntries:[...entries,otherEntry],exportedOn:date});
 const wb=XLSX.read(bytes,{type:"array"});
 assert.equal(stats.sheets,9);assert.equal(stats.ordinary,1);assert.equal(stats.bills,2);assert.equal(stats.payments,1);
 assert.equal(stats.personalExpense,203);
 const rows=name=>XLSX.utils.sheet_to_json(wb.Sheets[name],{header:1,raw:true,defval:""});
 const summary=Object.fromEntries(rows("Activity Summary").slice(1));
 assert.equal(summary["Total personal expenses RM"],203);
 assert.equal(summary["Shared bills total RM"],386);
 assert.equal(summary["Actual cash change RM (through export date)"],-205);
 assert.equal(summary["Remaining personal budget RM"],297);
 assert.equal(rows("Personal Expenses").length,4);
 assert.equal(rows("Split Bills")[2][6],"CNY");assert.equal(rows("Split Bills")[2][7],"300.00");
 assert.equal(rows("Split Shares").length,5);
 assert.deepEqual(rows("Net Settlement").slice(1),[["Friend","Me",2]]);
 const serialized=JSON.stringify(wb.SheetNames.map(rows));
 for(const secret of ["PRIVATE-EXPENSE","PRIVATE-SALARY","OTHER-LINKED-EXPENSE","OTHER-ACTIVITY-SECRET","OTHER-FRIEND-SECRET"])assert.ok(!serialized.includes(secret));
 assert.deepEqual({records,links,entries},original);
 const zh=buildActivityWorkbook({activity,records,links,splitEntries:entries,exportedOn:date,language:"zh"});
 assert.ok(XLSX.read(zh.bytes,{type:"array"}).Sheets["最终结算"]);
});
test("Activity Excel can export an empty activity and excludes voided bills while retaining actual repayments",()=>{
 const activity={...activities[0],title:"Empty",startedOn:date,budget:null};
 const empty=buildActivityWorkbook({activity,records:[],links:[],exportedOn:date});
 assert.equal(empty.stats.personalExpense,0);assert.equal(empty.stats.bills,0);
 const raw=[wire(entry1,"expense",split({})),wire(entry2,"settlement",{activityId,date,from:friend,to:"self",minor:10000,method:"BANK"})];
 const entries=validateActivitySplitEntries(raw,owner,activities);
 const corrected=validateActivitySplitEntries([...raw,wire(entry3,"correction",buildActivitySplitCorrection(entries[0],"void",null,date,entries))],owner,activities);
 const result=buildActivityWorkbook({activity,records:[],links:[],splitEntries:corrected,exportedOn:date});
 const wb=XLSX.read(result.bytes,{type:"array"});
 assert.equal(result.stats.bills,0);assert.equal(result.stats.payments,1);assert.equal(result.stats.personalExpense,0);
 assert.deepEqual(XLSX.utils.sheet_to_json(wb.Sheets["Net Settlement"],{header:1}).slice(1),[["Me","Friend",100]]);
 assert.throws(()=>buildActivityWorkbook({activity:{...activity,deletedAt:date},records:[],links:[],exportedOn:date}),/visible Activity/);
});

test("C07: Activity Excel actual confirmed bank debit agrees with summary, keeps reference and excludes voided repayments",()=>{
 const b=split({currency:"CNY",amount:"200",quote:{currency:"CNY",requestedDate:date,date,rate:"0.6",source:"frankfurter-v2"}});
 const original=wire(entry1,"expense",b);
 const p=wire(entry2,"settlement",{activityId,date,from:friend,to:"self",minor:1000,method:"BANK"});
 const raw=validateActivitySplitEntries([original,p],owner,activities);
 const edit=wire(entry3,"correction",buildActivitySplitCorrection(raw[0],"edit",{...b,actualCashMinor:12500},date,raw));
 const voided=wire("00000000-0000-4000-8000-000000000014","correction",buildActivitySplitCorrection(raw[1],"void",null,date,raw));
 const entries=validateActivitySplitEntries([original,p,edit,voided],owner,activities);
 const activity={...activities[0],startedOn:date,budget:500};
 const {bytes,stats}=buildActivityWorkbook({activity,records:[],links:[],splitEntries:entries,exportedOn:date});
 const wb=XLSX.read(bytes,{type:"array"}),rows=name=>XLSX.utils.sheet_to_json(wb.Sheets[name],{header:1,raw:true,defval:""});
 assert.equal(stats.payments,0);assert.equal(stats.personalExpense,60);
 assert.equal(Object.fromEntries(rows("Activity Summary").slice(1))["Actual cash change RM (through export date)"],-125);
 assert.equal(rows("Split Bills")[1][13],125);assert.equal(rows("Split Bills")[1][15],120);assert.equal(rows("Split Bills")[1][16],"Yes");
});

import {calculateActivitySplitWithHistory,percentEditHistory} from "../src/financeActivitySplit.js";
test("C04: old rounded percentages show slider without changing exact historical shares",()=>{
 const input={activityId,date,currency:"MYR",amount:"1000.03",category:"Food",note:"original",payerId:"self",method:"BANK",participants:[{id:"self",name:"Me"},{id:friend,name:"Friend"},{id:other,name:"Other"}],mode:"amount",values:{self:"333.34",[friend]:"333.34",[other]:"333.35"}};
 const bill={...calculateActivitySplit(input),mode:"percent"},history=percentEditHistory(bill);
 const draft={...input,mode:"percent",values:history.sliderValues,note:"updated"};
 const original=calculateActivitySplitWithHistory(draft,history,true);
 assert.deepEqual(original.shares,bill.shares);assert.equal(original.mode,"percent");assert.equal(original.percentBps,undefined);
 const changed=calculateActivitySplitWithHistory({...draft,values:{self:"50",[friend]:"30",[other]:"20"}},null,true);
 assert.equal(changed.percentBps.self,5000);assert.notDeepEqual(changed.shares,bill.shares);
 const newBill=calculateActivitySplitWithHistory({...draft,values:{self:"50",[friend]:"30",[other]:"20"}},null,true);
 const next=calculateActivitySplitWithHistory({...draft,values:percentEditHistory(newBill).sliderValues},percentEditHistory(newBill),true);
 assert.deepEqual(next.percentBps,newBill.percentBps);
});
test("C03/C05/C06/C08: save state and display routes remain separate from money writers",()=>{
 const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
 const app=read("App.jsx"),heat=read("FinanceHeatmapDayDetails.jsx"),trend=read("FinanceExpandedTrendOverlay.jsx");
 assert.match(app,/inert=\{recordSaving\} aria-busy=\{recordSaving\}/);
 assert.match(app,/if\(splitPendingRef.current\|\|recordCreationPendingRef.current\)return false/);
 assert.match(app,/event.kind==="split-adjustment"\|\|event.kind==="split-settlement"\?"splitDelta":"claimDelta"/);
 assert.match(trend,/Split cash adjustment/);assert.match(heat,/item.personalSen-item.actualDebitSen/);
 assert.match(read("FinanceExcelExportPanel.jsx"),/stats.splitBills\+" split bills/);
 assert.match(read("FinanceActivityPanel.jsx"),/!splitEnabled&&selected.status!=="finished"/);
});

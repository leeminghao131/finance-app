import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {v3LegacyRange,calculateV3Entry,compareV3Months,buildV3Wrapped,simulateV3PersonalScenario} from "../src/financeV3LegacyParity.js";
import {discoverSpendingPatterns} from "../src/financeSpendingPatterns.js";
import {validateV3OpeningBalances,saveV3OnlineSetting} from "../src/financeV3OnlineTools.js";
import {buildV3LegacyOperation,verifyV3LegacyReceipt,originalV3EntityState,validateV3LegacyOperation,verifyV3LegacyHistory,checkV3OrdinaryFxCapability} from "../src/financeV3LegacyService.js";
import {makeFxSnapshot} from "../src/financeFx.js";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";

const owner="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",today="2026-12-07";
const entry=(id,date,kind,minor,sourceType="record",category="Food")=>({key:sourceType+":"+id,sourceId:id,sourceType,ownerId:owner,date,kind,minor,category,note:"synthetic",method:"BANK",activityId:null});
const personalEntries=[entry("1","2026-11-01","expense",2000),entry("2","2026-12-01","income",50000),entry("s","2026-12-02","expense",15000,"split"),entry("r","2026-12-03","expense",-3000,"refund")];
function context(){
 const snapshot={authoritySchema:1,ownerId:owner,asOfDate:today,legacy:{activities:[],monthRows:[{month:"2026-12",category_budgets:{Food:"200.00"}}],settingsRow:{custom_options:{expenseCategories:["Food"]}}},splits:[]};
 return {snapshot,model:{ownerId:owner,asOfDate:today,personalEntries,splitTransactions:[],wallet:{events:[]}},cash:[]};
}
test("Legacy parity 08 calculator fills RM and sen without factor-100 mistakes",()=>{
 assert.equal(calculateV3Entry("100"),10000);
 assert.equal(calculateV3Entry("3.50+12.90+2×5.40"),2720);
 assert.equal(calculateV3Entry("(20+4.55)÷1"),2455);
 assert.throws(()=>calculateV3Entry("1÷0"));
 assert.throws(()=>calculateV3Entry("1;2"));
 assert.throws(()=>calculateV3Entry("-1"));
});
test("Legacy parity 09 date presets use inclusive Malaysia calendar days",()=>{
 assert.deepEqual(v3LegacyRange("recent3",{today}),{first:"2026-12-05",last:today});
 assert.deepEqual(v3LegacyRange("recent7",{today}),{first:"2026-12-01",last:today});
 assert.deepEqual(v3LegacyRange("recent30",{today}),{first:"2026-11-08",last:today});
 assert.deepEqual(v3LegacyRange("month",{today,month:"2026-11"}),{first:"2026-11-01",last:"2026-11-30"});
 assert.deepEqual(v3LegacyRange("year",{today,year:"2026"}),{first:"2026-01-01",last:today});
 assert.deepEqual(v3LegacyRange("all",{today}),{all:true,last:today});
});
test("Legacy parity 10 comparison includes personal split and negative refund, not merchant advance",()=>{
 const ctx=context(),before=JSON.stringify(ctx.model.personalEntries);
 const result=compareV3Months(ctx,"2026-11","2026-12");
 assert.equal(result.first.expense,20);assert.equal(result.second.expense,120);
 assert.equal(result.second.income,500);assert.equal(result.second.net,380);
 assert.equal(result.changes.expense,100);
 assert.deepEqual(result.categories,[{category:"Food",first:20,second:120,change:100}]);
 assert.equal(JSON.stringify(ctx.model.personalEntries),before);
});
test("Legacy parity 11 radar counts genuine typed purchases, not refund or adjustment rows",()=>{
 const entries=[entry("one","2026-12-01","expense",10000,"split"),entry("two","2026-12-02","expense",1000,"wallet"),entry("three","2026-12-03","expense",-1000,"refund"),entry("four","2026-12-04","expense",3000,"fx-confirmation")];
 const r=discoverSpendingPatterns(entries,{asOfDate:today,typedPersonalEntries:true});
 assert.equal(r.analyzed,2);assert.equal(r.status,"insufficient");
});
test("Legacy parity 12 Wrapped net personal spending and budget reconcile after refunds",()=>{
 const ctx=context();
 const r=buildV3Wrapped(ctx,{mode:"monthly",month:"2026-12",quarterStart:"2026-12",year:"2026"});
 assert.equal(r.current.expense,120);assert.equal(r.current.income,500);
 assert.equal(r.previous.expense,20);assert.equal(r.budget.spent,120);assert.equal(r.budget.remaining,80);
 assert.equal(r.current.largest.length,1);assert.equal(r.current.largest[0].amount,150);
 assert.equal(r.current.methods.length,0,"friend payment must not be attributed to an invented MYR account");
});
test("Legacy parity 16 opening balance validates negative amounts and retains account names",()=>{
 assert.deepEqual(validateV3OpeningBalances({BANK:"-25.10",CASH:"150.00"}),{BANK:-25.1,CASH:150});
 assert.throws(()=>validateV3OpeningBalances({BANK:"2.555"}));
});
test("Legacy parity 16 rejects stale opening balance baseline before any database write",async()=>{
 let writes=0;
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,from(){writes++;throw Error("must not write");}};
 const snapshot={authoritySchema:1,ownerId:owner,legacy:{settingsRow:{version:2,opening_balances:{BANK:500}}}};
 await assert.rejects(saveV3OnlineSetting({client,ownerId:owner,snapshot,column:"opening_balances",value:{BANK:300},baseline:JSON.stringify({BANK:100}),guard:()=>true}),/Settings changed/);
 assert.equal(writes,0);
});
test("Legacy parity 08-16 restored paths use V3 data and original controls, never old writers",()=>{
 const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
 const app=read("FinanceV3Dashboard.jsx"),work=read("FinanceV3Workspace.jsx"),original=read("FinanceV3OriginalTransactions.jsx");
 assert.match(app,/FinanceInsightsDock userId=\{snapshot\.ownerId\} customSlots=\{slots\}/);
 assert.match(app,/FinanceV3AnalyticsPanel ctx=\{d\.ctx\}[^>]+calendarOnly/);
 assert.match(app,/mh-cosmic-panel/);
 assert.match(work,/compareMonths=\{\(a,b\)=>compareV3Months/);
 assert.match(work,/typedPersonalEntries/);
 assert.match(work,/saveOnlineSetting\("opening_balances"/);
 assert.match(original,/amountMode==="cents"\?String\(n\):draftMinorText\(n\)/);
});

test("Legacy simulator uses personal spending after refunds and confirmed MYR starting balance",()=>{
 const ctx=context();ctx.model.totalBalanceMinor=100000;
 const r=simulateV3PersonalScenario(ctx,{months:3,incomeDelta:"100",spendingDelta:"-50"});
 assert.equal(r.startingBalance,1000);assert.equal(r.historicIncome,166.67);assert.equal(r.historicExpense,46.67);
 assert.equal(r.baseline[3].balance,1360);assert.equal(r.scenario[3].balance,1810);
 assert.equal(r.finalDifference,450);
});
test("Original two-column dashboard is wired to V3 encrypted entry paths",()=>{
 const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
 assert.match(read("FinanceV3Dashboard.jsx"),/lg:grid-cols-\[380px_minmax\(0,1fr\)\]/);
 assert.match(read("FinanceV3Workspace.jsx"),/inlineEntry=.*OriginalEditor/);
 assert.match(read("FinanceV3Dashboard.jsx"),/simulate=\{scenarioReport\}/);
});

const fxOp="11111111-1111-4111-8111-111111111111";
const fxDraft={type:"expense",amount:"",category:"Food",method:"BANK",note:"synthetic",date:today};
const refQuote={currency:"CNY",requestedDate:today,date:today,rate:"0.6",source:"frankfurter-v2"};
const quote=(amount,rate="0.6")=>makeFxSnapshot({currency:"CNY",foreignAmount:amount,recordDate:today,quote:{...refQuote,rate}});
function fxContext(row=null){return {authoritySchema:1,legacyOperationAuthority:1,ownerId:owner,asOfDate:today,legacyOperations:[],legacy:{records:row?[row]:[],deletedRecords:[],transfers:[],deletedTransfers:[],activities:[],activityLinks:[]}};}
test("06: foreign create freezes the exact MYR equivalent and full reference proof, no cents reinterpretation",()=>{
 const cmd=buildV3LegacyOperation({snapshot:fxContext(),kind:"record.create",operationId:fxOp,draft:fxDraft,fxSnapshot:quote("100.00"),amountMode:"cents",activitySelection:{mode:"exclude"}});
 assert.equal(cmd.value.amountMinor,6000);assert.equal(cmd.value.fx.foreignAmount,"100");
 const row={...fxDraft,...quote("100.00"),id:"12",version:1};
 const receipt={status:"committed",ownerId:owner,operationId:fxOp,payload:cmd,result:{before:null,after:originalV3EntityState("record",row),activityId:null,linkId:null,fxBefore:null,fxAfter:cmd.value.fx}};
 assert.equal(verifyV3LegacyReceipt(cmd,receipt,owner).result.after.value.amountMinor,6000);
 assert.throws(()=>validateV3LegacyOperation({...cmd,value:{...cmd.value,amountMinor:600}},owner),/disagrees/);
 assert.throws(()=>verifyV3LegacyReceipt(cmd,{...receipt,result:{...receipt.result,fxAfter:{...cmd.value.fx,rate:"0.7"}}},owner));
 assert.equal(verifyV3LegacyHistory([receipt],{ownerId:owner,legacy:fxContext(row).legacy}).length,1);
 assert.throws(()=>verifyV3LegacyHistory([receipt],{ownerId:owner,legacy:fxContext({...row,fx_amount:"120",fx_rate:"0.5"}).legacy}),/disagrees/);
});
test("07: foreign edit keeps original row ID, locked rate and expected revision",()=>{
 const row={...fxDraft,...quote("100"),id:"12",version:8};
 const input={snapshot:fxContext(row),kind:"record.edit",operationId:fxOp,entityId:"12",draft:fxDraft};
 const cmd=buildV3LegacyOperation({...input,fxSnapshot:quote("120")});
 assert.equal(cmd.expectedVersion,8);assert.equal(cmd.entityId,"12");assert.equal(cmd.value.amountMinor,7200);
 assert.throws(()=>buildV3LegacyOperation({...input,fxSnapshot:quote("120","0.7")}),/locked reference rate/);
 assert.throws(()=>buildV3LegacyOperation({...input,draft:{...fxDraft,amount:"72"}}),/dedicated editor/);
});
test("06/07: capability is false on old server, other owner or non-test target",async()=>{
 let calls=0;const make=(url,who,data,error=null)=>({supabaseUrl:url,auth:{getUser:async()=>({data:{user:{id:who}}})},rpc:async()=>{calls++;return {data,error};}});
 assert.equal(await checkV3OrdinaryFxCapability(make(FINANCE_TEST_PROJECT_URL,owner,true),owner),true);
 assert.equal(await checkV3OrdinaryFxCapability(make(FINANCE_TEST_PROJECT_URL,owner,null,{message:"not found"}),owner),false);
 assert.equal(await checkV3OrdinaryFxCapability(make(FINANCE_TEST_PROJECT_URL,"other",true),owner),false);
 assert.equal(await checkV3OrdinaryFxCapability(make("https://example.com",owner,true),owner),false);
 assert.equal(calls,2);
});

test("Restored tools keep old call paths, typed callback invalidation, and safe empty Wrapped report",()=>{
 const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
 const radar=read("FinanceSpendingRadar.jsx"),wrapped=read("FinanceWrapped.jsx"),scenario=read("FinanceScenarioSimulator.jsx");
 assert.match(radar,/typedPersonalEntries\?discoverSpendingPatterns\(records,\{asOfDate,baselineMonths,typedPersonalEntries:true\}\):discoverSpendingPatterns\(records,\{asOfDate,baselineMonths\}\)/);
 assert.match(wrapped,/const slides=useMemo\(\(\)=>cur&&/);
 assert.match(wrapped,/\]\)\|\|\[\],\[activitySlides,cur,mode,w,zh,hideNotes,hideAmounts,display,buildReport\]/);
 assert.match(wrapped,/w&&slides.length>0&&/);
 assert.match(wrapped,/slides\[slide\]\?slides\[slide\]\.body:slides\[slides.length-1\]\?\.body/);
 assert.match(scenario,/\[saved,records,totalBalance,asOfDate,simulate\]/);
});

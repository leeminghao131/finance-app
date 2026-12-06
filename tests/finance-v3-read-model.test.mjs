import test from "node:test";
import assert from "node:assert/strict";
import {previewV3Split} from "../src/financeV3SplitCore.js";
import {projectV3Splits} from "../src/financeV3LedgerProjection.js";
import {buildV3ReadModel,summarizeV3PersonalEntries} from "../src/financeV3ReadModel.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),friend=uid(2),activityId=uid(3),asOfDate="2026-12-06",date="2026-12-01";
function split(n,selfPays=true,selfShare=6000,day=date){
 const payload={ownerId,splitId:uid(n*10+1),selfId:"self",currency:"MYR",date:day,category:"饮食",note:"Synthetic",totalMinor:20000,participantIds:["self",friend],rule:{mode:"custom",allocations:[{participantId:"self",minor:selfShare},{participantId:friend,minor:20000-selfShare}]},payments:[{id:uid(n*10+3),payerId:selfPays?"self":friend,minor:20000,methodId:selfPays?"BANK":null}],funding:[{paymentId:uid(n*10+3),participantId:"self",minor:selfShare},{paymentId:uid(n*10+3),participantId:friend,minor:20000-selfShare}].filter(x=>x.minor)};
 return {sourceType:"split",ownerId,id:payload.splitId,operationId:uid(n*10+2),date:day,version:1,payload,computed:previewV3Split(payload)};
}
function fixture(splits=[]){
 return {snapshot:{ownerId,asOfDate,splits,debtEvents:[],legacy:{
 records:[{id:1,type:"income",amount:500,method:"BANK",category:"Salary",date},{id:2,type:"expense",amount:50,method:"BANK",category:"饮食",date},{id:3,type:"expense",amount:999,method:"BANK",category:"饮食",date:"2026-12-07"}],
 deletedRecords:[{id:4,type:"expense",amount:300,method:"BANK",date,deleted_at:"2026-12-02T00:00:00Z"}],
 transfers:[{id:1,fromMethod:"BANK",toMethod:"TNG",amount:100,date}],
 deletedTransfers:[],activities:[{id:activityId,userId:ownerId,status:"finished"}],activityLinks:[{id:uid(6),userId:ownerId,activityId,recordId:"2",removedAt:null,version:1}],claims:[{id:uid(7),user_id:ownerId,amount:80,method:"BANK",paid_on:date}],repayments:[{id:uid(8),user_id:ownerId,claim_id:uid(7),amount:30,method:"TNG",received_on:"2026-12-03"}],monthRows:[],settingsRow:null}},
 ownerId,asOfDate,accountMethods:["BANK","TNG"],openingBalances:{BANK:1000},readRevisions:{}};
}
function settlement(d,minor,sequence=1){
 return {id:uid(100+sequence),operationId:uid(200+sequence),sequence,ownerId,contactId:d.contactId,date:"2026-12-05",currency:"MYR",kind:"settlement",direction:d.direction,method:"BANK",cashMinor:d.direction==="receivable"?minor:-minor,allocations:[{debtKey:d.key,minor,expectedVersion:1}]};
}
test("V3 unified totals preserve old cash and consumption with no splits",()=>{
 const f=fixture(),before=JSON.stringify(f),r=buildV3ReadModel(f);
 assert.equal(r.personal.incomeMinor,50000);assert.equal(r.personal.expenseMinor,5000);
 assert.equal(r.totalBalanceMinor,140000);assert.equal(r.claimCashMinor,-5000);
 assert.equal(r.accounts.find(a=>a.method==="BANK").balance,1270);
 assert.equal(r.accounts.find(a=>a.method==="TNG").balance,130);
 assert.equal(JSON.stringify(f),before);
 assert.equal(summarizeV3PersonalEntries(r.personalEntries,{ownerId,first:date,last:asOfDate,activityId}).expenseMinor,5000);
});
test("V3 unified balances distinguish personal shares, merchant payment and actual settlement",()=>{
 const f=fixture([split(1),split(2,false)]);
 const p=projectV3Splits(f.snapshot.splits,{ownerId,asOfDate});
 const rec=p.obligations.find(d=>d.direction==="receivable"),pay=p.obligations.find(d=>d.direction==="payable");
 f.snapshot.debtEvents=[settlement(rec,14000),settlement(pay,6000,2)];
 const r=buildV3ReadModel(f);
 assert.equal(r.personal.incomeMinor,50000);
 assert.equal(r.personal.expenseMinor,17000);
 assert.equal(r.merchantCashMinor,-20000);assert.equal(r.settlementCashMinor,8000);
 assert.equal(r.totalBalanceMinor,128000);assert.equal(r.claimCashMinor,-5000);
 assert.equal(r.accounts.find(a=>a.method==="BANK").balance,1150);
 assert.equal(r.accounts.find(a=>a.method==="TNG").balance,130);
 assert.equal(r.debtSummary.netMinor,0);assert.equal(r.notifications.length,0);
 assert.equal(r.personal.categories[0].minor,17000);
 assert.equal(r.splitTransactions.length,2);
 assert.ok(r.personalEntries.filter(x=>x.sourceType==="split").every(x=>!Object.hasOwn(x,"id")));
});
test("V3 zero-share advances retain cash and receivable but no personal expense",()=>{
 const r=buildV3ReadModel(fixture([split(1,true,0),split(2,true,6000,"2026-12-07")]));
 assert.equal(r.personal.expenseMinor,5000);assert.equal(r.totalBalanceMinor,120000);
 assert.equal(r.debtSummary.receivableMinor,20000);assert.equal(r.splitTransactions.length,1);
 assert.equal(r.notifications.length,1);
});
test("V3 read-only model withholds totals for owner mismatch, missing events or unbalanced account cash",()=>{
 const f=fixture();
 assert.throws(()=>buildV3ReadModel({...f,ownerId:uid(999)}),/owner snapshot/);
 assert.throws(()=>buildV3ReadModel({...f,snapshot:{...f.snapshot,debtEvents:undefined}}),/history required/);
 assert.throws(()=>buildV3ReadModel({...f,recordMethod:()=>null}),/cash totals disagree/);
 assert.throws(()=>buildV3ReadModel({...f,snapshot:{...f.snapshot,legacy:{...f.snapshot.legacy,records:[...f.snapshot.legacy.records,f.snapshot.legacy.records[0]]}}}),/Invalid legacy/);
});

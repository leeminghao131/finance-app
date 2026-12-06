import test from "node:test";
import assert from "node:assert/strict";
import {previewV3Split} from "../src/financeV3SplitCore.js";
import {projectV3Splits,summarizeV3Projection,applyV3MerchantCash} from "../src/financeV3LedgerProjection.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const owner=uid(1),friend=uid(2),date="2026-12-05",ctx={ownerId:owner,asOfDate:"2026-12-06"};
function split(n,{selfShare=6000,total=20000,selfPays=true,date:day=date}={}){
 const paymentId=uid(n*10+3);
 const payload={ownerId:owner,splitId:uid(n*10+1),selfId:"self",currency:"MYR",date:day,category:"饮食",note:"Fictional",totalMinor:total,participantIds:["self",friend],rule:{mode:"custom",allocations:[{participantId:"self",minor:selfShare},{participantId:friend,minor:total-selfShare}]},payments:[{id:paymentId,payerId:selfPays?"self":friend,minor:total,methodId:selfPays?"BANK":null}],funding:[{paymentId,participantId:"self",minor:selfShare},{paymentId,participantId:friend,minor:total-selfShare}].filter(x=>x.minor)};
 return {sourceType:"split",ownerId:owner,id:payload.splitId,operationId:uid(n*10+2),date:day,version:1,payload,computed:previewV3Split(payload)};
}
test("V3 read projection: self pays RM200 / own RM60; friend pays RM200 / own RM60",()=>{
 const rows=[split(1),split(2,{selfPays:false})],before=JSON.stringify(rows);
 const p=projectV3Splits(rows,ctx);
 assert.equal(p.transactions.length,2);assert.equal(p.personalEntries.length,2);assert.equal(p.cashMovements.length,1);assert.equal(p.obligations.length,2);
 assert.deepEqual(summarizeV3Projection(p),{expenseMinor:12000,cashMinor:-20000,receivableMinor:14000,payableMinor:6000,incomeMinor:0});
 assert.ok(p.transactions.every(x=>x.sourceType==="split"&&x.sourceId&&x.key.startsWith("split:")&&!Object.hasOwn(x,"id")));
 assert.equal(JSON.stringify(rows),before);
});
test("V3 read projection: pure advance remains visible even with zero expense, future transactions excluded",()=>{
 const p=projectV3Splits([split(1,{selfShare:0}),split(2,{date:"2026-12-07"})],ctx);
 assert.equal(p.transactions.length,1);assert.equal(p.personalEntries.length,0);assert.equal(p.obligations.length,1);
 assert.deepEqual(summarizeV3Projection(p),{expenseMinor:0,cashMinor:-20000,receivableMinor:20000,payableMinor:0,incomeMinor:0});
 assert.equal(p.transactions[0].billMinor,20000);
});
test("V3 read projection: fail closed for incomplete, cross-owner, duplicate and tampered inputs",()=>{
 const x=split(1);
 for(const rows of [null,[x,x],[{...x,ownerId:uid(9)}],[{...x,computed:{...x.computed,personalExpenseMinor:20000}}],[{...x,sourceType:"record"}]])assert.throws(()=>projectV3Splits(rows,ctx));
});
test("V3 merchant cash adds actual movement only, preserves legacy account fields",()=>{
 const base=[{method:"BANK",openingBalance:1000,income:100,expense:20,balance:1080,claimOut:0,claimIn:0},{method:"TNG",balance:50}];
 const old=JSON.stringify(base);
 const empty=applyV3MerchantCash(base,projectV3Splits([],ctx));
 assert.deepEqual(empty.map(x=>x.balance),[1080,50]);
 const adjusted=applyV3MerchantCash(base,projectV3Splits([split(1),split(2,{selfPays:false})],ctx));
 assert.equal(adjusted[0].balance,880);assert.equal(adjusted[0].expense,20);assert.equal(adjusted[0].splitMerchantOut,200);assert.equal(adjusted[1].balance,50);
 assert.equal(JSON.stringify(base),old);
});

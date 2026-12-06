import test from "node:test";
import assert from "node:assert/strict";
import {previewV3Split} from "../src/financeV3SplitCore.js";
import {readStableV3UnifiedSnapshot,fetchV3UnifiedSnapshotTest} from "../src/financeV3UnifiedSnapshot.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),friend=uid(2),date="2026-12-06";
const legacy=()=>({records:[{id:uid(99),type:"expense",amount:10,method:"BANK",date,version:1}],deletedRecords:[],transfers:[],deletedTransfers:[],monthRows:[],activities:[],activityLinks:[],claims:[],repayments:[],settingsRow:null});
function split(){
 const payload={ownerId,splitId:uid(11),selfId:"self",currency:"MYR",date,category:"饮食",note:"Fictional",totalMinor:20000,participantIds:["self",friend],
 rule:{mode:"custom",allocations:[{participantId:"self",minor:6000},{participantId:friend,minor:14000}]},
 payments:[{id:uid(13),payerId:"self",minor:20000,methodId:"BANK"}],
 funding:[{paymentId:uid(13),participantId:"self",minor:6000},{paymentId:uid(13),participantId:friend,minor:14000}]};
 return {sourceType:"split",ownerId,id:payload.splitId,operationId:uid(12),date,version:1,payload,computed:previewV3Split(payload)};
}
const base=()=>({ownerId,asOfDate:date,verifyOwner:async()=>{},readLegacy:async()=>legacy(),readSplits:async()=>[split()]});
test("unified V3 reads keep legacy and split authorities separate, without double counting",async()=>{
 const old=legacy(),splits=[split()],before=JSON.stringify({old,splits});
 const result=await readStableV3UnifiedSnapshot({...base(),readLegacy:async()=>old,readSplits:async()=>splits});
 assert.deepEqual(result.legacy.records,old.records);
 assert.equal(result.legacy.records.length,1);
 assert.equal(result.projection.transactions[0].sourceType,"split");
 assert.deepEqual(result.splitSummary,{expenseMinor:6000,cashMinor:-20000,receivableMinor:14000,payableMinor:0,incomeMinor:0});
 assert.equal(JSON.stringify({old,splits}),before);
 assert.notEqual(result.legacy,old);
 assert.notEqual(result.splits,splits);
});
test("unified V3 reads retry the entire pair when the split snapshot changes",async()=>{
 let oldReads=0,splitReads=0;
 const result=await readStableV3UnifiedSnapshot({...base(),
 readLegacy:async()=>{oldReads++;return legacy();},
 readSplits:async()=>++splitReads===1?[]:[split()]});
 assert.equal(oldReads,4);assert.equal(splitReads,4);
 assert.equal(result.splitSummary.expenseMinor,6000);
});
test("unified V3 reads detect changed legacy content, not just count or ID",async()=>{
 let reads=0;
 await assert.rejects(readStableV3UnifiedSnapshot({...base(),readLegacy:async()=>{
  const x=legacy();x.records[0].amount=++reads;return x;
 }}),/totals are withheld/);
 assert.equal(reads,4);
});
test("unified V3 reads reject failed or incomplete source; never publish partial totals",async()=>{
 await assert.rejects(readStableV3UnifiedSnapshot({...base(),readSplits:async()=>{throw Error("network failure");}}),/network failure/);
 await assert.rejects(readStableV3UnifiedSnapshot({...base(),readLegacy:async()=>({records:[]})}),/Complete legacy/);
 await assert.rejects(readStableV3UnifiedSnapshot({...base(),readSplits:async()=>[{...split(),ownerId:uid(3)}]}),/Unverified split authority/);
});
test("unified V3 reads reject duplicate split authorities",async()=>{
 const s=split();
 await assert.rejects(readStableV3UnifiedSnapshot({...base(),readSplits:async()=>[s,s]}),/Duplicate split authority/);
});
test("unified V3 reads stop when owner verification fails after either read",async()=>{
 let checks=0;
 await assert.rejects(readStableV3UnifiedSnapshot({...base(),verifyOwner:async()=>{if(++checks===2)throw Error("account changed");}}),/account changed/);
 assert.equal(checks,2);
});
test("unified V3 wrapper fails closed outside TEST without issuing reads",async()=>{
 let called=false;
 const client={supabaseUrl:"https://example.invalid",auth:{getUser:async()=>{called=true;throw Error("must not call");}}};
 await assert.rejects(fetchV3UnifiedSnapshotTest(client,{target:"production",ownerId,asOfDate:date}),/TEST only/);
 assert.equal(called,false);
});

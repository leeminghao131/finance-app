import test from "node:test";
import assert from "node:assert/strict";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";
import {validateV3SavedDebtEvent,loadV3DebtEventsTest,submitV3FrozenDebtEventTest,buildV3DebtEvent} from "../src/financeV3DebtService.js";
import {previewV3Split} from "../src/financeV3SplitCore.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),friend=uid(2),date="2026-12-06",splitId=uid(11);
const payload={ownerId,splitId,selfId:"self",currency:"MYR",date,category:"饮食",note:"Synthetic",totalMinor:20000,participantIds:["self",friend],
 rule:{mode:"custom",allocations:[{participantId:"self",minor:6000},{participantId:friend,minor:14000}]},payments:[{id:uid(12),payerId:"self",minor:20000,methodId:"BANK"}],funding:[{paymentId:uid(12),participantId:"self",minor:6000},{paymentId:uid(12),participantId:friend,minor:14000}]};
const split={sourceType:"split",ownerId,id:splitId,operationId:uid(13),date,version:1,payload,computed:previewV3Split(payload)};
function event(sequence=1){
 return {id:uid(100+sequence),operationId:uid(200+sequence),sequence,ownerId,contactId:friend,date,currency:"MYR",kind:"settlement",direction:"receivable",method:"BANK",cashMinor:5000,allocations:[{debtKey:"split:"+splitId+":debt:"+friend+":receivable",minor:5000,expectedVersion:sequence}],allowCrossActivity:false,reversesEventId:null};
}
const row=e=>({user_id:ownerId,id:e.id,operation_id:e.operationId,sequence:String(e.sequence),event_date:e.date,payload:e,created_at:"2026-12-06T00:00:00.000Z"});
const receipt=e=>({status:"committed",ownerId,id:e.id,operationId:e.operationId,sequence:e.sequence,payload:structuredClone(e)});
const client=(fn,auth=async()=>({data:{user:{id:ownerId}}}))=>({supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:auth},rpc:fn});
const args={target:"test",ownerId};
test("V3 debt transport verifies exact frozen intent and receipt across lost ACK retry",async()=>{
 const e=event();let attempts=0,saved;
 const c=client(async(name,{p_payload})=>{
  assert.equal(name,"finance_v3_append_debt_event");
  if(++attempts===1){saved=structuredClone(p_payload);throw Error("lost ACK");}
  assert.deepEqual(p_payload,saved);return {data:receipt(saved)};
 });
 await assert.rejects(submitV3FrozenDebtEventTest(c,{...args,event:e}),/lost ACK/);
 assert.deepEqual(await submitV3FrozenDebtEventTest(c,{...args,event:e}),receipt(e));
 assert.equal(attempts,2);
});
test("V3 debt transport rejects mutated receipts and wrong-owner or production before network writes",async()=>{
 let writes=0;
 const c=client(async(name,{p_payload})=>{writes++;return {data:{...receipt(p_payload),payload:{...p_payload,cashMinor:1}}};});
 await assert.rejects(submitV3FrozenDebtEventTest(c,{...args,event:event()}),/Unverified/);
 assert.equal(writes,1);
 await assert.rejects(submitV3FrozenDebtEventTest(c,{...args,target:"production",event:event()}),/TEST only/);
 await assert.rejects(submitV3FrozenDebtEventTest(c,{...args,event:{...event(),ownerId:uid(3)}}),/envelope or owner/);
 assert.equal(writes,1);
 let checks=0;
 const switched=client(async(name,{p_payload})=>({data:receipt(p_payload)}),async()=>({data:{user:{id:++checks===1?ownerId:uid(3)}}}));
 await assert.rejects(submitV3FrozenDebtEventTest(switched,{...args,event:event()}),/not authenticated/);
});
test("V3 debt command builds from complete owner snapshot and refuses conflicting versions",()=>{
 const snapshot={ownerId,asOfDate:date,splits:[split],debtEvents:[event()]};
 assert.deepEqual(buildV3DebtEvent({...event(2),sequence:99},{snapshot,ownerId,asOfDate:date}),event(2));
 assert.throws(()=>buildV3DebtEvent({...event(2),allocations:[{...event().allocations[0],expectedVersion:1}]},{snapshot,ownerId,asOfDate:date}),/version conflict/);
 assert.throws(()=>buildV3DebtEvent(event(),{snapshot:{...snapshot,debtEvents:undefined},ownerId,asOfDate:date}),/Complete owner/);
});
test("V3 debt row loader checks duplicated envelope, actual sequence and complete paginated history",async()=>{
 assert.deepEqual(validateV3SavedDebtEvent(row(event()),ownerId),event());
 assert.throws(()=>validateV3SavedDebtEvent({...row(event()),sequence:2},ownerId),/identity mismatch/);
 const c=client(async()=>{throw Error("unexpected write");});
 const makeRead=rows=>({select(fields,options){return {eq(k,v){assert.equal(v,ownerId);if(options?.head)return Promise.resolve({count:rows.length});return {order(){return {range(start,end){return Promise.resolve({data:rows.slice(start,end+1)})}}}};}};}});
 c.from=t=>{assert.equal(t,"finance_v3_debt_events");return makeRead([row(event(2)),row(event(1))]);};
 assert.deepEqual(await loadV3DebtEventsTest(c,args),[event(),event(2)]);
 c.from=()=>makeRead([row(event(2))]);
 await assert.rejects(loadV3DebtEventsTest(c,args),/Incomplete or duplicate/);
});

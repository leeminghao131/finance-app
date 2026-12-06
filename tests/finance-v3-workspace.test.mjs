import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {createV3Workspace} from "../src/financeV3Workspace.js";
import {buildV3SettlementDraft} from "../src/financeV3SettlementDraft.js";
import {buildV3PlanActivity,buildV3ActivityTransition} from "../src/financeV3ActivityService.js";
import {buildV3DebtStateCommand} from "../src/financeV3DebtState.js";
import {previewV3Split} from "../src/financeV3SplitCore.js";
import {projectV3Splits} from "../src/financeV3LedgerProjection.js";
import {replayV3DebtEvents} from "../src/financeV3DebtProjection.js";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),friend=uid(2),other=uid(3),date="2026-12-06",stamp=date+"T00:00:00.000Z",aid=uid(4);
const contact=id=>({id,ownerId,name:id,version:1,createdAt:stamp,updatedAt:stamp,archivedAt:null});
const base={authoritySchema:1,notificationAuthority:1,receiptAuthority:1,ownerId,asOfDate:date,contacts:[contact(friend),contact(other)],activityOperations:[],debtStates:[],receipts:[],splits:[],debtEvents:[],legacy:{records:[],deletedRecords:[],transfers:[],deletedTransfers:[],activities:[],activityLinks:[],claims:[],repayments:[],monthRows:[],settingsRow:null}};
function split(n,payer,person){
 const id=uid(n),pay=uid(n+1),payload={schemaVersion:1,kind:"split.create",ownerId,splitId:id,expectedVersion:0,date,currency:"MYR",category:"饮食",note:"",totalMinor:20000,participantIds:["self",person],selfId:"self",rule:{mode:"custom",allocations:[{participantId:"self",minor:6000},{participantId:person,minor:14000}]},payments:[{id:pay,payerId:payer,minor:20000,methodId:payer==="self"?"BANK":null}],funding:[{paymentId:pay,participantId:"self",minor:6000},{paymentId:pay,participantId:person,minor:14000}]};
 return {sourceType:"split",ownerId,id,operationId:uid(n+2),version:1,date,payload,computed:previewV3Split(payload)};
}
function withDebt(s){return {...s,debt:replayV3DebtEvents(projectV3Splits(s.splits,{ownerId,asOfDate:date,activities:s.legacy.activities}).obligations,s.debtEvents,{ownerId,asOfDate:date})};}
const snapshot=withDebt({...base,splits:[split(10,"self",friend),split(20,friend,friend),split(30,"self",other)]});
const receive=snapshot.debt.obligations.find(d=>d.contactId===friend&&d.direction==="receivable"),pay=snapshot.debt.obligations.find(d=>d.contactId===friend&&d.direction==="payable");
const draft={ownerId,id:uid(100),operationId:uid(101),contactId:friend,date,kind:"settlement",direction:"receivable",method:"BANK",allowCrossActivity:false,allocations:[{debtKey:receive.key,amount:"50"}]};
test("Settlement draft partial/full, offset and exact reversal preserve separate cash and obligation amounts",()=>{
 const e=buildV3SettlementDraft(draft,{snapshot,methods:["BANK"]});assert.equal(e.cashMinor,5000);assert.equal(e.allocations[0].expectedVersion,1);
 const after=withDebt({...snapshot,debtEvents:[e]});assert.equal(after.debt.obligations.find(d=>d.key===receive.key).outstandingMinor,9000);
 const offset=buildV3SettlementDraft({...draft,id:uid(102),operationId:uid(103),kind:"offset",allocations:[{debtKey:receive.key,amount:"60"},{debtKey:pay.key,amount:"60"}]},{snapshot:after,methods:["BANK"]});
 assert.equal(offset.cashMinor,0);assert.equal(offset.method,null);
 const afterOffset=withDebt({...after,debtEvents:[e,offset]});assert.equal(afterOffset.debt.obligations.find(d=>d.key===pay.key).outstandingMinor,0);
 const reverse=buildV3SettlementDraft({...draft,id:uid(104),operationId:uid(105),kind:"reverse",reversesEventId:e.id},{snapshot:afterOffset,methods:["BANK"]});
 assert.equal(reverse.cashMinor,-5000);assert.equal(reverse.allocations[0].expectedVersion,3);
 const end=withDebt({...afterOffset,debtEvents:[e,offset,reverse]});
 assert.equal(end.debt.obligations.find(d=>d.key===receive.key).outstandingMinor,8000);
 assert.equal(end.debt.cashMovements.reduce((s,m)=>s+m.minor,0),0);
 const full=buildV3SettlementDraft({...draft,id:uid(106),operationId:uid(107),allocations:[{debtKey:receive.key,amount:"140"}]},{snapshot,methods:["BANK"]});
 assert.equal(withDebt({...snapshot,debtEvents:[full]}).debt.obligations.find(d=>d.key===receive.key).outstandingMinor,0);
});
test("Settlement drafts reject overpay, cross contact, wrong methods, uneven offset and future date",()=>{
 const opts={snapshot,methods:["BANK"]};
 for(const patch of [{allocations:[{debtKey:receive.key,amount:"140.01"}]},{allocations:[{debtKey:snapshot.debt.obligations.find(d=>d.contactId===other).key,amount:"1"}]},{method:"PRIVATE"},{kind:"offset",allocations:[{debtKey:receive.key,amount:"1"},{debtKey:pay.key,amount:"2"}]},{date:"2026-12-07"}])assert.throws(()=>buildV3SettlementDraft({...draft,...patch},opts));
});
function store(){
 const rows=new Map();let fail=false;
 return {rows,failNext(){fail=true;},async read(id){return structuredClone(rows.get(id)??null);},async compareAndSwap(id,revision,envelope){if(fail){fail=false;throw Error("quota");}if((rows.get(id)?.revision??null)!==revision)return false;rows.set(id,structuredClone(envelope));return true;}};
}
const passphrase="synthetic device workspace phrase",now=()=>1796515200000;
const plan=buildV3PlanActivity({ownerId,operationId:uid(200),activityId:aid,title:"Synthetic trip",budget:"300",plannedMonth:"2027-06",plannedOn:null,defaultCurrency:"CNY",contactIds:[friend]},{ownerId,contacts:base.contacts,supportedCurrencies:["MYR","CNY"]});
const rawPlan={id:aid,user_id:ownerId,title:plan.title,budget:300,status:"planned",planned_month:"2027-06-01",planned_on:null,started_on:null,ended_on:null,version:1,default_currency:"CNY",contact_ids:[friend],created_at:stamp,updated_at:stamp};
const planned={id:aid,userId:ownerId,title:plan.title,budget:300,status:"planned",plannedMonth:"2027-06",plannedOn:null,startedOn:null,endedOn:null,version:1,defaultCurrency:"CNY",contactIds:[friend]};
const receipt=p=>({status:"committed",ownerId,operationId:p.operationId,activityId:p.activityId,payload:p,result:p.kind==="activity.plan"?rawPlan:{...rawPlan,status:"active",started_on:date,version:2}});
test("Encrypted TEST workspace persists Activity command before dispatch, survives restart and validates later lifecycle receipt",async()=>{
 const storage=store();let calls=0,first,ownerCurrent=true;
 const c={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc:async(name,{p_payload})=>{assert.equal(name,"finance_v3_apply_activity_operation");assert.ok(storage.rows.get(ownerId).ciphertext);if(++calls===1){first=structuredClone(p_payload);throw Error("lost ACK");}if(calls===2)assert.deepEqual(first,p_payload);return {data:receipt(p_payload)};}};
 const make=()=>createV3Workspace({client:c,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>ownerCurrent,now});
 let w=make();assert.equal((await w.unlock({passphrase,snapshot:base})).hasUnconfirmed,false);
 assert.equal((await w.enqueue({kind:plan.kind,id:plan.operationId,intent:plan,snapshot:base})).pendingCount,1);
 assert.equal(calls,0);assert.ok(!JSON.stringify(storage.rows.get(ownerId)).includes("Synthetic trip"));
 assert.equal((await w.sync()).status,"pending");
 await assert.rejects(w.enqueue({kind:plan.kind,id:uid(201),intent:{...plan,operationId:uid(201)},snapshot:base}),/Resolve/);
 w.lock();await assert.rejects(w.sync(),/locked/);
 w=make();assert.equal((await w.unlock({passphrase,snapshot:base})).pendingCount,1);
 assert.equal((await w.sync()).status,"synced");assert.equal((await w.inspect()).awaitingSnapshotCount,1);
 const next={...base,activityOperations:[receipt(plan)],legacy:{...base.legacy,activities:[planned]}};
 assert.equal((await w.update(next)).hasUnconfirmed,false);
 const tr=buildV3ActivityTransition({ownerId,operationId:uid(202),activityId:aid,expectedVersion:1,nextStatus:"active",date},{ownerId,activities:[planned],asOfDate:date});
 await w.enqueue({kind:tr.kind,id:tr.operationId,intent:tr,snapshot:next});
 assert.equal((await w.sync()).status,"synced");assert.equal(calls,3);
 const final={...next,activityOperations:[receipt(plan),receipt(tr)],legacy:{...base.legacy,activities:[{...planned,status:"active",startedOn:date,version:2}]}};
 assert.equal((await w.update(final)).hasUnconfirmed,false);
 ownerCurrent=false;await assert.rejects(w.inspect(),/owner changed/);w.lock();
});
test("Encrypted reminder operations preserve independent state, no dispatch on failed CAS",async()=>{
 const storage=store();let calls=0;
 const cmd=buildV3DebtStateCommand({snapshot,debtKey:receive.key,operationId:uid(300),dueDate:date});
 const r={status:"committed",ownerId,operationId:cmd.operationId,debtKey:cmd.debtKey,version:1,payload:cmd};
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc:async(name,args)=>{calls++;assert.equal(name,"finance_v3_apply_debt_state");assert.deepEqual(args,{p_payload:cmd});return {data:r};}};
 const w=createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 await w.unlock({passphrase,snapshot});
 storage.failNext();await assert.rejects(w.enqueue({kind:cmd.kind,id:cmd.operationId,intent:cmd,snapshot}),/quota/);assert.equal(calls,0);
 await w.enqueue({kind:cmd.kind,id:cmd.operationId,intent:cmd,snapshot});
 assert.equal((await w.sync()).status,"synced");assert.equal(calls,1);
 assert.equal((await w.update({...snapshot,debtStates:[r]})).hasUnconfirmed,false);w.lock();
});

test("Conflict resolution keeps original rejected intent, requires confirmation, and permits corrected version",async()=>{
 const storage=store();let calls=0;
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc:async(name,{p_payload})=>{calls++;if(calls===1)return {error:{code:"40001",message:"Conflict"}};return {data:receipt(p_payload)};}};
 const w=createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 await w.unlock({passphrase,snapshot:base});
 await w.enqueue({kind:plan.kind,id:plan.operationId,intent:plan,snapshot:base});
 await assert.rejects(w.keepCloud(plan.operationId,base,true),/Only an uncommitted rejected/);
 assert.equal((await w.sync()).status,"conflict");
 await assert.rejects(w.keepCloud(plan.operationId,base,false),/Explicit keep-cloud/);
 const q=await w.keepCloud(plan.operationId,base,true);assert.equal(q.hasUnconfirmed,false);assert.equal(q.abandonedCount,1);
 const corrected={...plan,operationId:uid(999),title:"Corrected trip"};
 await w.enqueue({kind:corrected.kind,id:corrected.operationId,intent:corrected,snapshot:base});
 assert.equal((await w.inspect()).pendingCount,1);assert.equal((await w.inspect()).abandonedCount,1);
 // If another device later commits the abandoned original, fail closed.
 await assert.rejects(w.update({...base,activityOperations:[receipt(plan)],legacy:{...base.legacy,activities:[planned]}}),/abandoned operation appeared/);
 w.lock();
});

test("Known owner can unlock an existing lease offline, hydrate confirmed balances and stage exact intent without any network call",async()=>{
 const storage=store();let network=true,checks=0,calls=0,time=1796515200000;
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>{checks++;if(!network)throw Error("offline");return {data:{user:{id:ownerId}}};}},rpc:async(name,{p_payload})=>{calls++;if(!network)throw Error("offline");assert.equal(name,"finance_v3_append_debt_event");return {data:{status:"committed",ownerId,id:p_payload.id,operationId:p_payload.operationId,sequence:p_payload.sequence,payload:p_payload}};}};
 const make=()=>createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now:()=>time});
 let w=make();
 await assert.rejects(w.unlockOffline({passphrase}),/Invalid encrypted/);
 await w.unlock({passphrase,snapshot});w.lock();network=false;
 const before=checks;w=make();
 const local=await w.unlockOffline({passphrase});
 assert.equal(checks,before);assert.equal(local.snapshot.asOfDate,date);assert.equal(local.snapshot.debt.obligations.find(d=>d.key===receive.key).outstandingMinor,14000);
 const event=buildV3SettlementDraft(draft,{snapshot:local.snapshot,methods:["BANK"]});
 assert.equal((await w.enqueueOffline({kind:"debt.append",id:event.operationId,intent:event})).pendingCount,1);
 assert.equal(calls,0);assert.equal(checks,before);
 const unchanged=await w.readConfirmed();assert.equal(unchanged.snapshot.debt.obligations.find(d=>d.key===receive.key).outstandingMinor,14000);
 assert.equal(unchanged.queue.lastSyncAt,local.queue.lastSyncAt);
 w.lock();w=make();
 assert.equal((await w.unlockOffline({passphrase})).queue.pendingCount,1);
 await assert.rejects(w.sync(),/offline/);assert.equal(calls,0);
 network=true;
 assert.equal((await w.sync()).status,"synced");assert.equal(calls,1);
 assert.equal((await w.update(withDebt({...snapshot,debtEvents:[event]}))).hasUnconfirmed,false);
 assert.equal((await w.readConfirmed()).snapshot.debt.obligations.find(d=>d.key===receive.key).outstandingMinor,9000);
 w.lock();time+=7*86400000;network=false;w=make();
 await assert.rejects(w.unlockOffline({passphrase}),/expired/);w.lock();
});

test("Encrypted budget and forecast operations freeze editor revision, persist before dispatch and replay exact intent",async()=>{
 const {buildV3SettingsOperation}=await import("../src/financeV3SettingsService.js");
 const storage=store();let network=true,calls=0,first;
 const start={...base,settingsAuthority:1,settingsOperations:[]};
 const budget=buildV3SettingsOperation({snapshot:start,kind:"budget.month",operationId:uid(801),month:"2026-12",value:{"饮食":"200.00","交通":"50"}});
 const ack=p=>({status:"committed",ownerId,operationId:p.operationId,payload:p,result:{version:p.expectedVersion+1,kind:p.kind,month:p.month,value:p.value}});
 const c={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>{if(!network)throw Error("offline");return {data:{user:{id:ownerId}}};}},rpc:async(name,{p_payload})=>{
  assert.equal(name,"finance_v3_apply_settings_operation");
  if(++calls===1){first=structuredClone(p_payload);throw Error("lost ACK");}
  if(calls===2)assert.deepEqual(p_payload,first);
  return {data:ack(p_payload)};
 }};
 const make=()=>createV3Workspace({client:c,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 let w=make();await w.unlock({passphrase,snapshot:start});w.lock();network=false;w=make();
 const local=await w.unlockOffline({passphrase});assert.equal(local.snapshot.settingsAuthority,1);
 assert.equal((await w.enqueueOffline({kind:budget.kind,id:budget.operationId,intent:budget})).pendingCount,1);
 assert.equal(calls,0);assert.equal((await w.readConfirmed()).snapshot.legacy.monthRows.length,0);
 w.lock();network=true;w=make();await w.unlock({passphrase,snapshot:start});
 assert.equal((await w.sync()).status,"pending");assert.equal((await w.sync()).status,"synced");
 const next={...start,settingsOperations:[ack(budget)],legacy:{...start.legacy,monthRows:[{user_id:ownerId,month:budget.month,version:1,category_budgets:budget.value}]}};
 assert.equal((await w.update(next)).hasUnconfirmed,false);
 const plan=buildV3SettingsOperation({snapshot:next,kind:"forecast.plans",operationId:uid(802),value:[{id:"expected-salary",date:"2026-12-20",amount:1200.50,note:"Synthetic"}]});
 await w.enqueue({kind:plan.kind,id:plan.operationId,intent:plan,snapshot:next});
 assert.equal((await w.sync()).status,"synced");
 const final={...next,settingsOperations:[...next.settingsOperations,ack(plan)],legacy:{...next.legacy,settingsRow:{version:1,forecast_plans:plan.value}}};
 assert.equal((await w.update(final)).hasUnconfirmed,false);assert.equal(calls,3);
 assert.equal((await w.readConfirmed()).snapshot.legacy.records.length,0);
 w.lock();
});

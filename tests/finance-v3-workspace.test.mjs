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

import {buildV3LegacyOperation,verifyV3LegacyReceipt,verifyV3LegacyHistory,originalV3EntityState} from "../src/financeV3LegacyService.js";
import {deriveV3ReportContext} from "../src/financeV3Reports.js";
const originalBase={...base,legacyOperationAuthority:1,legacyOperations:[]};
const originalDraft={type:"expense",amount:"100",category:"饮食",method:"BANK",note:"Synthetic original",date};
const oldId="9007199254740993";
function originalReceipt(p,before,after,linkId=null){return {status:"committed",ownerId,operationId:p.operationId,payload:p,result:{before,after,activityId:p.activityId,linkId}};}
function recFromState(a){return {id:a.entityId,version:a.version,deleted_at:a.deleted?stamp:null,type:a.value.type,amount:a.value.amountMinor/100,category:a.value.category,method:a.value.method,note:a.value.note,date:a.value.date,fx_currency:a.fxCurrency};}
test("Original transaction amount modes preserve integer sen, IDs, Activity choice and reject unsafe edits",()=>{
 const create=(amount,amountMode,activitySelection={mode:"exclude"})=>buildV3LegacyOperation({snapshot:originalBase,kind:"record.create",operationId:uid(910),draft:{...originalDraft,amount},amountMode,activitySelection});
 assert.equal(create("100","rm").value.amountMinor,10000);
 assert.equal(create("2455","cents").value.amountMinor,2455);
 assert.equal(create("24.55","rm").value.amountMinor,2455);
 assert.throws(()=>create("24.55","cents"));
 const p=create("100","rm"),a={entityId:oldId,version:1,deleted:false,value:p.value,fxCurrency:null},receipt=originalReceipt(p,null,a);
 assert.equal(verifyV3LegacyReceipt(p,receipt,ownerId).result.after.entityId,oldId);
 const next={...originalBase,legacyOperations:[receipt],legacy:{...base.legacy,records:[recFromState(a)]}};
 const edit=buildV3LegacyOperation({snapshot:next,kind:"record.edit",operationId:uid(911),entityId:oldId,draft:{...originalDraft,amount:"24.55"}});
 assert.equal(edit.expectedVersion,1);assert.equal(edit.entityId,oldId);
 const fx={...next,legacy:{...next.legacy,records:[{...recFromState(a),fx_currency:"CNY"}]}};
 assert.throws(()=>buildV3LegacyOperation({snapshot:fx,kind:"record.edit",operationId:uid(912),entityId:oldId,draft:originalDraft}),/FX/);
 assert.throws(()=>buildV3LegacyOperation({snapshot:next,kind:"record.edit",operationId:uid(913),entityId:oldId,draft:{...originalDraft,type:"income"}}),/type/);
 assert.throws(()=>buildV3LegacyOperation({snapshot:originalBase,kind:"transfer.create",operationId:uid(914),draft:{amount:"10",date,fromMethod:"BANK",toMethod:"DEBIT CARD",note:""}}),/different accounts/);
 assert.throws(()=>verifyV3LegacyReceipt(p,{...receipt,result:{...receipt.result,after:{...a,value:{...a.value,amountMinor:100}}}},ownerId),/Unverified/);
});
test("Original record/transfer receipts reconcile actual cash once; trash and restore preserve fields",()=>{
 const p=buildV3LegacyOperation({snapshot:originalBase,kind:"record.create",operationId:uid(921),draft:originalDraft,activitySelection:{mode:"exclude"}});
 const a={entityId:oldId,version:1,deleted:false,value:p.value,fxCurrency:null},created=originalReceipt(p,null,a);
 const s={...originalBase,legacyOperations:[created],legacy:{...base.legacy,records:[recFromState(a)],settingsRow:{opening_balances:{BANK:1000}}}};
 const ctx=deriveV3ReportContext(s);assert.equal(ctx.model.totalBalanceMinor,90000);assert.equal(ctx.model.personal.expenseMinor,10000);
 const t=buildV3LegacyOperation({snapshot:s,kind:"record.trash",operationId:uid(922),entityId:oldId}),trashed={...a,version:2,deleted:true};
 const tAck=originalReceipt(t,a,trashed);verifyV3LegacyReceipt(t,tAck,ownerId);
 const trash={...s,legacyOperations:[created,tAck],legacy:{...s.legacy,records:[],deletedRecords:[recFromState(trashed)]}};
 assert.equal(deriveV3ReportContext(trash).model.totalBalanceMinor,100000);
 assert.throws(()=>verifyV3LegacyReceipt(t,{...tAck,result:{...tAck.result,after:{...trashed,value:{...trashed.value,amountMinor:1}}}},ownerId),/Soft deletion changed/);
 const restore=buildV3LegacyOperation({snapshot:trash,kind:"record.restore",operationId:uid(923),entityId:oldId}),restored={...a,version:3},rAck=originalReceipt(restore,trashed,restored);
 const restoredSnapshot={...trash,legacyOperations:[...trash.legacyOperations,rAck],legacy:{...trash.legacy,records:[recFromState(restored)],deletedRecords:[]}};
 assert.equal(verifyV3LegacyHistory(restoredSnapshot.legacyOperations,{ownerId,legacy:restoredSnapshot.legacy}).length,3);
 assert.equal(deriveV3ReportContext(restoredSnapshot).model.totalBalanceMinor,90000);
 const tr=buildV3LegacyOperation({snapshot:restoredSnapshot,kind:"transfer.create",operationId:uid(924),draft:{amount:"25",date,fromMethod:"BANK",toMethod:"TNG",note:""}});
 const trState={entityId:uid(925),version:1,deleted:false,value:tr.value,fxCurrency:null},trAck=originalReceipt(tr,null,trState);
 const final={...restoredSnapshot,legacyOperations:[...restoredSnapshot.legacyOperations,trAck],legacy:{...restoredSnapshot.legacy,transfers:[{id:trState.entityId,version:1,amount:25,date,fromMethod:"BANK",toMethod:"TNG",note:"",deleted_at:null}]}};
 verifyV3LegacyHistory(final.legacyOperations,{ownerId,legacy:final.legacy});
 const model=deriveV3ReportContext(final).model;assert.equal(model.totalBalanceMinor,90000);assert.equal(model.personal.expenseMinor,10000);assert.equal(model.accounts.find(r=>r.method==="BANK").balance,875);assert.equal(model.accounts.find(r=>r.method==="TNG").balance,25);
 assert.throws(()=>verifyV3LegacyHistory(final.legacyOperations,{ownerId,legacy:{...final.legacy,records:[]}}),/exceeds/);
});
test("Encrypted offline original record survives restart and lost ACK without speculative ledger entries or ID duplication",async()=>{
 const storage=store();let network=true,calls=0,first;
 const p=buildV3LegacyOperation({snapshot:originalBase,kind:"record.create",operationId:uid(931),draft:originalDraft,activitySelection:{mode:"exclude"}}),a={entityId:oldId,version:1,deleted:false,value:p.value,fxCurrency:null},ack=originalReceipt(p,null,a);
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>{if(!network)throw Error("offline");return {data:{user:{id:ownerId}}};}},rpc:async(name,{p_payload})=>{assert.equal(name,"finance_v3_apply_legacy_operation");if(++calls===1){first=p_payload;throw Error("lost ACK");}assert.deepEqual(p_payload,first);return {data:ack};}};
 const make=()=>createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 let w=make();await w.unlock({passphrase,snapshot:originalBase});w.lock();network=false;w=make();
 await w.unlockOffline({passphrase});await w.enqueueOffline({kind:p.kind,id:p.operationId,intent:p});assert.equal(calls,0);assert.equal((await w.readConfirmed()).snapshot.legacy.records.length,0);w.lock();
 network=true;w=make();await w.unlock({passphrase,snapshot:originalBase});
 assert.equal((await w.sync()).status,"pending");assert.equal((await w.sync()).status,"synced");
 const next={...originalBase,legacyOperations:[ack],legacy:{...originalBase.legacy,records:[recFromState(a)]}};
 assert.equal((await w.update(next)).hasUnconfirmed,false);
 const confirmed=(await w.readConfirmed()).snapshot;
 assert.equal(confirmed.legacy.records[0].id,oldId);assert.equal(confirmed.legacy.records.length,1);assert.equal(calls,2);
 await assert.rejects(w.update({...next,legacyOperations:[]}),/regressed/);w.lock();
});

import {canStageIndependentV3Creates,projectV3PendingCreates} from "../src/financeV3PendingCreates.js";
test("Multiple independent offline creates remain distinct, project separate cash and personal totals, and replay serially",async()=>{
 const storage=store();let network=true,calls=0;
 const e=buildV3LegacyOperation({snapshot:originalBase,kind:"record.create",operationId:uid(941),draft:{...originalDraft,amount:"24.55"},activitySelection:{mode:"exclude"}});
 const i=buildV3LegacyOperation({snapshot:originalBase,kind:"record.create",operationId:uid(942),draft:{type:"income",amount:"100",category:"Salary",method:"BANK",date,note:""}});
 const t=buildV3LegacyOperation({snapshot:originalBase,kind:"transfer.create",operationId:uid(943),draft:{amount:"25",fromMethod:"BANK",toMethod:"TNG",date,note:""}});
 const future=buildV3LegacyOperation({snapshot:originalBase,kind:"record.create",operationId:uid(944),draft:{...originalDraft,amount:"10",date:"2026-12-07"},activitySelection:{mode:"exclude"}});
 const commands=[e,i,t,future],ids=["9007199254740993","9007199254740994",uid(945),"9007199254740995"];
 const acks=commands.map((p,j)=>originalReceipt(p,null,{entityId:ids[j],version:1,deleted:false,value:p.value,fxCurrency:null}));
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>{if(!network)throw Error("offline");return {data:{user:{id:ownerId}}};}},rpc:async(name,{p_payload})=>{assert.equal(name,"finance_v3_apply_legacy_operation");assert.deepEqual(p_payload,commands[calls]);return {data:acks[calls++]};}};
 const make=()=>createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 let w=make();await w.unlock({passphrase,snapshot:originalBase});w.lock();network=false;w=make();await w.unlockOffline({passphrase});
 for(const p of commands)await w.enqueueOffline({kind:p.kind,id:p.operationId,intent:p});
 const q=await w.inspect();assert.equal(q.pendingCount,4);assert.equal(calls,0);assert.equal(canStageIndependentV3Creates(q),true);
 assert.equal(canStageIndependentV3Creates({...q,outstanding:Array(50).fill(q.outstanding[0])}),false);
 assert.deepEqual(projectV3PendingCreates(q,{ownerId,asOfDate:date}),{count:4,futureCount:1,asOfDate:date,incomeMinor:10000,expenseMinor:2455,cashMinor:7545,receivableMinor:0,payableMinor:0,accounts:[{method:"BANK",minor:5045},{method:"TNG",minor:2500}]});
 await assert.rejects(w.enqueueOffline({kind:plan.kind,id:plan.operationId,intent:plan}),/Resolve/);
 assert.equal((await w.readConfirmed()).snapshot.legacy.records.length,0);
 w.lock();w=make();network=true;await w.unlock({passphrase,snapshot:originalBase});
 let next=structuredClone(originalBase);
 for(let j=0;j<commands.length;j++){
  assert.equal((await w.sync()).status,"synced");
  const a=acks[j].result.after;next.legacyOperations.push(acks[j]);
  if(commands[j].kind==="transfer.create")next.legacy.transfers.push({id:a.entityId,version:1,amount:25,date,fromMethod:"BANK",toMethod:"TNG",note:"",deleted_at:null});
  else next.legacy.records.push(recFromState(a));
  const remain=await w.update(next);assert.equal(remain.outstanding.length,commands.length-j-1);
 }
 assert.equal(calls,4);assert.equal((await w.inspect()).hasUnconfirmed,false);
 const m=deriveV3ReportContext((await w.readConfirmed()).snapshot).model;
 assert.equal(m.personal.incomeMinor,10000);assert.equal(m.personal.expenseMinor,2455);assert.equal(m.totalBalanceMinor,7545);
 w.lock();
});
test("Independent pending split separates owner merchant payment, personal cost and debt",()=>{
 const row=split(10,"self",friend),op={ownerId,id:row.operationId,kind:"split.create",intent:row.payload,status:"pending",attempts:0,lastError:null,dependencies:[]};
 const q={outstanding:[op]},result=projectV3PendingCreates(q,{ownerId,asOfDate:date});
 assert.equal(result.expenseMinor,6000);assert.equal(result.cashMinor,-20000);assert.equal(result.receivableMinor,14000);assert.equal(result.payableMinor,0);
 assert.equal(canStageIndependentV3Creates({outstanding:[{...op,attempts:1}]}),false);
 assert.equal(projectV3PendingCreates({outstanding:[{...op,status:"conflict"}]},{ownerId,asOfDate:date}),null);
});

import {buildV3ActivityEdit,verifyV3ActivityReceipt} from "../src/financeV3ActivityService.js";
import {buildV3RefundCommand,computeV3Refund} from "../src/financeV3Refund.js";
test("Activity metadata edit preserves opening version and is recoverable from encrypted offline queue",async()=>{
 const start={...base,activityOperations:[receipt(plan)],legacy:{...base.legacy,activities:[planned]}};
 const draft={ownerId,operationId:uid(980),activityId:aid,expectedVersion:1,title:"Revised synthetic trip",budget:"500",plannedMonth:"2027-07",plannedOn:"2027-07-01",defaultCurrency:"MYR",contactIds:[friend]};
 const ctx={ownerId,activities:[planned],contacts:base.contacts,supportedCurrencies:["MYR","CNY"]};
 const command=buildV3ActivityEdit(draft,ctx);
 assert.equal(command.expectedVersion,1);assert.equal(command.kind,"activity.edit");
 assert.throws(()=>buildV3ActivityEdit(draft,{...ctx,activities:[{...planned,version:2}]}),/revision conflict/);
 const raw={...rawPlan,title:draft.title,budget:500,version:2,planned_month:"2027-07-01",planned_on:draft.plannedOn,default_currency:"MYR"};
 const ack={status:"committed",ownerId,operationId:command.operationId,activityId:aid,payload:command,result:raw};
 assert.equal(verifyV3ActivityReceipt(command,ack,{ownerId,contacts:base.contacts}).result.version,2);
 let calls=0;const storage=store(),client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc:async(name,{p_payload})=>{calls++;assert.equal(name,"finance_v3_apply_activity_operation");assert.deepEqual(p_payload,command);return {data:ack};}};
 const make=()=>createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 let w=make();await w.unlock({passphrase,snapshot:start});await w.enqueueOffline({kind:command.kind,id:command.operationId,intent:command});assert.equal(calls,0);w.lock();
 w=make();await w.unlock({passphrase,snapshot:start});assert.equal((await w.sync()).status,"synced");
 const next={...start,activityOperations:[...start.activityOperations,ack],legacy:{...start.legacy,activities:[{...planned,title:draft.title,budget:500,version:2,plannedMonth:draft.plannedMonth,plannedOn:draft.plannedOn,defaultCurrency:"MYR"}]}};
 assert.equal((await w.update(next)).hasUnconfirmed,false);assert.equal(calls,1);w.lock();
});
test("Encrypted refund persists before RPC, survives lost ACK and verified snapshot recovery",async()=>{
 const start={...snapshot,refundAuthority:1,refunds:[]};
 const cmd=buildV3RefundCommand({snapshot:start,splitId:start.splits[0].id,refundId:uid(981),operationId:uid(982),date,recipientId:"self",method:"BANK",shares:[{participantId:"self",amount:"30"},{participantId:friend,amount:"70"}]});
 const ack={status:"committed",ownerId,operationId:cmd.operationId,refundId:cmd.refundId,version:1,payload:cmd,computed:computeV3Refund(cmd)};
 let calls=0,first;const storage=store(),client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc:async(name,{p_payload})=>{assert.equal(name,"finance_v3_create_refund");if(++calls===1){first=p_payload;throw Error("lost ACK");}assert.deepEqual(p_payload,first);return {data:ack};}};
 const make=()=>createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 let w=make();await w.unlock({passphrase,snapshot:start});await w.enqueueOffline({kind:cmd.kind,id:cmd.operationId,intent:cmd});assert.equal(calls,0);assert.equal((await w.readConfirmed()).snapshot.refunds.length,0);
 assert.equal((await w.sync()).status,"pending");w.lock();w=make();await w.unlock({passphrase,snapshot:start});assert.equal((await w.sync()).status,"synced");
 const next={...start,refunds:[ack]};
 assert.equal((await w.update(next)).hasUnconfirmed,false);
 const confirmed=(await w.readConfirmed()).snapshot;assert.equal(confirmed.refunds.length,1);assert.equal(confirmed.debt.obligations.find(d=>d.sourceType==="refund").outstandingMinor,7000);
 await assert.rejects(w.update({...next,refunds:[]}),/regressed/);w.lock();
});

test("Original Activity reassociation preserves all financial fields, stable ID and encrypted retry",async()=>{
 const a={id:aid,userId:ownerId,title:"Trip A",budget:500,status:"planned",startedOn:null,endedOn:null,version:1,plannedMonth:"2027-06",plannedOn:null,defaultCurrency:"MYR",contactIds:[]};
 const b={...a,id:uid(996),title:"Trip B"};
 const row={id:"9007199254740993",version:1,deleted_at:null,type:"expense",amount:24.55,category:"交通",method:"BANK",note:"Synthetic FX prepayment",date,fx_currency:"CNY",fx_amount:49.10,fx_rate:0.5};
 const start={...originalBase,legacy:{...originalBase.legacy,records:[row],activities:[a,b],settingsRow:{opening_balances:{BANK:1000}}}};
 let current=start;const linkId=uid(997),commands=[],acks=[];
 for(const [j,selection] of [{mode:"explicit",activityId:a.id},{mode:"explicit",activityId:b.id},{mode:"exclude"},{mode:"explicit",activityId:a.id}].entries()){
  const p=buildV3LegacyOperation({snapshot:current,kind:"record.relink",operationId:uid(1000+j),entityId:row.id,activitySelection:selection});
  const before=originalV3EntityState("record",current.legacy.records[0]),after={...before,version:before.version+1};
  const linkAfter={id:linkId,activityId:p.activityId??p.value.activityId,version:(p.value?.version??0)+1,removed:p.activityId===null};
  const ack={...originalReceipt(p,before,after,p.activityId===null?null:linkId),result:{...originalReceipt(p,before,after,p.activityId===null?null:linkId).result,linkBefore:p.value,linkAfter}};
  verifyV3LegacyReceipt(p,ack,ownerId);commands.push(p);acks.push(ack);
  const nextLink={id:linkId,userId:ownerId,recordId:row.id,activityId:linkAfter.activityId,version:linkAfter.version,removedAt:linkAfter.removed?stamp:null};
  current={...current,legacyOperations:[...current.legacyOperations,ack],legacy:{...current.legacy,records:[{...row,version:after.version}],activityLinks:[nextLink]}};
  verifyV3LegacyHistory(current.legacyOperations,{ownerId,legacy:current.legacy});
  const m=deriveV3ReportContext(current).model;assert.equal(m.personal.expenseMinor,2455);assert.equal(m.totalBalanceMinor,97545);
  assert.equal(m.personalEntries[0].activityId,p.activityId);
 }
 assert.deepEqual(current.legacy.records[0],{...row,version:5});
 assert.throws(()=>verifyV3LegacyHistory(current.legacyOperations,{ownerId,legacy:{...current.legacy,activityLinks:[{...current.legacy.activityLinks[0],version:1}]}}),/regressed/);
 assert.throws(()=>buildV3LegacyOperation({snapshot:current,kind:"record.relink",operationId:uid(1005),entityId:row.id,activitySelection:{mode:"explicit",activityId:a.id}}),/unchanged/);
 let calls=0;const storage=store(),client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc:async(name,{p_payload})=>{assert.equal(name,"finance_v3_apply_legacy_operation");assert.deepEqual(p_payload,commands[0]);calls++;return {data:acks[0]};}};
 const w=createV3Workspace({client,target:"test",ownerId,store:storage,cryptoProvider:webcrypto,ownerIsCurrent:()=>true,now});
 await w.unlock({passphrase,snapshot:start});await w.enqueueOffline({kind:commands[0].kind,id:commands[0].operationId,intent:commands[0]});
 assert.equal(calls,0);assert.equal((await w.sync()).status,"synced");
 const fresh={...start,legacyOperations:[acks[0]],legacy:{...start.legacy,records:[{...row,version:2}],activityLinks:[{id:linkId,userId:ownerId,recordId:row.id,activityId:a.id,version:1,removedAt:null}]}};
 assert.equal((await w.update(fresh)).hasUnconfirmed,false);assert.equal(calls,1);w.lock();
});

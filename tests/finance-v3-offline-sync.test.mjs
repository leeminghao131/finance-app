import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {syncV3OfflineStepTest} from "../src/financeV3OfflineSync.js";
import {createV3OfflineJournal,enqueueV3OfflineOperation,assertV3OfflineJournalTransition} from "../src/financeV3OfflineJournal.js";
import {fingerprintV3Command} from "../src/financeV3SplitCommand.js";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),friend=uid(2),splitId=uid(11),operationId=uid(12),date="2026-12-06";
const intent={schemaVersion:1,kind:"split.create",ownerId,splitId,expectedVersion:0,date,currency:"MYR",category:"饮食",note:"Synthetic",totalMinor:20000,participantIds:["self",friend],selfId:"self",rule:{mode:"custom",allocations:[{participantId:"self",minor:6000},{participantId:friend,minor:14000}]},payments:[{id:uid(13),payerId:"self",methodId:"BANK",minor:20000}],funding:[{paymentId:uid(13),participantId:"self",minor:6000},{paymentId:uid(13),participantId:friend,minor:14000}]};
const event={id:uid(21),operationId:uid(22),sequence:1,ownerId,contactId:friend,date,currency:"MYR",kind:"settlement",direction:"receivable",method:"BANK",cashMinor:5000,allocations:[{debtKey:"split:"+splitId+":debt:"+friend+":receivable",minor:5000,expectedVersion:1}],allowCrossActivity:false,reversesEventId:null};
const snapshot={ownerId,asOfDate:date,legacy:{records:[],deletedRecords:[],transfers:[],deletedTransfers:[],activities:[],activityLinks:[],claims:[],repayments:[],monthRows:[],settingsRow:null},splits:[],debtEvents:[]};
async function fixture(){
 let j=createV3OfflineJournal({ownerId,confirmedSnapshot:snapshot});
 j=await enqueueV3OfflineOperation(j,{kind:"split.create",id:operationId,intent,cryptoProvider:webcrypto});
 j=await enqueueV3OfflineOperation(j,{kind:"debt.append",id:event.operationId,intent:event,dependencies:[operationId],cryptoProvider:webcrypto});
 let state={revision:1,journal:j},saves=0,failOn=-1;
 const session={failAt(n){failOn=n;},async read(){return structuredClone(state);},async save(next,rev){
  if(++saves===failOn)throw Error("Synthetic vault CAS failure");
  if(rev!==state.revision)throw Error("Vault conflict");
  assertV3OfflineJournalTransition(state.journal,next);
  state={revision:rev+1,journal:structuredClone(next)};return structuredClone(state);
 }};
 return session;
}
const client=rpc=>({supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},rpc});
const args=(session,c,now=()=>100000)=>({client:c,target:"test",ownerId,session,cryptoProvider:webcrypto,now});
async function splitReceipt(p){
 return {ownerId,operationId,splitId,kind:"split.create",version:1,status:"committed",fingerprint:await fingerprintV3Command({payload:p},webcrypto)};
}
test("V3 offline runner durably claims before RPC, repeats exact lost ACK intent, and respects debt dependencies",async()=>{
 const session=await fixture();let calls=0,first;
 const c=client(async(name,params)=>{
  const state=await session.read();
  assert.equal(state.journal.operations.filter(o=>o.status==="syncing").length,1);
  if(++calls===1){assert.equal(name,"finance_v3_create_split");first=structuredClone(params);throw Error("Network lost after commit");}
  if(calls===2){assert.deepEqual(params,first);return {data:await splitReceipt(params.p_payload)};}
  assert.equal(name,"finance_v3_append_debt_event");assert.deepEqual(params.p_payload,event);
  return {data:{status:"committed",ownerId,operationId:event.operationId,id:event.id,sequence:event.sequence,payload:event}};
 });
 const retry=await syncV3OfflineStepTest(args(session,c));
 assert.equal(retry.status,"pending");assert.equal(retry.reason,"transport");
 assert.equal((await syncV3OfflineStepTest(args(session,c))).status,"synced");
 assert.equal((await syncV3OfflineStepTest(args(session,c))).status,"synced");
 assert.equal((await syncV3OfflineStepTest(args(session,c))).status,"idle");
 assert.equal(calls,3);
 const state=await session.read();assert.equal(state.journal.operations[0].attempts,2);
});
test("V3 offline runner sends nothing on CAS failure or production target",async()=>{
 const session=await fixture();let calls=0;
 const c=client(async()=>{calls++;throw Error("unexpected RPC");});
 session.failAt(1);
 await assert.rejects(syncV3OfflineStepTest(args(session,c)),/CAS failure/);
 await assert.rejects(syncV3OfflineStepTest({...args(session,c),target:"production"}),/TEST only/);
 assert.equal(calls,0);
});
test("V3 offline runner keeps conflicting exact intent and blocks dependent commands",async()=>{
 const session=await fixture();let calls=0;
 const c=client(async()=>{calls++;return {error:{code:"40001",message:"Version conflict"}};});
 const r=await syncV3OfflineStepTest(args(session,c));assert.equal(r.status,"conflict");
 assert.equal(r.queue.conflictCount,1);
 assert.equal((await syncV3OfflineStepTest(args(session,c))).status,"idle");
 assert.equal(calls,1);assert.deepEqual((await session.read()).journal.operations[0].intent,intent);
});
test("V3 offline runner retries same operation after verified ACK cannot be persisted",async()=>{
 const session=await fixture();let calls=0,first;
 const c=client(async(name,params)=>{
  if(++calls===1)first=structuredClone(params);else assert.deepEqual(params,first);
  return {data:await splitReceipt(params.p_payload)};
 });
 session.failAt(2);
 await assert.rejects(syncV3OfflineStepTest(args(session,c)),/CAS failure/);
 assert.equal((await session.read()).journal.operations[0].status,"syncing");
 assert.equal((await syncV3OfflineStepTest(args(session,c,()=>100001))).status,"idle");
 assert.equal((await syncV3OfflineStepTest(args(session,c,()=>160001))).status,"synced");
 assert.equal(calls,2);
});

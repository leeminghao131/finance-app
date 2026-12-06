import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {createV3OfflineVault,verifyV3OfflineOwnerTest} from "../src/financeV3OfflineVault.js";
import {createV3OfflineJournal,enqueueV3OfflineOperation} from "../src/financeV3OfflineJournal.js";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),other=uid(2),passphrase="synthetic local vault phrase 1";
const day=86400000,start=1796515200000;
function storage(){
 const rows=new Map();let fail=false;
 return {rows,failNext(){fail=true;},async read(id){return structuredClone(rows.get(id)??null);},
 async compareAndSwap(id,expected,e){
  if(fail){fail=false;throw Error("Synthetic quota failure");}
  if((rows.get(id)?.revision??null)!==expected)return false;
  rows.set(id,structuredClone(e));return true;
 }};
}
const snapshot=id=>({ownerId:id,asOfDate:"2026-12-06",legacy:{records:[{id:1,note:"SYNTHETIC SECRET NOTE",amount:200}],deletedRecords:[],transfers:[],deletedTransfers:[],activities:[],activityLinks:[],claims:[],repayments:[],monthRows:[],settingsRow:null},splits:[],debtEvents:[]});
const journal=(id=ownerId)=>createV3OfflineJournal({ownerId:id,confirmedSnapshot:snapshot(id)});
const make=(store,verifyOnlineOwner=async id=>id,now=()=>start)=>createV3OfflineVault({store,cryptoProvider:webcrypto,verifyOnlineOwner,now});
const intent={id:uid(21),operationId:uid(22),sequence:1,ownerId,contactId:other,date:"2026-12-06",currency:"MYR",kind:"settlement",direction:"receivable",method:"BANK",cashMinor:5000,allocations:[{debtKey:"split:"+uid(11)+":debt:"+other+":receivable",minor:5000,expectedVersion:1}],allowCrossActivity:false,reversesEventId:null};
const pending=j=>enqueueV3OfflineOperation(j,{kind:"debt.append",id:intent.operationId,intent,cryptoProvider:webcrypto});
test("V3 encrypted vault requires online owner bootstrap and prevents reset or account mixing",async()=>{
 const store=storage(),v=make(store,async()=>other);
 await assert.rejects(v.initialize({ownerId,passphrase,journal:journal()}),/Online owner/);
 assert.equal(store.rows.size,0);
 let checks=0;
 const valid=make(store,async id=>{checks++;return id;});
 const session=await valid.initialize({ownerId,passphrase,journal:journal()});
 assert.equal(checks,2);assert.equal((await session.read()).revision,1);
 const envelope=store.rows.get(ownerId);
 assert.equal(envelope.schema,1);assert.equal(envelope.target,"test");assert.equal(envelope.iterations,600000);
 assert.equal(envelope.ciphertext instanceof Uint8Array,true);
 assert.ok(!JSON.stringify(envelope).includes("SYNTHETIC SECRET NOTE"));assert.ok(!Object.hasOwn(envelope,"journal"));
 await assert.rejects(valid.initialize({ownerId,passphrase,journal:journal()}),/will not be overwritten/);
 await assert.rejects(valid.unlock({ownerId:other,passphrase}),/Invalid encrypted/);
 await assert.rejects(valid.unlock({ownerId,passphrase:"synthetic incorrect phrase"}),/unlock failed/);
 session.lock();await assert.rejects(session.read(),/locked/);
});
test("V3 encrypted vault survives a fresh offline instance and preserves queue on quota or stale CAS",async()=>{
 const store=storage(),v=make(store);
 const a=await v.initialize({ownerId,passphrase,journal:journal()});
 const saved=await a.save(await pending(journal()),1);assert.equal(saved.revision,2);
 assert.equal((await a.logoutStatus()).hasUnconfirmed,true);
 a.lock();
 let online=0;
 const reopened=make(store,async()=>{online++;throw Error("offline");});
 const b=await reopened.unlock({ownerId,passphrase}),c=await reopened.unlock({ownerId,passphrase});
 assert.equal(online,0);assert.equal((await b.read()).journal.operations[0].id,intent.operationId);
 store.failNext();await assert.rejects(b.save(saved.journal,2),/quota/);
 assert.equal((await b.read()).revision,2);
 await assert.rejects(b.save(journal(),2),/cannot be discarded/);
 assert.equal((await b.save(saved.journal,2)).revision,3);
 await assert.rejects(c.save(saved.journal,2),/revision conflict/);
 assert.equal((await c.read()).journal.operations.length,1);
});
test("V3 encrypted vault detects modified authenticated metadata or ciphertext",async()=>{
 const store=storage(),v=make(store);await v.initialize({ownerId,passphrase,journal:journal()});
 const saved=structuredClone(store.rows.get(ownerId)),altered=structuredClone(saved);
 altered.ciphertext[0]^=1;store.rows.set(ownerId,altered);
 await assert.rejects(v.unlock({ownerId,passphrase}),/unlock failed/);
 store.rows.set(ownerId,{...saved,revision:2});await assert.rejects(v.unlock({ownerId,passphrase}),/unlock failed/);
 store.rows.set(other,{...saved,ownerId:other});await assert.rejects(v.unlock({ownerId:other,passphrase}),/unlock failed/);
});
test("V3 offline authorization expires; online renewal preserves pending operations",async()=>{
 const store=storage();let time=start,allowed=true;
 const v=make(store,async id=>allowed?id:null,()=>time);
 const a=await v.initialize({ownerId,passphrase,journal:await pending(journal())});a.lock();
 time=start-1;await assert.rejects(v.unlock({ownerId,passphrase}),/clock/);
 time=start+7*day;await assert.rejects(v.unlock({ownerId,passphrase}),/expired/);
 allowed=false;await assert.rejects(v.unlockOnline({ownerId,passphrase}),/Online owner/);
 allowed=true;const b=await v.unlockOnline({ownerId,passphrase});
 const loaded=await b.read();
 assert.equal(loaded.revision,2);assert.equal(loaded.verifiedAt,time);assert.equal(loaded.journal.operations.length,1);
});
test("V3 offline owner verifier rejects production and wrong identities before enabling device cache",async()=>{
 let calls=0;
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>{calls++;return {data:{user:{id:ownerId}}};}}};
 await assert.rejects(verifyV3OfflineOwnerTest(client,{target:"production",ownerId}),/TEST only/);
 assert.equal(calls,0);
 await assert.rejects(verifyV3OfflineOwnerTest(client,{target:"test",ownerId:other}),/not authenticated/);
 assert.equal(await verifyV3OfflineOwnerTest(client,{target:"test",ownerId}),ownerId);
});

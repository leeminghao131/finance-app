import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {createV3Contact,changeV3Contact,searchV3Contacts,validateV3Contacts,validateV3Participants} from "../src/financeV3Contacts.js";
import {buildV3SplitCreateCommand,fingerprintV3Command,verifyV3CreateReceipt} from "../src/financeV3SplitCommand.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const owner=uid(1),other=uid(2),alice=uid(3),bob=uid(4),p1=uid(5),p2=uid(6);
const t1="2026-12-01T00:00:00.000Z",t2="2026-12-02T00:00:00.000Z",t3="2026-12-03T00:00:00.000Z";
const contacts=()=>[createV3Contact({id:alice,ownerId:owner,name:"Alice",now:t1}),createV3Contact({id:bob,ownerId:owner,name:"鲍勃",now:t1})];
const ctx=()=>({ownerId:owner,contactRows:contacts(),methodIds:["BANK","TNG"],categoryIds:["Food"],asOfDate:"2026-12-06"});
const draft=()=>({ownerId:owner,operationId:uid(7),splitId:uid(8),date:"2026-12-05",currency:"MYR",category:"Food",note:"Dinner",totalMinor:12000,participantIds:["self",alice,bob],rule:{mode:"equal"},payments:[{id:p1,payerId:"self",minor:8000,methodId:"BANK"},{id:p2,payerId:alice,minor:4000}],funding:[{paymentId:p1,participantId:"self",minor:4000},{paymentId:p1,participantId:bob,minor:4000},{paymentId:p2,participantId:alice,minor:4000}]});
const cmd=()=>buildV3SplitCreateCommand(draft(),ctx());
test("V3 contacts: rename preserves identity and historical association",()=>{
 const a=contacts()[0],before=JSON.stringify(a);
 const next=changeV3Contact(a,{ownerId:owner,expectedVersion:1,action:"rename",name:"  Alice Lee  ",now:t2});
 assert.equal(next.id,alice);assert.equal(next.name,"Alice Lee");assert.equal(next.version,2);
 assert.equal(JSON.stringify(a),before);
 assert.deepEqual(validateV3Participants({ownerId:owner,contactRows:[next],participantIds:["self",alice]}),["self",alice]);
});
test("V3 contacts: archive excludes new expense but preserves historical lookup",()=>{
 const a=changeV3Contact(contacts()[0],{ownerId:owner,expectedVersion:1,action:"archive",now:t2});
 assert.deepEqual(searchV3Contacts([a],owner,"alice"),[]);
 assert.equal(searchV3Contacts([a],owner,"ALICE",{includeArchived:true})[0].id,alice);
 assert.throws(()=>validateV3Participants({ownerId:owner,contactRows:[a],participantIds:["self",alice]}),/not available/);
 assert.deepEqual(validateV3Participants({ownerId:owner,contactRows:[a],participantIds:["self",alice],historical:true}),["self",alice]);
 const restored=changeV3Contact(a,{ownerId:owner,expectedVersion:2,action:"restore",now:t3});
 assert.equal(restored.archivedAt,null);assert.equal(restored.version,3);
});
test("V3 contacts: reject cross-account, duplicate IDs and stale or destructive changes",()=>{
 const a=contacts()[0];
 assert.throws(()=>validateV3Contacts([a],other),/owner mismatch/);
 assert.throws(()=>validateV3Contacts([a,a],owner),/Duplicate/);
 assert.throws(()=>changeV3Contact(a,{ownerId:owner,expectedVersion:2,action:"rename",name:"Other",now:t2}),/version conflict/);
 assert.throws(()=>changeV3Contact(a,{ownerId:owner,expectedVersion:1,action:"delete",now:t2}),/deletion/);
 assert.throws(()=>changeV3Contact(a,{ownerId:owner,expectedVersion:1,action:"rename",name:" ",now:t2}),/Invalid contact name/);
 assert.throws(()=>validateV3Participants({ownerId:owner,contactRows:[a],participantIds:["self",bob]}),/not available/);
 assert.throws(()=>validateV3Participants({ownerId:owner,contactRows:[a],participantIds:["self","self"]}),/Invalid participant/);
});
test("V3 command: exact MYR owner expense, merchant payment and debt, no source mutation",()=>{
 const d=draft(),c=ctx(),before=JSON.stringify([d,c]),x=buildV3SplitCreateCommand(d,c);
 assert.equal(x.operationId,uid(7));assert.equal(x.payload.expectedVersion,0);assert.equal(x.payload.kind,"split.create");
 assert.equal(x.computed.personalExpenseMinor,4000);
 assert.equal(x.computed.merchantCashMinor,-8000);
 assert.deepEqual(x.computed.obligations,[{direction:"receivable",contactId:bob,minor:4000}]);
 assert.equal(JSON.stringify([d,c]),before);
});
test("V3 command: fail closed on owner/category/payment method, archive, FX and Activity",()=>{
 const d=draft(),c=ctx();
 assert.throws(()=>buildV3SplitCreateCommand({...d,ownerId:other},c),/owner mismatch/);
 assert.throws(()=>buildV3SplitCreateCommand({...d,category:"Unknown"},c),/category/);
 assert.throws(()=>buildV3SplitCreateCommand(d,{...c,methodIds:[]}),/payment method/);
 assert.throws(()=>buildV3SplitCreateCommand({...d,payments:[d.payments[0],{...d.payments[1],methodId:"BANK"}]},c),/owner accounts/);
 assert.throws(()=>buildV3SplitCreateCommand({...d,currency:"CNY"},c),/complete FX evidence/);
 assert.throws(()=>buildV3SplitCreateCommand({...d,activityId:uid(9)},c),/not implemented/);
 assert.throws(()=>buildV3SplitCreateCommand({...d,date:"2026-12-07"},c),/Future/);
 assert.throws(()=>buildV3SplitCreateCommand({...d,date:"2026-02-30"},c),/Invalid calendar/);
 const archived=changeV3Contact(c.contactRows[0],{ownerId:owner,expectedVersion:1,action:"archive",now:t2});
 assert.throws(()=>buildV3SplitCreateCommand(d,{...c,contactRows:[archived,c.contactRows[1]]}),/not available/);
});
test("V3 command: fingerprint stable under display ordering; distinct financial intent changes hash",async()=>{
 const d=draft(),a=cmd(),b=buildV3SplitCreateCommand({...d,participantIds:[...d.participantIds].reverse(),payments:[...d.payments].reverse(),funding:[...d.funding].reverse()},ctx());
 const hash=await fingerprintV3Command(a,webcrypto);
 assert.match(hash,/^[0-9a-f]{64}$/);
 assert.equal(await fingerprintV3Command(b,webcrypto),hash);
 assert.notEqual(await fingerprintV3Command(buildV3SplitCreateCommand({...d,note:"Different"},ctx()),webcrypto),hash);
 assert.notEqual(await fingerprintV3Command(buildV3SplitCreateCommand({...d,splitId:uid(10)},ctx()),webcrypto),hash);
 await assert.rejects(()=>fingerprintV3Command(a,null),/unavailable/);
});
test("V3 command: identical committed receipt is accepted; mismatched retry never succeeds",async()=>{
 const c=cmd(),fingerprint=await fingerprintV3Command(c,webcrypto);
 const receipt={ownerId:owner,operationId:c.operationId,splitId:c.payload.splitId,kind:"split.create",fingerprint,version:1,status:"committed"};
 assert.equal((await verifyV3CreateReceipt(c,receipt,webcrypto)).splitId,c.payload.splitId);
 for(const patch of [{ownerId:other},{operationId:uid(20)},{splitId:uid(21)},{fingerprint:"0".repeat(64)},{version:2},{status:"pending"},{kind:"split.update"}]){
  await assert.rejects(()=>verifyV3CreateReceipt(c,{...receipt,...patch},webcrypto),/Unverified/);
 }
 const changed=buildV3SplitCreateCommand({...draft(),note:"Retry changed"},ctx());
 await assert.rejects(()=>verifyV3CreateReceipt(changed,receipt,webcrypto),/Unverified/);
});

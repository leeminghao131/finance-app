import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {FINANCE_TEST_PROJECT_URL,FINANCE_PRODUCTION_PROJECT_URL} from "../src/financeSupabaseTarget.js";
import {createV3Contact} from "../src/financeV3Contacts.js";
import {buildV3SplitCreateCommand,fingerprintV3Command} from "../src/financeV3SplitCommand.js";
import {createV3SplitTest,validateV3SavedSplit,loadV3SplitsTest,submitV3FrozenSplitCommandTest} from "../src/financeV3SplitService.js";
const u=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const owner=u(1),other=u(2),friend=u(3),payment=u(4),split=u(5),op=u(6),stamp="2026-12-06T00:00:00.000Z";
const draft=()=>({ownerId:owner,operationId:op,splitId:split,date:"2026-12-05",currency:"MYR",category:"饮食",note:"晚餐 🍜",totalMinor:10001,participantIds:["self",friend],rule:{mode:"equal"},payments:[{id:payment,payerId:"self",methodId:"BANK",minor:10001}],funding:[{paymentId:payment,participantId:friend,minor:5001},{paymentId:payment,participantId:"self",minor:5000}]});
const context=()=>({ownerId:owner,contactRows:[createV3Contact({id:friend,ownerId:owner,name:"Friend",now:stamp})],methodIds:["BANK"],categoryIds:["饮食"],asOfDate:"2026-12-06"});
const args=()=>({target:"test",draft:draft(),context:context(),cryptoProvider:webcrypto});
const make=async()=>{
 const command=buildV3SplitCreateCommand(draft(),context()),fingerprint=await fingerprintV3Command(command,webcrypto);
 return {command,receipt:{ownerId:owner,operationId:op,splitId:split,kind:"split.create",fingerprint,version:1,status:"committed"},row:{id:split,user_id:owner,operation_id:op,version:1,expense_date:"2026-12-05",payload:command.payload,computed:command.computed,fingerprint,created_at:stamp}};
};
function mock({url=FINANCE_TEST_PROJECT_URL,uid=owner,receipt=null,rows=[]}={}){
 const calls=[],client={supabaseUrl:url,auth:{getUser:async()=>({data:{user:{id:uid}},error:null})},rpc:async(name,params)=>{calls.push({name,params});return {data:receipt,error:null};}};
 client.from=table=>{
  assert.equal(table,"finance_v3_splits");
  return {select(columns,options){this.head=options?.head;return this;},eq(key,value){assert.equal(key,"user_id");assert.equal(value,owner);if(this.head)return Promise.resolve({count:rows.length,error:null});return this;},order(){return this;},async range(start,end){return {data:structuredClone(rows.slice(start,end+1)),error:null};}};
 };
 return {client,calls};
}
test("V3 split service never calls RPC for production target or wrong owner",async()=>{
 for(const [m,a] of [[mock({url:FINANCE_PRODUCTION_PROJECT_URL}),args()],[mock(),{...args(),target:"production"}],[mock({uid:other}),args()]]){
  await assert.rejects(()=>createV3SplitTest(m.client,a));assert.equal(m.calls.length,0);
 }
});
test("V3 split create sends only the canonical input and stable operation ID, verifies receipt",async()=>{
 const {receipt,command}=await make(),m=mock({receipt});
 assert.equal((await createV3SplitTest(m.client,args())).fingerprint,receipt.fingerprint);
 assert.deepEqual(m.calls,[{name:"finance_v3_create_split",params:{p_operation_id:op,p_payload:command.payload}}]);
 await assert.rejects(()=>createV3SplitTest(mock({receipt:{...receipt,status:"pending"}}).client,args()),/Unverified/);
 await assert.rejects(()=>createV3SplitTest(mock({receipt:{...receipt,fingerprint:"0".repeat(64)}}).client,args()),/Unverified/);
});
test("V3 split read independently validates server money projections, owner and fingerprint",async()=>{
 const {row}=await make(),before=JSON.stringify(row),x=await validateV3SavedSplit(row,owner,webcrypto);
 assert.equal(x.sourceType,"split");assert.equal(x.computed.personalExpenseMinor,5000);assert.equal(x.computed.receivableMinor,5001);assert.equal(JSON.stringify(row),before);
 for(const patch of [{user_id:other},{version:2},{computed:{...row.computed,personalExpenseMinor:10001}},{fingerprint:"0".repeat(64)},{expense_date:"2026-12-06"},{payload:{...row.payload,note:"Changed"}}]){
  await assert.rejects(()=>validateV3SavedSplit({...row,...patch},owner,webcrypto));
 }
});
test("V3 split snapshot uses complete owner-filtered reads; empty valid snapshot and invalid row distinguished",async()=>{
 const {row}=await make(),a={target:"test",ownerId:owner,cryptoProvider:webcrypto};
 assert.equal((await loadV3SplitsTest(mock({rows:[row]}).client,a)).length,1);
 assert.deepEqual(await loadV3SplitsTest(mock().client,a),[]);
 await assert.rejects(()=>loadV3SplitsTest(mock({rows:[{...row,computed:{}}]}).client,a),/Incomplete/);
});

test("V3 lost ACK replay preserves original command after contact or settings changes; modified intent rejected",async()=>{
 const {command,receipt}=await make(),m=mock({receipt});
 const frozen={target:"test",ownerId:owner,command,expectedFingerprint:receipt.fingerprint,cryptoProvider:webcrypto};
 assert.equal((await submitV3FrozenSplitCommandTest(m.client,frozen)).splitId,split);
 assert.equal((await submitV3FrozenSplitCommandTest(m.client,frozen)).operationId,op);
 assert.deepEqual(m.calls[0],m.calls[1]);
 const tampered={...command,payload:{...command.payload,note:"Changed after first save"}};
 await assert.rejects(()=>submitV3FrozenSplitCommandTest(m.client,{...frozen,command:tampered}),/fingerprint mismatch/);
 assert.equal(m.calls.length,2);
});

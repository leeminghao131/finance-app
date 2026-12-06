import test from "node:test";
import assert from "node:assert/strict";
import {FINANCE_TEST_PROJECT_URL,FINANCE_PRODUCTION_PROJECT_URL} from "../src/financeSupabaseTarget.js";
import {createV3ContactTest,changeV3ContactTest} from "../src/financeV3ContactService.js";
const owner="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002",id="00000000-0000-4000-8000-000000000003";
const stamp="2026-12-06T01:00:00.000Z";
const dbRow={id,user_id:owner,name:"Alice",version:1,created_at:stamp,updated_at:stamp,archived_at:null};
const ctx={target:"test",ownerId:owner,id,name:" Alice "};
const mock=({url=FINANCE_TEST_PROJECT_URL,user=owner,reply=dbRow}={})=>{
 const calls=[];
 const client={supabaseUrl:url,auth:{getUser:async()=>({data:{user:{id:user}},error:null})},
 rpc:(name,args)=>{calls.push({name,args});return {single:async()=>({data:reply,error:null})};}};
 return {client,calls};
};
test("V3 contact service refuses Production URL, non-test tier and mismatched authenticated identity before any RPC",async()=>{
 for(const [m,c] of [[mock({url:FINANCE_PRODUCTION_PROJECT_URL}),ctx],[mock(),{...ctx,target:"production"}],[mock({user:other}),ctx]]){
  await assert.rejects(()=>createV3ContactTest(m.client,c));
  assert.equal(m.calls.length,0);
 }
});
test("V3 contact service sends stable ID and expected owner, rejects unverifiable returned row",async()=>{
 const m=mock(),row=await createV3ContactTest(m.client,ctx);
 assert.equal(row.id,id);assert.equal(row.name,"Alice");
 assert.deepEqual(m.calls,[{name:"finance_v3_create_contact",args:{p_expected_owner:owner,p_id:id,p_name:"Alice"}}]);
 for(const reply of [{...dbRow,user_id:other},{...dbRow,name:"Wrong"},{...dbRow,version:2},null])
  await assert.rejects(()=>createV3ContactTest(mock({reply}).client,ctx));
});
test("V3 contact update is owner- and version-filtered; zero updated rows fail closed",async()=>{
 const contact={id,ownerId:owner,name:"Alice",version:1,createdAt:stamp,updatedAt:stamp,archivedAt:null};
 const request={target:"test",ownerId:owner,contact,expectedVersion:1,action:"rename",name:"Alice Lee"};
 for(const reply of [{...dbRow,name:"Alice Lee",version:2},null]){
  const calls=[],m=mock();
  const chain={update(v){calls.push(["update",v]);return this;},eq(k,v){calls.push([k,v]);return this;},select(){return this;},async maybeSingle(){return {data:reply,error:null};}};
  m.client.from=t=>{calls.push(["table",t]);return chain;};
  if(reply)assert.equal((await changeV3ContactTest(m.client,request)).version,2);
  else await assert.rejects(()=>changeV3ContactTest(m.client,request),/version conflict/);
  assert.deepEqual(calls,[["table","finance_v3_contacts"],["update",{version:2,name:"Alice Lee"}],["user_id",owner],["id",id],["version",1]]);
 }
});

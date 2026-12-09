import test from "node:test";
import assert from "node:assert/strict";
import {FINANCE_TEST_PROJECT_URL,FINANCE_PRODUCTION_PROJECT_URL,FINANCE_CANONICAL_PRODUCTION_HOST} from "../src/financeSupabaseTarget.js";
import {FINANCE_ACTIVITY_CLIENT_INFO,registerProductionActivityClient,isProductionActivityClient,isFinanceActivityProtocolClient,requireProductionActivityRelease,pinFinanceReadClient} from "../src/financeActivityReleaseTarget.js";
import {fetchFinanceSnapshot,tryAtomicFinanceSnapshotTest} from "../src/financeCloudService.js";
const owner="00000000-0000-4000-8000-000000000001";
const context={vercelEnvironment:"production",hostname:FINANCE_CANONICAL_PRODUCTION_HOST,supabaseUrl:FINANCE_PRODUCTION_PROJECT_URL,hasAnonKey:true};
test("release target retains exact canonical production and independent TEST allowlists",()=>{
 const client={supabaseUrl:FINANCE_PRODUCTION_PROJECT_URL};
 assert.equal(isFinanceActivityProtocolClient(client),false);
 assert.throws(()=>registerProductionActivityClient(client,{...context,vercelEnvironment:"preview"}),/Unverified/);
 assert.throws(()=>registerProductionActivityClient(client,{...context,hostname:"preview.example"}),/Unverified/);
 assert.throws(()=>registerProductionActivityClient(client,{...context,hasAnonKey:false}),/Unverified/);
 assert.equal(isFinanceActivityProtocolClient({supabaseUrl:FINANCE_TEST_PROJECT_URL}),true);
 assert.equal(registerProductionActivityClient(client,context),client);
 assert.equal(isProductionActivityClient(client),true);
 assert.equal(FINANCE_ACTIVITY_CLIENT_INFO,"mh-finance/activity-split-v1");
});
test("production release gate requires an exact true server receipt and pins login",async()=>{
 let response={data:false,error:null},calls=0;
 const client=registerProductionActivityClient({supabaseUrl:FINANCE_PRODUCTION_PROJECT_URL,rpc(name,args){calls++;assert.equal(name,"finance_activity_release_capability");assert.equal(args.p_owner,owner);return{setHeader(k,v){assert.equal(k,"Authorization");assert.equal(v,"Bearer synthetic");return Promise.resolve(response);}};}},context);
 await assert.rejects(()=>requireProductionActivityRelease(client,owner,"synthetic"),/not enabled/);
 response={data:true,error:null};await requireProductionActivityRelease(client,owner,"synthetic");
 response={error:{code:"PGRST202"}};await assert.rejects(()=>requireProductionActivityRelease(client,owner,"synthetic"),/not enabled/);
 assert.equal(calls,3);
});
test("unregistered production cannot read a split-free ledger",async()=>{
 await assert.rejects(()=>fetchFinanceSnapshot({supabaseUrl:FINANCE_PRODUCTION_PROJECT_URL},owner),/Unverified production/);
});
test("production missing snapshot is never a legacy fallback",async()=>{
 let response={error:{code:"PGRST202",message:"Could not find finance_pr103_verified_snapshot"}};
 const client=registerProductionActivityClient({supabaseUrl:FINANCE_PRODUCTION_PROJECT_URL,auth:{getSession:async()=>({data:{session:{user:{id:owner},access_token:"synthetic"}}}),getUser:async()=>({data:{user:{id:owner}}})},rpc(name){return{setHeader:async()=>name==="finance_activity_release_capability"?{data:true,error:null}:response};}},context);
 await assert.rejects(()=>tryAtomicFinanceSnapshotTest(client,owner),/snapshot is missing/);
 response={error:{code:"54000",message:"PR103 atomic snapshot capacity exceeded"}};
 assert.equal(await tryAtomicFinanceSnapshotTest(client,owner),null);
});
test("production capacity fallback pins every count and page to original token",()=>{
 const seen=[];
 const client=registerProductionActivityClient({supabaseUrl:FINANCE_PRODUCTION_PROJECT_URL,from(table){return{select(...args){return{setHeader(k,v){seen.push([table,args,k,v]);return this;}};}};}},context);
 const pinned=pinFinanceReadClient(client,"synthetic");
 pinned.from("records").select("id",{head:true,count:"exact"});
 pinned.from("finance_activity_split_entries").select("id,version");
 assert.deepEqual(seen.map(x=>[x[0],x[2],x[3]]),[["records","Authorization","Bearer synthetic"],["finance_activity_split_entries","Authorization","Bearer synthetic"]]);
 assert.throws(()=>pinFinanceReadClient({supabaseUrl:FINANCE_PRODUCTION_PROJECT_URL},"synthetic"),/Unverified/);
});

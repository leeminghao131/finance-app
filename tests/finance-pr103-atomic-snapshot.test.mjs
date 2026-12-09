import test from "node:test";
import assert from "node:assert/strict";
import {validateAtomicFinanceSnapshot,tryAtomicFinanceSnapshotTest} from "../src/financeCloudService.js";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";
const owner="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002";
const tables=["records","transfers","finance_activities","finance_activity_links","finance_claims","finance_claim_repayments","finance_activity_split_entries","monthly_budgets"];
function wire(){
 const w={schema:1,ownerId:owner,settingsRow:null,counts:{}};
 for(const t of tables){w[t]=[];w.counts[t]=0;}
 w.records=[{id:12,user_id:owner,type:"expense",amount:24.55,category:"Food",method:"BANK",note:"synthetic",date:"2026-12-08",version:1,deleted_at:null}];
 w.counts.records=1;return w;
}
test("Atomic snapshot verifies every table count, owner and version; never accepts a partial ledger",()=>{
 const w=wire();
 assert.equal(validateAtomicFinanceSnapshot(w,owner).records[0].amount,24.55);
 assert.throws(()=>validateAtomicFinanceSnapshot({...w,counts:{...w.counts,records:2}},owner),/Incomplete/);
 assert.throws(()=>validateAtomicFinanceSnapshot({...w,records:[{...w.records[0],user_id:other}]},owner),/wrong-owner/);
 assert.throws(()=>validateAtomicFinanceSnapshot({...w,records:[{...w.records[0],version:0}]},owner),/revision/);
 assert.throws(()=>validateAtomicFinanceSnapshot({...w,ownerId:other},owner),/owner/);
});
test("Atomic snapshot uses verified TEST owner and falls back only for old server or explicit cap",async()=>{
 let response={data:wire(),error:null},calls=0;
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getSession:async()=>({data:{session:{user:{id:owner},access_token:"synthetic"}}}),getUser:async()=>({data:{user:{id:owner}}})},rpc:()=>{calls++;return {setHeader:async()=>response};}};
 assert.equal((await tryAtomicFinanceSnapshotTest(client,owner)).records.length,1);
 response={error:{code:"54000",message:"PR103 atomic snapshot capacity exceeded"}};assert.equal(await tryAtomicFinanceSnapshotTest(client,owner),null);
 response={error:{code:"42501",message:"Permission denied"}};await assert.rejects(()=>tryAtomicFinanceSnapshotTest(client,owner),e=>e.code==="42501"&&e.message==="Permission denied");
 response={error:{code:"PGRST202",message:"Could not find finance_pr103_verified_snapshot"}};assert.equal(await tryAtomicFinanceSnapshotTest(client,owner),null);
 assert.equal(await tryAtomicFinanceSnapshotTest(client,owner),null);assert.equal(calls,4);
});

test("B10: absent snapshot capability is retried after bounded cache, not until page reload",async()=>{
 let response={error:{code:"PGRST202",message:"Could not find finance_pr103_verified_snapshot"}},clock=1000,calls=0;
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getSession:async()=>({data:{session:{user:{id:owner},access_token:"synthetic"}}}),getUser:async()=>({data:{user:{id:owner}}})},rpc:()=>{calls++;return {setHeader:async()=>response};}};
 assert.equal(await tryAtomicFinanceSnapshotTest(client,owner,()=>clock),null);
 response={data:wire(),error:null};clock+=59000;
 assert.equal(await tryAtomicFinanceSnapshotTest(client,owner,()=>clock),null);
 clock+=1001;assert.equal((await tryAtomicFinanceSnapshotTest(client,owner,()=>clock)).records.length,1);assert.equal(calls,2);
});

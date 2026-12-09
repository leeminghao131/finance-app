// QA only. Never runs as part of npm test or on a hosted Supabase project.
// This fixture uses the exact locked SDK and the reviewed release SQL.
import assert from "node:assert/strict";
import {readFileSync,realpathSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {createClient} from "@supabase/supabase-js";
import {FINANCE_ACTIVITY_CLIENT_INFO} from "../../src/financeActivityReleaseTarget.js";
import {validateAtomicFinanceSnapshot} from "../../src/financeCloudService.js";

assert.equal(process.env.CI,"true","Only a disposable CI runner may run this fixture");
const statusPath=realpathSync(process.env.QA_LOCAL_STATUS_FILE);
assert.ok(statusPath.startsWith(realpathSync(process.env.RUNNER_TEMP)+"/"),"Local status file must be in the ephemeral runner");
const status=JSON.parse(readFileSync(statusPath,"utf8"));
const endpoint=new URL(status.API_URL??"");
assert.ok(["localhost","127.0.0.1"].includes(endpoint.hostname)&&endpoint.protocol==="http:"&&endpoint.port==="54321"&&!endpoint.username&&!endpoint.password&&endpoint.pathname==="/","Refuse all non-local endpoints");
const url=endpoint.origin,key=status.ANON_KEY||status.PUBLISHABLE_KEY;
assert.ok(typeof key==="string"&&key.length>20,"Local browser key required");
const container=process.env.FAKE_ONLY_CONTAINER;
assert.match(container??"",/^[a-f0-9]{12,64}$/);
const name=execFileSync("docker",["inspect","--format","{{.Name}}",container],{encoding:"utf8"}).trim();
assert.equal(name,"/supabase_db_finance-fake-db","Refuse all non-fixture database containers");
const localFetch=(input,init={})=>{
 const destination=new URL(typeof input==="string"||input instanceof URL?input:input.url);
 assert.equal(destination.origin,url,"Refuse all non-local fetches");
 return fetch(input,{...init,redirect:"error",signal:init.signal??AbortSignal.timeout(15000)});
};
function sql(statement){
 execFileSync("docker",["exec","-i","-e","PGPASSWORD=postgres",container,"psql","-h","localhost","-U","postgres","-d","postgres","-X","-q","-v","ON_ERROR_STOP=1"],{input:statement,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:30000});
}
function browser({version=true,token}={}){
 return createClient(url,key,{
  ...(token?{accessToken:async()=>token}:{}),
  global:{fetch:localFetch,headers:version?{"X-Client-Info":FINANCE_ACTIVITY_CLIENT_INFO}:{}},
  auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}
 });
}
function ok(res,label){
 if(res.error)throw Error(label+" failed: "+(res.error.code??res.error.status??"unknown")+" "+res.error.message);
 return res.data;
}
function rpc(client,name,args,token){
 const call=client.rpc(name,args);
 assert.equal(typeof call.setHeader,"function","Locked SDK must support original-token binding");
 return call.setHeader("Authorization","Bearer "+token);
}
async function person(){
 const client=browser(),email="mh-qa-"+randomUUID()+"@example.com",password="Qa-"+randomUUID()+"!a9";
 const result=ok(await client.auth.signUp({email,password}),"Fictional local sign-up");
 assert.ok(result.session&&result.user?.id,"Disposable Auth must issue a local session");
 const token=result.session.access_token;
 const user=ok(await client.auth.getUser(token),"Local Auth token verification").user;
 assert.equal(user.id,result.user.id);
 return {client,id:user.id,token};
}
async function oldRequest(person,path,method="GET",body,oldHeader){
 const headers={apikey:key,Authorization:"Bearer "+person.token,"Content-Type":"application/json"};
 if(oldHeader)headers["X-Client-Info"]=oldHeader;
 return localFetch(url+"/rest/v1/"+path,{method,headers,...(body?{body:JSON.stringify(body)}:{})});
}
async function denied(response,label){
 const body=await response.json();
 assert.equal(response.status,403,label+" must be an explicit forbidden response");
 assert.equal(body.code,"42501",label+" must be the compatibility/permission error, not a silent empty result");
 assert.match(body.message,/Finance version is no longer compatible/);
}
async function poll(test,label){
 let last;
 for(let i=0;i<30;i++){
  try{return await test();}catch(e){last=e;await delay(1000);}
 }
 throw Error(label+" did not become ready: "+last?.message);
}
const date=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
function payload(owner,amount,type="expense"){
 return {user_id:owner,type,amount,category:type==="income"?"Salary":"饮食",method:"BANK",note:"Fictional HTTP QA",date};
}
sql("NOTIFY pgrst, 'reload schema';");
const a=await person(),b=await person();
assert.notEqual(a.id,b.id);
const other=browser({token:a.token});
const legacy=browser({version:false,token:a.token});
const initial=await poll(async()=>{
 const row=await a.client.from("records").select("id").eq("user_id",a.id);
 return ok(row,"New SDK baseline schema");
},"Baseline schema");
assert.deepEqual(initial,[]);
const baseA=ok(await a.client.from("records").insert({...payload(a.id,2000,"income"),client_request_id:randomUUID()}).select("id,amount").single(),"Create fictional A income");
const baseB=ok(await b.client.from("records").insert({...payload(b.id,33.33),client_request_id:randomUUID()}).select("id,amount").single(),"Create fictional B expense");
assert.equal(Number(baseA.amount),2000);
assert.equal(Number(baseB.amount),33.33);
assert.equal((await oldRequest(a,"records?select=id")).status,200,"Legacy reads work before activation");
assert.equal(ok(await legacy.from("records").select("id"),"Legacy SDK before cutover").length,1);
console.log("PASS: two actual local Auth sessions; exact locked SDK; legacy reads work before the cutover");

// Exercise current production protocol (without the marker) after Stage 1.
// Separate fictional user keeps the original two-user assertions intact.
const c=await person(),old=browser({version:false,token:c.token});
assert.equal(ok(await rpc(c.client,"finance_activity_release_capability",{p_owner:c.id},c.token),"Stage1 capability"),false,"New protocol must remain disabled until cutover");
const cols="id,user_id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider";
const oldActCols="id,user_id,title,budget,status,started_on,ended_on,version,created_at,updated_at";
let act=ok(await old.from("finance_activities").insert({user_id:c.id,title:"Legacy Activity QA",budget:200,status:"active",started_on:date}).select(oldActCols).single(),"Legacy Activity insert");
let rec=ok(await old.from("records").insert({...payload(c.id,24.55),client_request_id:randomUUID()}).select(cols).single(),"Legacy Expense insert");
let link=ok(await old.from("finance_activity_links").insert({user_id:c.id,record_id:rec.id,activity_id:act.id}).select("id,version,record_id,activity_id,removed_at").single(),"Legacy link insert");
rec=ok(await old.from("records").update({amount:25.55}).eq("id",rec.id).eq("user_id",c.id).eq("version",rec.version).is("deleted_at",null).select(cols).single(),"Legacy linked record edit");
assert.equal(Number(rec.amount),25.55);
rec=ok(await old.from("records").update({deleted_at:new Date().toISOString()}).eq("id",rec.id).eq("version",rec.version).is("deleted_at",null).select(cols).single(),"Legacy soft delete");
assert.ok(rec.deleted_at);
rec=ok(await old.from("records").update({deleted_at:null}).eq("id",rec.id).eq("version",rec.version).not("deleted_at","is",null).select(cols).single(),"Legacy restore");
assert.equal(rec.deleted_at,null);assert.equal(Number(rec.amount),25.55);
link=ok(await old.from("finance_activity_links").update({removed_at:new Date().toISOString(),version:link.version+1,updated_at:new Date().toISOString()}).eq("id",link.id).eq("version",link.version).select("id,version,record_id,activity_id,removed_at").single(),"Legacy unlink");
link=ok(await old.from("finance_activity_links").update({removed_at:null,version:link.version+1,updated_at:new Date().toISOString()}).eq("id",link.id).eq("version",link.version).select("id,version,record_id,activity_id,removed_at").single(),"Legacy relink");
act=ok(await old.from("finance_activities").update({status:"paused",version:act.version+1,updated_at:new Date().toISOString(),ended_on:null}).eq("id",act.id).eq("version",act.version).select(oldActCols).single(),"Legacy Activity pause");
act=ok(await old.from("finance_activities").update({status:"finished",version:act.version+1,updated_at:new Date().toISOString(),ended_on:date}).eq("id",act.id).eq("version",act.version).select(oldActCols).single(),"Legacy Activity finish");
assert.equal(act.status,"finished");
const inc=ok(await old.from("records").insert({...payload(c.id,100,"income"),client_request_id:randomUUID()}).select(cols).single(),"Legacy Income");
assert.equal(Number(inc.amount),100);
const transfer=ok(await old.from("transfers").insert({user_id:c.id,from_method:"CASH",to_method:"BANK",amount:50,date,note:"Fictional legacy transfer",client_request_id:randomUUID()}).select("id,amount,version").single(),"Legacy transfer");
assert.equal(Number(transfer.amount),50);
const settings=ok(await old.from("user_settings").insert({user_id:c.id,category_budgets:{"饮食":300}}).select("user_id,version,category_budgets").single(),"Legacy settings insert");
const saved=ok(await old.from("user_settings").update({category_budgets:{"饮食":350},version:settings.version+1}).eq("user_id",c.id).eq("version",settings.version).select("category_budgets").single(),"Legacy settings edit");
assert.equal(saved.category_budgets["饮食"],350);
assert.equal(ok(await old.from("records").select("id"),"Legacy ledger read").length,2);
assert.deepEqual(ok(await old.from("records").select("id").eq("user_id",a.id),"Legacy owner isolation"),[]);
console.log("PASS: after exact Stage1, legacy Income/Expense, linked edit, soft delete/restore, unlink/relink, Activity pause/finish, transfer, settings and RLS work; new capability false");

// Stage 2 is deliberately separate; only this disposable fixture activates it.
sql("BEGIN; ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.finance_activity_protocol_pre_request'; NOTIFY pgrst, 'reload config'; NOTIFY pgrst, 'reload schema'; COMMIT;");
await poll(async()=>{
 const res=await rpc(a.client,"finance_activity_release_capability",{p_owner:a.id},a.token);
 assert.equal(ok(res,"Activated capability"),true);
 await denied(await oldRequest(a,"records?select=id"),"Legacy no-header read");
},"Local gateway cutover");
await denied(await oldRequest(a,"records?select=id","GET",undefined,"supabase-js-web/2.119.0"),"Legacy SDK header read");
await denied(await oldRequest(a,"records","POST",{...payload(a.id,999),client_request_id:randomUUID()}),"Legacy insert");
await denied(await oldRequest(a,"records?id=eq."+baseA.id,"PATCH",{amount:999}),"Legacy update");
await denied(await oldRequest(a,"rpc/finance_pr103_verified_snapshot","POST",{p_owner:a.id}),"Legacy snapshot");
const oldSdk=await legacy.from("records").select("id");
assert.equal(oldSdk.status,403);
assert.equal(oldSdk.error?.code,"42501");
const oldHead=await legacy.from("records").select("id",{count:"exact",head:true});
assert.equal(oldHead.status,403);
assert.ok(oldHead.error);
assert.equal(ok(await a.client.auth.getUser(a.token),"Auth survives REST-only cutover").user.id,a.id);
console.log("PASS: actual PostgREST reload; old/no-header reads, writes, snapshot and HEAD counts explicitly denied; Auth remains usable");

const origin="http://127.0.0.1:4173";
const cors=await localFetch(url+"/rest/v1/records",{method:"OPTIONS",headers:{
 Origin:origin,"Access-Control-Request-Method":"POST",
 "Access-Control-Request-Headers":"apikey,authorization,content-type,x-client-info,prefer"
}});
assert.ok(cors.ok,"Gateway CORS preflight must succeed");
assert.ok([origin,"*"].includes(cors.headers.get("access-control-allow-origin")));
const allowed=(cors.headers.get("access-control-allow-headers")??"").toLowerCase().split(",").map(x=>x.trim());
for(const h of ["authorization","apikey","content-type","x-client-info","prefer"])assert.ok(allowed.includes(h)||(h!=="authorization"&&allowed.includes("*")),"CORS header not allowed: "+h);
console.log("PASS: local gateway OPTIONS/CORS allows actual browser request headers (not a real device/browser test)");

assert.equal(ok(await rpc(a.client,"finance_activity_release_capability",{p_owner:b.id},a.token),"Wrong-owner capability"),false);
const unauthorized=await rpc(a.client,"finance_pr103_verified_snapshot",{p_owner:b.id},a.token);
assert.equal(unauthorized.error?.code,"42501");
const cross=ok(await a.client.from("records").select("id").eq("user_id",b.id),"Cross-owner RLS read");
assert.deepEqual(cross,[]);
const anonymous=browser();
const publicRead=await anonymous.from("records").select("id");
assert.ok(publicRead.error||publicRead.data?.length===0,"Anonymous data leak");
const anonCap=await anonymous.rpc("finance_activity_release_capability",{p_owner:a.id});
assert.ok(anonCap.error,"Anonymous capability RPC must not be executable");
console.log("PASS: real HTTP RLS, wrong-owner capability/snapshot and anonymous access checks");

const activity=ok(await a.client.from("finance_activities").insert({user_id:a.id,title:"Fictional HTTP activity",status:"active",started_on:date}).select("id,version").single(),"Create fictional activity");
const atomicArgs={p_id:randomUUID(),p_activity:activity.id,p_activity_version:activity.version,p_payload:payload(a.id,24.55)};
const atomic=[await rpc(a.client,"finance_activity_create_expense_atomic",atomicArgs,a.token),await rpc(other,"finance_activity_create_expense_atomic",atomicArgs,a.token)].map(x=>ok(x,"Idempotent atomic expense"));
assert.equal(atomic[0].record.id,atomic[1].record.id);
assert.equal(Number(atomic[0].record.amount),24.55);
assert.equal(atomic[0].link.id,atomic[1].link.id);
assert.equal(String(atomic[0].link.record_id),String(atomic[0].record.id));
const friend=randomUUID(),bill={activityId:activity.id,date,currency:"MYR",foreignDigits:2,foreignMinor:20000,totalMinor:20000,rate:null,rateDate:null,rateSource:null,category:"饮食",note:"Fictional dinner",payerId:"self",method:"BANK",mode:"equal",shares:[{id:"self",name:"Me",foreignMinor:10000,myrMinor:10000},{id:friend,name:"Friend",foreignMinor:10000,myrMinor:10000}],personalMinor:10000,cashMinor:20000};
const splitArgs={p_id:randomUUID(),p_kind:"expense",p_payload:bill};
const exactRetry=(await Promise.all([rpc(a.client,"finance_activity_split_save",splitArgs,a.token),rpc(other,"finance_activity_split_save",splitArgs,a.token)])).map(x=>ok(x,"Concurrent exact split retry"));
assert.equal(exactRetry[0].id,exactRetry[1].id);
const duplicate=await rpc(other,"finance_activity_split_save",{...splitArgs,p_id:randomUUID()},a.token);
assert.match(duplicate.error?.message??"",/Possible duplicate/);
const snapshot=ok(await rpc(a.client,"finance_pr103_verified_snapshot",{p_owner:a.id},a.token),"Complete verified snapshot");
const checked=validateAtomicFinanceSnapshot(snapshot,a.id);
assert.equal(checked.records.length,2);
assert.equal(checked.activityLinks.length,1);
assert.equal(checked.splitEntries.length,1);
assert.equal(snapshot.records.find(row=>row.id===baseA.id)?.amount,2000);
const pinned=a.client.from("records").select("id",{count:"exact",head:true});
assert.equal(typeof pinned.setHeader,"function");
const counted=await pinned.setHeader("Authorization","Bearer "+a.token).eq("user_id",a.id);
assert.ifError(counted.error);
assert.equal(counted.count,2);
const bSnapshot=ok(await rpc(b.client,"finance_pr103_verified_snapshot",{p_owner:b.id},b.token),"Owner B verified snapshot");
assert.equal(bSnapshot.counts.records,1);
assert.equal(Number(bSnapshot.records[0].amount),33.33);
assert.equal(bSnapshot.counts.finance_activity_split_entries,0);
assert.equal(bSnapshot.counts.finance_activity_links,0);
await denied(await oldRequest(a,"records?select=id"),"Old client after real split");
console.log("PASS: exact retry, concurrent split deduplication, atomic Expense/link, complete owner snapshot, pinned HEAD count and unchanged existing A/B amounts");
console.log("LOCAL HTTP QUALIFICATION PASSED. No shared TEST or Production connection; managed browser/PWA, Realtime and real-device tests remain required.");

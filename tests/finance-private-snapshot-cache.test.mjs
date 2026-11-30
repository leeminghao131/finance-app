import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {validSnapshotEnvelope,sealFinanceSnapshot,openFinanceSnapshot,SNAPSHOT_TTL} from "../src/financePrivateSnapshotCache.js";
import {financeReadOnlyView} from "../src/financeReadOnlyView.js";
const snapshot={records:[{id:"test",amount:20,type:"income",date:"2026-11-01"}],deletedRecords:[],transfers:[],deletedTransfers:[],settingsRow:{opening_balances:{CASH:10}},monthRows:[],activities:[],activityLinks:[],claims:[],repayments:[]};
const value={schema:1,owner:"fake-owner-a",verifiedAt:Date.now(),asOf:"2026-11-30",snapshot};
test("encrypted snapshot authenticated to owner, version and expiry",async()=>{
  const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const sealed=await sealFinanceSnapshot(value,key,value.owner,"epoch");
  assert.equal(key.extractable,false);
  const grant={...sealed,key,owner:value.owner,epoch:"epoch"};
  assert.deepEqual(await openFinanceSnapshot(grant,value.owner,value.verifiedAt),value);
  assert.equal(await openFinanceSnapshot(grant,"fake-owner-b",value.verifiedAt),null);
  assert.equal(await openFinanceSnapshot(grant,value.owner,value.verifiedAt+SNAPSHOT_TTL),null);
  await assert.rejects(openFinanceSnapshot({...grant,epoch:"other"},value.owner,value.verifiedAt));
  const tamper=new Uint8Array(sealed.ciphertext);tamper[0]^=1;
  await assert.rejects(openFinanceSnapshot({...grant,ciphertext:tamper.buffer},value.owner,value.verifiedAt));
});
test("readonly snapshot preserves actual amount and cutoff",()=>{
  const future={id:"future",type:"expense",amount:500,date:"2026-12-01"};
  const v=financeReadOnlyView({...value,snapshot:{...snapshot,records:[...snapshot.records,future]}});
  assert.equal(v.total,30);assert.equal(v.income,20);assert.equal(v.expense,0);
  assert.equal(validSnapshotEnvelope(value,"other"),false);
});
test("persistent cache remains distinct from authoritative ledger and only TEST opt-in",()=>{
  const app=readFileSync(new URL("../src/App.jsx",import.meta.url),"utf8");
  const hook=readFileSync(new URL("../src/useFinanceReadOnlyCache.js",import.meta.url),"utf8");
  const view=readFileSync(new URL("../src/FinanceReadOnlySnapshot.jsx",import.meta.url),"utf8");
  assert.match(app,/useFinanceReadOnlyCache\(\{enabled:isTestEnvironment/);
  assert.match(app,/setRecords\(snapshot.records\)/);
  assert.match(hook,/client.auth.getUser\(\)/);
  assert.doesNotMatch(hook,/setRecords|\.from\(|\.insert\(/);
  assert.doesNotMatch(view,/onSave|onDelete|onUpdate|supabase/);
});

import test from "node:test";
import assert from "node:assert/strict";
import {loadEveryOwnedRow} from "../src/financeData.js";
import {canUseFinanceDelta,planFinanceDelta,readDeltaOwnedRows} from "../src/financeIncrementalRead.js";
const row=(i,version=1)=>({id:String(i).padStart(6,"0"),version,created_at:"2026-11-01T00:00:00Z",updated_at:"2026-11-0"+version+"T00:00:00Z",amount:12.34,type:"expense",category:"饮食",method:"CASH",note:"synthetic expense "+i+" x".repeat(20),date:"2026-11-01",deleted_at:null});
function mock(rows){
  const stats={requests:0,bytes:0,fullRows:0};
  const client={from(){let fields,head=false,ids=null,range=null;const q={
    select(c,o={}){fields=c.split(",");head=Boolean(o.head);return q},
    eq(k,v){assert.equal(k,"user_id");assert.equal(v,"owner");return q},
    in(k,v){assert.equal(k,"id");ids=v;return q},
    order(){return q},range(a,b){range=[a,b];return q},
    then(resolve){stats.requests++;let rs=rows.filter(r=>!ids||ids.includes(r.id));
      if(head)return Promise.resolve({count:rs.length,error:null}).then(resolve);
      if(range)rs=rs.slice(range[0],range[1]+1);
      const data=rs.map(r=>Object.fromEntries(fields.map(k=>[k,r[k]])));
      stats.bytes+=Buffer.byteLength(JSON.stringify(data));if(fields.includes("amount"))stats.fullRows+=data.length;
      return Promise.resolve({data,error:null}).then(resolve);}
  };return q}};
  return {client,stats};
}
test("cache is owner-scoped and cannot skip the periodic full read",()=>{
  const c={owner:"owner",fullAt:1000,rows:{}};
  assert.equal(canUseFinanceDelta(c,"owner",1001),true);
  assert.equal(canUseFinanceDelta(c,"other",1001),false);
  assert.equal(canUseFinanceDelta(c,"owner",301000),false);
  assert.equal(canUseFinanceDelta(c,"owner",999),false);
});
test("missing ID, rollback, duplicates and mass changes never silently reconcile",()=>{
  const old=[row(1),row(2)];
  assert.equal(planFinanceDelta(old,[row(1)]),null);
  assert.equal(planFinanceDelta([row(1,2)],[row(1)]),null);
  assert.throws(()=>planFinanceDelta(old,[row(1),row(1)]),/Duplicate/);
  assert.equal(planFinanceDelta(Array.from({length:50},(_,i)=>row(i)),Array.from({length:50},(_,i)=>row(i,2))),null);
});
test("unchanged/edited/soft deleted/restored/new rows compare equal to complete read",async()=>{
  const old=Array.from({length:700},(_,i)=>row(i));
  old[6]={...old[6],deleted_at:"2026-11-01"};
  const next=old.map(r=>({...r}));
  next[4]={...row(4,2),amount:99.98};
  next[5]={...row(5,2),deleted_at:"2026-11-02"};
  next[6]=row(6,2);next.push(row(700));
  const columns=Object.keys(old[0]).join(",");
  const a=mock(next),b=mock(next);
  assert.deepEqual(await readDeltaOwnedRows(a.client,"records",columns,"owner",old),await loadEveryOwnedRow(b.client,"records",columns,"owner"));
  assert.equal(a.stats.fullRows,8);
  assert.equal(await readDeltaOwnedRows(a.client,"finance_activities",columns,"owner",old),null);
});
test("synthetic wire-byte comparison for 700 / 5000 / 10000 rows",async()=>{
  for(const n of [700,5000,10000]){
    const old=Array.from({length:n},(_,i)=>row(i));
    const next=old.slice();next[3]={...row(3,2),amount:123.45};
    const a=mock(next),b=mock(next),columns=Object.keys(old[0]).join(",");
    const x=await readDeltaOwnedRows(a.client,"records",columns,"owner",old);
    const y=await loadEveryOwnedRow(b.client,"records",columns,"owner");
    assert.deepEqual(x,y);assert.equal(a.stats.fullRows,2);assert.ok(a.stats.bytes<b.stats.bytes);
    console.log("SMART_SYNC_BENCHMARK "+JSON.stringify({rows:n,old:b.stats,new:a.stats,scope:"initial records-table scan only, synthetic JSON bytes, excludes HTTP headers and cross-table verification"}));
  }
});

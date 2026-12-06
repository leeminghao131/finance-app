import test from "node:test";
import assert from "node:assert/strict";
import {planV3NativeAllocations} from "../src/financeV3NativeDebt.js";
const ownerId="owner",contactId="friend",date="2026-12-06";
const debt=(key,direction,book,nominal,extra={})=>({key,ownerId,contactId,activityId:null,currency:"MYR",direction,date:"2026-12-01",originalMinor:book,outstandingMinor:book,version:2,native:{currency:"CNY",originalMinor:nominal,outstandingMinor:nominal,agreedOn:"2026-12-02"},...extra});
const a=debt("a","receivable",1800,3000),b=debt("b","receivable",900,2000),c=debt("c","payable",700,1000);
const allocation=(d,foreignMinor)=>({debtKey:d.key,foreignMinor,expectedVersion:d.version});
const plan=(overrides={})=>planV3NativeAllocations({obligations:[a,b,c],allocations:[allocation(a,1000),allocation(b,2000)],ownerId,contactId,currency:"CNY",date,kind:"settlement",direction:"receivable",actualMyrMinor:1550,...overrides});
test("Native multi-debt planning releases each separate MYR book basis and records only actual cash",()=>{
 const before=structuredClone([a,b,c]),p=plan();
 assert.equal(p.receiveForeignMinor,3000);assert.equal(p.receiveBookMinor,1500);
 assert.equal(p.cashMinor,1550);assert.equal(p.gainMinor,50);
 assert.deepEqual(p.rows.map(r=>[r.remainingForeignMinor,r.remainingMyrMinor]),[[2000,1200],[0,0]]);
 assert.deepEqual([a,b,c],before);
 const payable=plan({direction:"payable",allocations:[allocation(c,1000)],actualMyrMinor:750});
 assert.equal(payable.cashMinor,-750);assert.equal(payable.gainMinor,-50);
});
test("Native same-currency offset matches nominal units rather than unequal MYR book bases",()=>{
 const p=plan({kind:"offset",direction:null,actualMyrMinor:0,allocations:[allocation(a,1000),allocation(c,1000)]});
 assert.equal(p.receiveForeignMinor,1000);assert.equal(p.payForeignMinor,1000);
 assert.equal(p.receiveBookMinor,600);assert.equal(p.payBookMinor,700);
 assert.equal(p.cashMinor,0);assert.equal(p.gainMinor,100);
 assert.throws(()=>plan({kind:"offset",direction:null,actualMyrMinor:0,allocations:[allocation(a,999),allocation(c,1000)]}),/equal opposite/);
});
test("Native plan fails closed for duplicate, stale, foreign-owner, different currency, future and cross-Activity debt",()=>{
 assert.throws(()=>plan({allocations:[allocation(a,1000),allocation(a,1000)]}),/unique/);
 assert.throws(()=>plan({allocations:[{...allocation(a,1000),expectedVersion:1}]}),/version/);
 assert.throws(()=>plan({obligations:[a,{...b,ownerId:"another"},c]}),/owner/);
 assert.throws(()=>plan({obligations:[a,{...b,native:{...b.native,currency:"JPY"}},c]}),/currency/);
 assert.throws(()=>plan({obligations:[a,{...b,native:{...b.native,agreedOn:"2026-12-07"}},c]}),/date/);
 assert.throws(()=>plan({allocations:[allocation(a,3001)]}),/exceeds/);
 assert.throws(()=>plan({allocations:[allocation(a,1000),allocation(c,1000)]}),/direction/);
 const other={...b,activityId:"other"};
 assert.throws(()=>plan({obligations:[a,other,c]}),/Cross-Activity/);
 assert.equal(plan({obligations:[a,other,c],allowCrossActivity:true}).receiveBookMinor,1500);
});
test("Native planning rejects book precision exhaustion and aggregate overflow",()=>{
 const tiny=debt("tiny","receivable",1,100);
 assert.throws(()=>plan({obligations:[tiny],allocations:[allocation(tiny,1)]}),/too small/);
 const max=99999999999999,x=debt("x","receivable",max,max),y=debt("y","receivable",max,max);
 assert.throws(()=>plan({obligations:[x,y],allocations:[allocation(x,max),allocation(y,max)]}),/precision/);
});

import {replayV3DebtEvents} from "../src/financeV3DebtProjection.js";
import {validateV3DebtEventEnvelope,submitV3FrozenDebtEventTest} from "../src/financeV3DebtService.js";
const uuid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const own=uuid(1),friend=uuid(2),scope=uuid(3);
const source=(n,direction,minor,activityId=null)=>({sourceType:"split",sourceId:uuid(n),key:"split:"+uuid(n)+":debt:"+friend+":"+direction,ownerId:own,contactId:friend,activityId,currency:"MYR",direction,date:"2026-12-01",dueDate:null,originalMinor:minor,outstandingMinor:minor});
const ra=source(10,"receivable",1800),rb=source(11,"receivable",900),pc=source(12,"payable",700);
const origins=[ra,rb,pc],asOfDate="2026-12-06";
const event=(seq,fields)=>({id:uuid(100+seq),operationId:uuid(200+seq),sequence:seq,ownerId:own,contactId:friend,date:"2026-12-04",currency:"MYR",kind:"settlement",direction:"receivable",method:"BANK",cashMinor:0,allocations:[],allowCrossActivity:false,reversesEventId:null,...fields});
const book=(d,minor,expectedVersion=2)=>({debtKey:d.key,minor,expectedVersion});
const nominal=(d,foreignMinor)=>({debtKey:d.key,foreignMinor});
const agreement=(seq,d,foreignMinor)=>event(seq,{kind:"denominate",direction:d.direction,method:null,allocations:[book(d,d.originalMinor,1)],native:{currency:"CNY",confirmed:true,foreignMinor}});
const agreements=[agreement(1,ra,3000),agreement(2,rb,2000),agreement(3,pc,1000)];
const read=(events,rows=origins)=>replayV3DebtEvents(rows,events.map(e=>validateV3DebtEventEnvelope(e,own)),{ownerId:own,asOfDate});
const batch=(seq,fields)=>event(seq,{cashMinor:1550,allocations:[book(ra,600),book(rb,900)],native:{currency:"CNY",confirmed:true,allocations:[nominal(ra,1000),nominal(rb,2000)]},...fields});
const reversal=(seq,target,version=3)=>event(seq,{kind:"reverse",direction:target.direction,method:target.method,cashMinor:-target.cashMinor,reversesEventId:target.id,allowCrossActivity:target.allowCrossActivity,allocations:target.allocations.map(a=>({...a,expectedVersion:version}))});
const balances=p=>p.obligations.map(d=>[d.outstandingMinor,d.native.outstandingMinor]);
test("Native batch replay applies exact per-debt nominal principal, MYR cash and reversal",()=>{
 const initial=read(agreements),e=batch(4),p=read([...agreements,e]);
 assert.deepEqual(balances(p),[[1200,2000],[0,0],[700,1000]]);
 assert.equal(p.cashMovements.length,1);assert.equal(p.cashMovements[0].minor,1550);
 assert.equal(p.fxGainMinor,50);assert.equal(p.fxAdjustments[0].foreignMinor,3000);
 assert.equal(p.fxAdjustments[0].principalMinor,1500);assert.equal(p.personalEntries.length,0);
 const r=reversal(5,e),restored=read([...agreements,e,r]);
 assert.deepEqual(balances(restored),balances(initial));assert.equal(restored.fxGainMinor,0);
 assert.equal(restored.cashMovements.reduce((n,x)=>n+x.minor,0),0);
 assert.deepEqual(restored.fxAdjustments[1].nominalAllocations.map(x=>x.foreignMinor),[-1000,-2000]);
 assert.deepEqual(origins.map(d=>d.outstandingMinor),[1800,900,700]);
});
test("Native offset permits unequal MYR basis only for equal nominal opposite debts, and reverses both",()=>{
 const e=batch(4,{kind:"offset",direction:null,method:null,cashMinor:0,allocations:[book(ra,600),book(pc,700)],native:{currency:"CNY",confirmed:true,allocations:[nominal(ra,1000),nominal(pc,1000)]}});
 const p=read([...agreements,e]);assert.deepEqual(balances(p),[[1200,2000],[900,2000],[0,0]]);
 assert.equal(p.fxGainMinor,100);assert.equal(p.cashMovements.length,0);assert.equal(p.personalEntries.length,0);
 assert.equal(p.fxAdjustments[0].kind,"offset");assert.equal(p.fxAdjustments[0].foreignMinor,1000);
 const r=read([...agreements,e,reversal(5,e)]);assert.deepEqual(balances(r),balances(read(agreements)));assert.equal(r.fxGainMinor,0);assert.equal(r.cashMovements.length,0);
 assert.throws(()=>read([...agreements,{...e,native:{...e.native,allocations:[nominal(ra,999),nominal(pc,1000)]}}]),/equal opposite/);
});
test("Native batch history rejects tampered MYR amount, nominal mapping, stale versions and unconfirmed cross-Activity",()=>{
 const e=batch(4);
 assert.throws(()=>read([...agreements,{...e,allocations:[book(ra,601),book(rb,900)]}]),/book release mismatch/);
 assert.throws(()=>read([...agreements,{...e,native:{...e.native,allocations:[nominal(rb,1000),nominal(ra,2000)]}}]),/allocation identity/);
 assert.throws(()=>read([...agreements,{...e,allocations:[book(ra,600,1),book(rb,900)]}]),/version conflict/);
 const different=[ra,{...rb,activityId:scope},pc];
 assert.throws(()=>read([...agreements,e],different),/Cross-Activity/);
 assert.equal(read([...agreements,{...e,allowCrossActivity:true}],different).fxGainMinor,50);
 const r=reversal(5,e);assert.throws(()=>read([...agreements,e,{...r,allocations:[book(ra,599,3),book(rb,900,3)]}]),/restore every/);
});
test("Native batch transport remains explicitly blocked before TEST server migration",async()=>{
 const e=batch(4);let dispatched=false;
 const client={auth:{getUser:async()=>{dispatched=true;return {data:{user:{id:own}}};}},rpc:async()=>{dispatched=true;}};
 await assert.rejects(submitV3FrozenDebtEventTest(client,{target:"test",ownerId:own,event:e}),/persistence is not enabled/);
 assert.equal(dispatched,false);
});

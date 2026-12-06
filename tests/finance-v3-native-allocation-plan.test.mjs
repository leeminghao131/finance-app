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

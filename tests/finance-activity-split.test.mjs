import test from "node:test";
import assert from "node:assert/strict";
import {allocateSplitMinor,calculateActivitySplit,activitySplitPositions,activitySplitTotals} from "../src/financeActivitySplit.js";
const activityId="00000000-0000-4000-8000-000000000001",friend="00000000-0000-4000-8000-000000000002",other="00000000-0000-4000-8000-000000000003",date="2026-12-07";
const participants=[{id:"self",name:"Me"},{id:friend,name:"Friend"}];
const base={activityId,date,category:"饮食",note:"Dinner",currency:"MYR",amount:"200",participants,payerId:"self",method:"BANK",mode:"equal"};
const split=overrides=>calculateActivitySplit({...base,...overrides});
test("Activity split separates actual cash from personal expense for either payer",()=>{
 const a=split({}),b=split({payerId:friend,method:null,amount:"300"});
 assert.equal(a.personalMinor,10000);assert.equal(a.cashMinor,20000);
 assert.equal(b.personalMinor,15000);assert.equal(b.cashMinor,0);
 assert.deepEqual(activitySplitPositions([a,b]).payments,[{from:"self",to:friend,minor:5000}]);
 const totals=activitySplitTotals([a,b],[],date);
 assert.equal(totals.personalMinor,25000);assert.equal(totals.cashDeltaMinor,-20000);
});
test("All four split methods conserve exact minor units for multiple people",()=>{
 const people=[...participants,{id:other,name:"Other"}];
 for(const [mode,values,expected] of [
 ["equal",{},[3334,3333,3333]],
 ["amount",{self:"20", [friend]:"30",[other]:"50"},[2000,3000,5000]],
 ["percent",{self:"20",[friend]:"30",[other]:"50"},[2000,3000,5000]],
 ["ratio",{self:"2",[friend]:"3",[other]:"5"},[2000,3000,5000]]
 ]){
  const s=split({participants:people,mode,values,amount:"100"});
  assert.deepEqual(s.shares.map(p=>p.myrMinor),expected);
  assert.equal(s.shares.reduce((a,p)=>a+p.myrMinor,0),10000);
 }
 assert.deepEqual(allocateSplitMinor(1,[1,1,1]),[1,0,0]);
 assert.throws(()=>split({mode:"percent",values:{self:"60",[friend]:"50"}}),/100%/);
 assert.throws(()=>split({mode:"amount",values:{self:"50",[friend]:"50"}}),/exactly equal/);
 assert.throws(()=>split({payerId:friend,method:"BANK"}),/actual payment account/);
});
test("Foreign split stores original amount and reference rate without changing historic MYR",()=>{
 const s=split({currency:"CNY",amount:"201.01",quote:{currency:"CNY",requestedDate:date,date,rate:"0.62",source:"frankfurter-v2"}});
 assert.equal(s.foreignMinor,20101);assert.equal(s.totalMinor,12463);assert.equal(s.rate,"0.62");
 assert.equal(s.shares.reduce((a,p)=>a+p.foreignMinor,0),20101);
 assert.equal(s.shares.reduce((a,p)=>a+p.myrMinor,0),12463);
 assert.equal(s.cashMinor,12463);
 assert.throws(()=>split({currency:"CNY",amount:"201",quote:null}),/rate is missing/);
});
test("Partial and full repayments change cash and debt but not personal expense",()=>{
 const a=split({}),b=split({payerId:friend,method:null,amount:"300"});
 const p={from:"self",to:friend,minor:2000,date,method:"BANK"};
 assert.deepEqual(activitySplitPositions([a,b],[p]).payments,[{from:"self",to:friend,minor:3000}]);
 const q={...p,minor:3000};
 assert.deepEqual(activitySplitPositions([a,b],[p,q]).payments,[]);
 assert.equal(activitySplitTotals([a,b],[p,q],date).personalMinor,25000);
 assert.equal(activitySplitTotals([a,b],[p,q],date).cashDeltaMinor,-25000);
});
test("Friend-to-friend settlement does not change my cash, and net positions conserve all debts",()=>{
 const a=split({participants:[...participants,{id:other,name:"Other"}],payerId:friend,method:null,amount:"300"});
 const p={from:other,to:friend,minor:10000,date,method:null};
 assert.deepEqual(activitySplitPositions([a],[p]).payments,[{from:"self",to:friend,minor:10000}]);
 assert.equal(activitySplitTotals([a],[p],date).cashDeltaMinor,0);
 assert.equal(activitySplitTotals([a],[p],date).personalMinor,10000);
});
test("No split data has no influence on legacy totals",()=>{
 assert.deepEqual(activitySplitTotals([],[],date),{personalMinor:0,cashDeltaMinor:0,movements:[]});
 assert.deepEqual(activitySplitPositions([]),{positions:[],payments:[]});
});

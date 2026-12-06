import test from "node:test";
import assert from "node:assert/strict";
import {allocateV3Split,validateV3SplitFunding,previewV3Split,V3_SPLIT_MODES} from "../src/financeV3SplitCore.js";
const people=["me","alice","bob"];
const alloc=(totalMinor,rule,participantIds=people)=>allocateV3Split({totalMinor,rule,participantIds});
const rows=(values,field="minor")=>people.map((participantId,i)=>({participantId,[field]:values[i]}));
const values=x=>Object.fromEntries(x.map(r=>[r.participantId,r.minor]));
const custom=(...n)=>({mode:"custom",allocations:rows(n)});
const payment=(id,payerId,minor,methodId=null)=>({id,payerId,minor,methodId});
const funding=(paymentId,participantId,minor)=>({paymentId,participantId,minor});
const preview=(totalMinor,rule,payments,fund)=>previewV3Split({totalMinor,participantIds:people,selfId:"me",rule,payments,funding:fund});
test("V3 split supports exactly six explicitly selected modes",()=>{
 assert.deepEqual(V3_SPLIT_MODES,["equal","custom","percentage","weighted","itemized","individual"]);
 assert.throws(()=>alloc(10000,undefined),/explicitly/);
});
test("V3 equal split conserves 100 yuan, stable remainder independent of display order",()=>{
 assert.deepEqual(values(alloc(10000,{mode:"equal"})),{me:3333,alice:3334,bob:3333});
 assert.deepEqual(values(alloc(10000,{mode:"equal"},["bob","me","alice"])),{me:3333,alice:3334,bob:3333});
});
test("V3 custom split rejects imbalance, duplicate, missing or unknown participant",()=>{
 assert.deepEqual(values(alloc(10000,custom(2000,3000,5000))),{me:2000,alice:3000,bob:5000});
 assert.throws(()=>alloc(10000,custom(2000,3000,4999)),/bill total/);
 assert.throws(()=>alloc(10000,{mode:"custom",allocations:[{participantId:"me",minor:10000}]}),/explicit/);
 assert.throws(()=>alloc(10000,{mode:"custom",allocations:[...rows([0,0,10000]),{participantId:"bob",minor:0}]}),/duplicate/);
 assert.throws(()=>alloc(10000,{mode:"custom",allocations:rows([0,0,10000]).map(x=>({...x,participantId:"stranger"}))}),/Unknown/);
});
test("V3 percentage split requires exact 100 percent and keeps integer precision",()=>{
 assert.deepEqual(values(alloc(10001,{mode:"percentage",allocations:rows([2000,4000,4000],"basisPoints")})),{me:2000,alice:4001,bob:4000});
 assert.throws(()=>alloc(10001,{mode:"percentage",allocations:rows([2000,4000,3999],"basisPoints")}),/100%/);
});
test("V3 weighted split supports zero weight and rejects zero total weight",()=>{
 assert.deepEqual(values(alloc(10000,{mode:"weighted",allocations:rows([0,1,3],"weight")})),{me:0,alice:2500,bob:7500});
 assert.throws(()=>alloc(10000,{mode:"weighted",allocations:rows([0,0,0],"weight")}),/positive/);
});
test("V3 individual split supports all cost assigned to one person",()=>{
 assert.deepEqual(values(alloc(10000,{mode:"individual",participantId:"bob"})),{me:0,alice:0,bob:10000});
 assert.throws(()=>alloc(10000,{mode:"individual",participantId:"unknown"}),/Unknown/);
});
test("V3 itemized quantity, unit price, tax, service, discount, fee and tip reconcile exactly",()=>{
 const rule={mode:"itemized",lines:[
 {id:"i",kind:"item",quantity:2,unitMinor:2000,rule:{mode:"individual",participantId:"me"}},
 {id:"j",kind:"item",quantity:1,unitMinor:3000,rule:{mode:"individual",participantId:"alice"}},
 {id:"tax",kind:"tax",minor:600,rule:{mode:"equal"}},
 {id:"service",kind:"service",minor:300,rule:{mode:"equal"}},
 {id:"discount",kind:"discount",minor:300,rule:{mode:"individual",participantId:"me"}},
 {id:"fee",kind:"fee",minor:90,rule:{mode:"equal"}},
 {id:"tip",kind:"tip",minor:300,rule:{mode:"equal"}}
 ]};
 assert.deepEqual(values(alloc(7990,rule)),{me:4130,alice:3430,bob:430});
 assert.throws(()=>alloc(7991,rule),/final bill/);
 assert.throws(()=>alloc(7990,{...rule,lines:[...rule.lines,rule.lines[0]]}),/Duplicate/);
});
test("V3 invalid amounts never silently round, overflow or produce negative shares",()=>{
 for(const x of [-1,0,1.01,NaN,Infinity,Number.MAX_SAFE_INTEGER])assert.throws(()=>alloc(x,{mode:"equal"}));
 assert.throws(()=>alloc(100,{mode:"itemized",lines:[
 {id:"a",kind:"item",quantity:1,unitMinor:200,rule:{mode:"individual",participantId:"me"}},
 {id:"b",kind:"discount",minor:100,rule:{mode:"individual",participantId:"bob"}}
 ]}),/negative/);
});
test("V3 friend pays whole bill: own expense is recognized, no personal merchant cash",()=>{
 const x=preview(20000,custom(6000,14000,0),[payment("p","alice",20000)],[funding("p","me",6000),funding("p","alice",14000)]);
 assert.equal(x.personalExpenseMinor,6000);
 assert.equal(x.selfMerchantPaidMinor,0);
 assert.equal(x.merchantCashMinor,0);
 assert.deepEqual(x.obligations,[{direction:"payable",contactId:"alice",minor:6000}]);
});
test("V3 owner advances entire bill without personal consumption",()=>{
 const x=preview(10000,custom(0,4000,6000),[payment("p","me",10000,"BANK")],[funding("p","alice",4000),funding("p","bob",6000)]);
 assert.equal(x.personalExpenseMinor,0);
 assert.equal(x.receivableMinor,10000);
 assert.equal(x.merchantCashMinor,-10000);
 assert.deepEqual(x.cashByMethod,[{methodId:"BANK",minor:-10000}]);
});
test("V3 multiple payers and owner accounts preserve both directional debts, no third-party debt",()=>{
 const x=preview(15000,custom(6000,5000,4000),
 [payment("a","me",4000,"BANK"),payment("b","me",2000,"TNG"),payment("c","alice",9000)],
 [funding("a","me",1000),funding("a","bob",3000),funding("b","alice",2000),funding("c","me",5000),funding("c","alice",3000),funding("c","bob",1000)]);
 assert.equal(x.personalExpenseMinor,6000);
 assert.equal(x.selfMerchantPaidMinor,6000);
 assert.equal(x.receivableMinor,5000);
 assert.equal(x.payableMinor,5000);
 assert.deepEqual(x.cashByMethod,[{methodId:"BANK",minor:-4000},{methodId:"TNG",minor:-2000}]);
 assert.deepEqual(x.obligations,[{contactId:"alice",direction:"payable",minor:5000},{contactId:"alice",direction:"receivable",minor:2000},{contactId:"bob",direction:"receivable",minor:3000}]);
});
test("V3 same payment and share totals can yield different creditors; explicit matrix mandatory",()=>{
 const p=[payment("a","me",5000,"BANK"),payment("b","alice",5000)];
 const r=custom(5000,0,5000);
 const first=preview(10000,r,p,[funding("a","me",5000),funding("b","bob",5000)]);
 const second=preview(10000,r,p,[funding("a","bob",5000),funding("b","me",5000)]);
 assert.deepEqual(first.obligations,[]);
 assert.equal(second.receivableMinor,5000);
 assert.equal(second.payableMinor,5000);
 assert.throws(()=>preview(10000,r,p,[]),/Funding rows/);
});
test("V3 reject invalid funding row and column totals, duplicates and unrelated bill",()=>{
 const p=[payment("p","me",10000,"BANK")],r=custom(2000,4000,4000);
 assert.throws(()=>preview(10000,r,p,[funding("p","me",2000),funding("p","alice",3000),funding("p","bob",4000)]),/Funding rows/);
 assert.throws(()=>preview(10000,r,p,[funding("p","me",2000),funding("p","alice",3000),funding("p","bob",5000)]),/Funding columns/);
 assert.throws(()=>preview(10000,r,p,[funding("p","me",1000),funding("p","me",1000)]),/Duplicate/);
 assert.throws(()=>preview(10000,r,[payment("p","me",10000)],[]),/stable ID/);
 assert.throws(()=>preview(10000,custom(0,10000,0),[payment("p","alice",10000)],[funding("p","alice",10000)]),/Unrelated/);
});
test("V3 randomized deterministic conservation across 200 fictional integer split bills",()=>{
 for(let n=1;n<=200;n++){
 const total=n*137+1,weight=rows([n%7+1,n%13,n%5],"weight");
 const rule={mode:"weighted",allocations:weight};
 const a=alloc(total,rule);
 assert.equal(a.reduce((s,x)=>s+x.minor,0),total);
 const p=[payment("p","me",total,"BANK")];
 const f=a.filter(x=>x.minor>0).map(x=>funding("p",x.participantId,x.minor));
 const draft={totalMinor:total,participantIds:people,selfId:"me",rule,payments:p,funding:f};
 const before=JSON.stringify(draft),x=previewV3Split(draft);
 assert.equal(x.personalExpenseMinor+x.receivableMinor,total);
 assert.equal(x.payableMinor,0);
 assert.equal(x.merchantCashMinor,-total);
 assert.equal(JSON.stringify(draft),before);
 }
});

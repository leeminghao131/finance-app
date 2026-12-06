import test from "node:test";
import assert from "node:assert/strict";
import {allocateV3ActualPaymentCost,acquireV3ForeignCash,disposeV3ForeignCash} from "../src/financeV3FxCost.js";
const friend="00000000-0000-4000-8000-000000000002",other="00000000-0000-4000-8000-000000000003";
const referenceShares=[{participantId:"self",minor:6000},{participantId:friend,minor:14000}];
const base={referenceShares,actualDebitMinor:21000,feeMinor:100,feeIncluded:true,rule:{mode:"proportional"}};
test("V3 FX actual debit apportions signed differences proportionally and never duplicates included fees",()=>{
 const before=JSON.stringify(referenceShares);
 const r=allocateV3ActualPaymentCost(base);
 assert.equal(r.referenceMinor,20000);assert.equal(r.actualMinor,21000);assert.equal(r.differenceMinor,1000);
 assert.deepEqual(r.allocations.map(x=>x.deltaMinor),[300,700]);
 const separate=allocateV3ActualPaymentCost({...base,feeIncluded:false});
 assert.equal(separate.actualMinor,21100);assert.deepEqual(separate.allocations.map(x=>x.deltaMinor),[330,770]);
 assert.equal(JSON.stringify(referenceShares),before);
});
test("V3 FX difference modes require explicit self, contact, equal or signed manual assignment",()=>{
 for(const [rule,expected] of [
  [{mode:"self"},[1000,0]],
  [{mode:"contact",contactId:friend},[0,1000]],
  [{mode:"equal"},[500,500]],
  [{mode:"manual",allocations:[{participantId:"self",deltaMinor:-100},{participantId:friend,deltaMinor:1100}]},[-100,1100]]
 ])assert.deepEqual(allocateV3ActualPaymentCost({...base,rule}).allocations.map(x=>x.deltaMinor),expected);
 assert.throws(()=>allocateV3ActualPaymentCost({...base,rule:undefined}),/explicitly/);
 assert.throws(()=>allocateV3ActualPaymentCost({...base,rule:{mode:"contact",contactId:other}}),/outside/);
 assert.throws(()=>allocateV3ActualPaymentCost({...base,rule:{mode:"manual",allocations:[{participantId:"self",deltaMinor:1},{participantId:friend,deltaMinor:1}]}}),/must equal/);
});
test("V3 FX signed discounts conserve cents with deterministic ties and reject negative cost shares",()=>{
 const r=allocateV3ActualPaymentCost({...base,actualDebitMinor:19999,feeMinor:0,rule:{mode:"equal"}});
 assert.equal(r.differenceMinor,-1);assert.equal(r.allocations.reduce((s,a)=>s+a.confirmedMinor,0),19999);
 assert.throws(()=>allocateV3ActualPaymentCost({...base,actualDebitMinor:13000,feeMinor:0,rule:{mode:"self"}}),/confirmed share/);
 assert.throws(()=>allocateV3ActualPaymentCost({...base,feeMinor:21001}),/fee treatment/);
});
test("V3 foreign cash repeated exchange, weighted average cost and final disposal release exactly original cost",()=>{
 const empty={currency:"CNY",foreignMinor:0,costMinor:0};
 const a=acquireV3ForeignCash(empty,{foreignMinor:10000,myrCostMinor:6000});
 const b=acquireV3ForeignCash(a.state,{foreignMinor:10000,myrCostMinor:8000});
 assert.equal(a.myrCashDeltaMinor,-6000);assert.equal(b.state.costMinor,14000);
 const spend=disposeV3ForeignCash(b.state,{foreignMinor:5000,kind:"spend"});
 assert.equal(spend.personalExpenseMinor,3500);assert.equal(spend.myrCashDeltaMinor,0);assert.equal(spend.state.costMinor,10500);
 const exchange=disposeV3ForeignCash(spend.state,{foreignMinor:15000,kind:"exchange-back",myrReceivedMinor:11000});
 assert.equal(exchange.bookCostReleasedMinor,10500);assert.equal(exchange.realizedFxDeltaMinor,500);assert.equal(exchange.personalExpenseMinor,0);
 assert.deepEqual(exchange.state,empty);
});
test("V3 foreign cash rejects negative or insufficient balances and never leaves book cost on empty account",()=>{
 const s={currency:"CNY",foreignMinor:3,costMinor:2};
 const a=disposeV3ForeignCash(s,{foreignMinor:1,kind:"spend"});
 const b=disposeV3ForeignCash(a.state,{foreignMinor:2,kind:"spend"});
 assert.equal(a.bookCostReleasedMinor+b.bookCostReleasedMinor,2);
 assert.equal(b.state.costMinor,0);
 assert.throws(()=>disposeV3ForeignCash(s,{foreignMinor:4,kind:"spend"}),/Insufficient/);
 assert.throws(()=>disposeV3ForeignCash(s,{foreignMinor:1,kind:"spend",myrReceivedMinor:1}),/not exchange/);
 assert.throws(()=>acquireV3ForeignCash({currency:"CNY",foreignMinor:0,costMinor:2},{foreignMinor:1,myrCostMinor:1}),/Empty/);
});

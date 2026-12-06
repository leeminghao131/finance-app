import test from "node:test";
import assert from "node:assert/strict";
import {replayV3DebtEvents,summarizeV3Debts,projectV3DebtNotifications} from "../src/financeV3DebtProjection.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ownerId=uid(1),friend=uid(2),other=uid(3),date="2026-12-01",asOfDate="2026-12-06",ctx={ownerId,asOfDate};
function debt(n,dir="receivable",minor=14000,contactId=friend,activityId=null,dueDate=null){
 const sourceId=uid(n);
 return {sourceType:"split",sourceId,ownerId,key:["split",sourceId,"debt",contactId,dir].map(encodeURIComponent).join(":"),date,currency:"MYR",contactId,direction:dir,originalMinor:minor,outstandingMinor:minor,activityId,dueDate};
}
const allocation=(d,minor,expectedVersion=1)=>({debtKey:d.key,minor,expectedVersion});
function settlement(i,d,minor,version=1,extra={}){
 return {id:uid(100+i),operationId:uid(200+i),sequence:i,ownerId,contactId:d.contactId,date:"2026-12-05",currency:"MYR",kind:"settlement",direction:d.direction,method:"BANK",cashMinor:d.direction==="receivable"?minor:-minor,allocations:[allocation(d,minor,version)],...extra};
}
test("V3 debt partial, multiple and complete repayment preserves original debt",()=>{
 const d=debt(11),events=[settlement(1,d,5000),settlement(2,d,6000,2),settlement(3,d,3000,3)];
 const before=JSON.stringify({d,events});
 const p=replayV3DebtEvents([d],events,ctx);
 assert.equal(p.obligations[0].originalMinor,14000);assert.equal(p.obligations[0].outstandingMinor,0);
 assert.deepEqual(p.cashMovements.map(x=>x.minor),[5000,6000,3000]);
 assert.equal(p.obligations[0].version,4);assert.equal(JSON.stringify({d,events}),before);
 assert.equal(summarizeV3Debts(p.obligations,ctx).receivableMinor,0);
});
test("V3 payable settlement cash decreases; never fabricates income or expense",()=>{
 const d=debt(12,"payable",6000);
 const p=replayV3DebtEvents([d],[settlement(1,d,6000)],ctx);
 assert.equal(p.cashMovements[0].minor,-6000);assert.equal(p.obligations[0].outstandingMinor,0);
 assert.equal(p.cashMovements[0].sourceType,"debt-event");
 assert.ok(!Object.hasOwn(p.cashMovements[0],"type"));
});
test("V3 debt net display is grouped and does not settle original obligations",()=>{
 const rows=[debt(11),debt(12,"payable",6000),debt(13,"payable",2000,other),debt(14,"payable",1000,friend,uid(50))];
 const p=replayV3DebtEvents(rows,[],ctx);
 const s=summarizeV3Debts(p.obligations,ctx);
 assert.equal(s.groups.length,3);assert.equal(s.groups.find(g=>g.contactId===friend&&g.activityId===null).netMinor,8000);
 assert.equal(s.receivableMinor,14000);assert.equal(s.payableMinor,9000);
 assert.equal(p.cashMovements.length,0);assert.ok(p.obligations.every(d=>d.outstandingMinor===d.originalMinor));
});
test("V3 debt offset explicitly reduces matching opposite obligations with zero cash",()=>{
 const a=debt(11),b=debt(12,"payable",6000);
 const e=settlement(1,a,6000,1,{kind:"offset",method:null,cashMinor:0,direction:null,allocations:[allocation(a,6000),allocation(b,6000)]});
 const p=replayV3DebtEvents([a,b],[e],ctx);
 assert.deepEqual(p.obligations.map(x=>x.outstandingMinor),[8000,0]);assert.equal(p.cashMovements.length,0);
 assert.throws(()=>replayV3DebtEvents([a,b],[{...e,cashMinor:1}],ctx),/Offset/);
});
test("V3 debt rejects cross-contact, cross-owner and unconfirmed cross-Activity settlements",()=>{
 const a=debt(11),b=debt(12,"receivable",5000,friend,uid(50)),c=debt(13,"receivable",5000,other);
 const e=settlement(1,a,10000,1,{allocations:[allocation(a,5000),allocation(b,5000)]});
 assert.throws(()=>replayV3DebtEvents([a,b],[e],ctx),/Cross-Activity/);
 assert.equal(replayV3DebtEvents([a,b],[{...e,allowCrossActivity:true}],ctx).cashMovements[0].minor,10000);
 assert.throws(()=>replayV3DebtEvents([a,c],[{...e,allowCrossActivity:true,allocations:[allocation(a,5000),allocation(c,5000)]}],ctx),/scope/);
 assert.throws(()=>replayV3DebtEvents([a],[{...settlement(1,a,1000),ownerId:other}],ctx),/authority/);
});
test("V3 debt rejects overpayments, mismatched cash, stale versions and duplicate operations",()=>{
 const d=debt(11);
 assert.throws(()=>replayV3DebtEvents([d],[settlement(1,d,14001)],ctx),/overpayment/);
 assert.throws(()=>replayV3DebtEvents([d],[settlement(1,d,1000,1,{cashMinor:1001})],ctx),/Actual cash/);
 assert.throws(()=>replayV3DebtEvents([d],[settlement(1,d,1000,2)],ctx),/version conflict/);
 assert.throws(()=>replayV3DebtEvents([d],[settlement(1,d,1000),settlement(2,d,1000,2,{operationId:uid(201)})],ctx),/duplicate/);
 assert.throws(()=>replayV3DebtEvents([d],[settlement(2,d,1000)],ctx),/sequence/);
});
test("V3 settlement reversal restores exactly original allocations and inverse cash",()=>{
 const d=debt(11),e=settlement(1,d,5000);
 const reverse=settlement(2,d,5000,2,{kind:"reverse",reversesEventId:e.id,cashMinor:-5000});
 const p=replayV3DebtEvents([d],[e,reverse],ctx);
 assert.equal(p.obligations[0].outstandingMinor,14000);assert.equal(p.obligations[0].version,3);
 assert.deepEqual(p.cashMovements.map(x=>x.minor),[5000,-5000]);
 assert.throws(()=>replayV3DebtEvents([d],[e,{...reverse,allocations:[allocation(d,4999,2)]}],ctx),/exactly/);
 assert.throws(()=>replayV3DebtEvents([d],[e,reverse,{...reverse,id:uid(103),operationId:uid(203),sequence:3,allocations:[allocation(d,5000,3)]}],ctx),/reversal/);
});
test("V3 debt notification stable IDs, independent read state, expiry and settlement",()=>{
 const a=debt(11),b=debt(12,"payable",6000,friend,null,"2026-12-04");
 const p=replayV3DebtEvents([a,b],[],ctx);
 const first=projectV3DebtNotifications(p.obligations,{...ctx,readRevisions:{}});
 assert.equal(first.length,2);assert.equal(first[0].overdue,true);assert.equal(first[1].overdue,false);
 const read=Object.fromEntries(first.map(n=>[n.id,n.revision]));
 const second=projectV3DebtNotifications(p.obligations,{...ctx,readRevisions:read});
 assert.ok(second.every(n=>!n.unread));assert.equal(second[1].daysOpen,5);
 const updated=replayV3DebtEvents([a,b],[settlement(1,a,1000),settlement(2,b,6000)],ctx);
 const third=projectV3DebtNotifications(updated.obligations,{...ctx,readRevisions:read});
 assert.equal(third.length,1);assert.equal(third[0].unread,true);assert.equal(third[0].repaidMinor,1000);
 assert.equal(third[0].id,first[1].id);assert.equal(summarizeV3Debts(updated.obligations,ctx).receivableMinor,13000);
});
test("V3 debt replay fails closed on future events and incomplete initial authority",()=>{
 const d=debt(11);
 assert.throws(()=>replayV3DebtEvents([d],[settlement(1,d,1000,1,{date:"2026-12-07"})],ctx),/Future/);
 assert.throws(()=>replayV3DebtEvents([{...d,outstandingMinor:100}],[],ctx),/starting/);
 assert.throws(()=>replayV3DebtEvents([d,d],[],ctx),/Duplicate/);
});

import test from "node:test";
import assert from "node:assert/strict";
import {normalizeActivity} from "../src/financeActivity.js";
import {createV3Contact,changeV3Contact} from "../src/financeV3Contacts.js";
import {normalizeV3Activity,validateV3Activities,planV3ActivityTransition,resolveV3ActivityAssociation,chooseV3ExpenseCurrency} from "../src/financeV3Activity.js";
const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const owner=uid(1),friend=uid(2),stamp="2026-12-06T00:00:00.000Z",contact=createV3Contact({id:friend,ownerId:owner,name:"Friend",now:stamp});
const ctx={ownerId:owner,supportedCurrencies:["MYR","CNY","SGD"],contactRows:[contact]};
const planned=(n=3)=>({id:uid(n),user_id:owner,title:"Fictional trip",budget:"300",status:"planned",started_on:null,ended_on:null,planned_month:"2027-06",planned_on:null,default_currency:"CNY",contact_ids:[friend],version:1});
const legacy={id:uid(4),user_id:owner,title:"Existing trip",budget:"300",status:"active",started_on:"2026-12-01",ended_on:null,version:1};
test("V3 Activity extends legacy identity and actual dates without changing existing fields",()=>{
 const before=normalizeActivity(legacy);
 const after=normalizeV3Activity(legacy,ctx);
 for(const [k,v] of Object.entries(before))assert.deepEqual(after[k],v);
 assert.equal(after.defaultCurrency,"MYR");assert.deepEqual(after.contactIds,[]);
});
test("V3 multiple Planned activities allow empty plan date and retain participant identities",()=>{
 const rows=validateV3Activities([planned(3),planned(5),legacy],ctx);
 assert.equal(rows.filter(x=>x.status==="planned").length,2);
 assert.equal(rows[0].startedOn,null);assert.equal(rows[0].plannedMonth,"2027-06");assert.equal(rows[0].budget,300);
 assert.throws(()=>normalizeV3Activity({...planned(),planned_on:"2027-07-01"},ctx),/within/);
 assert.throws(()=>normalizeV3Activity({...planned(),started_on:"2026-12-05"},ctx),/actual dates/);
 const archived=changeV3Contact(contact,{ownerId:owner,expectedVersion:1,action:"archive",now:stamp});
 assert.deepEqual(normalizeV3Activity(planned(),{...ctx,contactRows:[archived]}).contactIds,[friend]);
});
test("V3 Planned starts on actual date, retains plan metadata; pause/resume/finish preserve identity",()=>{
 const p=normalizeV3Activity(planned(),ctx);
 const start=planV3ActivityTransition(p,{ownerId:owner,expectedVersion:1,nextStatus:"active",day:"2027-06-02",activities:[p]});
 assert.equal(start.id,p.id);assert.equal(start.startedOn,"2027-06-02");assert.equal(start.plannedMonth,"2027-06");
 const pause=planV3ActivityTransition(start,{ownerId:owner,expectedVersion:2,nextStatus:"paused",day:"2027-06-03",activities:[start]});
 const resume=planV3ActivityTransition(pause,{ownerId:owner,expectedVersion:3,nextStatus:"active",day:"2027-06-04",activities:[pause]});
 const finish=planV3ActivityTransition(resume,{ownerId:owner,expectedVersion:4,nextStatus:"finished",day:"2027-06-05",activities:[resume]});
 assert.equal(finish.startedOn,"2027-06-02");assert.equal(finish.endedOn,"2027-06-05");assert.equal(finish.version,5);
 assert.throws(()=>planV3ActivityTransition(finish,{ownerId:owner,expectedVersion:5,nextStatus:"active",day:"2027-06-06",activities:[finish]}),/transition/);
 assert.throws(()=>planV3ActivityTransition(p,{ownerId:owner,expectedVersion:1,nextStatus:"active",day:"2027-06-02",activities:[p,normalizeV3Activity(legacy,ctx)]}),/already active/);
 assert.throws(()=>planV3ActivityTransition(p,{ownerId:owner,expectedVersion:2,nextStatus:"active",day:"2027-06-02",activities:[p]}),/version/);
});
test("V3 prepayments link explicitly, automatic association targets only active and moves are explicit",()=>{
 const p=normalizeV3Activity(planned(),ctx),a=normalizeV3Activity(legacy,ctx);
 const common={ownerId:owner,activities:[p,a]};
 assert.equal(resolveV3ActivityAssociation({...common,selection:{mode:"auto"}}),a.id);
 assert.equal(resolveV3ActivityAssociation({...common,selection:{mode:"explicit",activityId:p.id}}),p.id);
 assert.equal(resolveV3ActivityAssociation({...common,selection:{mode:"exclude"}}),null);
 assert.equal(resolveV3ActivityAssociation({...common,activities:[p],selection:{mode:"auto"}}),null);
 assert.equal(resolveV3ActivityAssociation({...common,existingActivityId:p.id,selection:{mode:"auto"}}),p.id);
 assert.throws(()=>resolveV3ActivityAssociation({...common,existingActivityId:p.id,selection:{mode:"exclude"}}),/confirmation/);
 assert.equal(resolveV3ActivityAssociation({...common,existingActivityId:p.id,selection:{mode:"exclude"},allowMove:true}),null);
 assert.throws(()=>resolveV3ActivityAssociation({...common,selection:{mode:"explicit",activityId:uid(9)}}),/not available/);
});
test("V3 expense currency precedence is explicit, Activity default, then global preference",()=>{
 const p=normalizeV3Activity(planned(),ctx),common={activity:p,globalCurrency:"MYR",supportedCurrencies:ctx.supportedCurrencies};
 assert.equal(chooseV3ExpenseCurrency({...common,explicitCurrency:"SGD"}),"SGD");
 assert.equal(chooseV3ExpenseCurrency(common),"CNY");
 assert.equal(chooseV3ExpenseCurrency({...common,activity:null}),"MYR");
 assert.throws(()=>chooseV3ExpenseCurrency({...common,explicitCurrency:"INVALID"}),/Unsupported/);
});

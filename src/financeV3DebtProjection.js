// Phase 3: deterministic MYR debt history projection, no database or UI writes.
// Server-side atomic event persistence, refunds, FX, and overpayments are separate gates.
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid} from "./financeV3Contacts.js";
import {validateV3SettlementExcess,isV3ExcessDebt,v3ExcessDirection,v3ExcessDebtKey,v3ExcessPersonalEntry} from "./financeV3SettlementExcess.js";
import {validateV3SettlementFx,v3SettlementFxAdjustment} from "./financeV3SettlementFx.js";
import {validateV3NativeEvidence,v3NativeBookRelease,v3NativeFxAdjustment,planV3NativeAllocations} from "./financeV3NativeDebt.js";
const safe=(n,label)=>{if(!Number.isSafeInteger(n))throw Error(label+" exceeds safe integer precision");return n;};
const positive=(n,label)=>{if(!Number.isSafeInteger(n)||n<=0)throw Error("Invalid "+label);return n;};
const direction=d=>{if(d!=="receivable"&&d!=="payable")throw Error("Invalid debt direction");return d;};
const activity=v=>v===null?null:v3Uuid(v,"Activity ID");
const scope=d=>JSON.stringify([d.contactId,d.activityId,d.native?.currency??d.currency]);
const total=(list,fn)=>list.reduce((s,x)=>safe(s+fn(x),"Debt total"),0);
const textKey=v=>{if(typeof v!=="string"||!v||v.length>512)throw Error("Invalid debt key");return v;};
const cmp=(a,b)=>a<b?-1:a>b?1:0;
function initialState(rows,ownerId,asOfDate){
 if(!Array.isArray(rows))throw Error("Complete obligations required");
 const map=new Map();
 for(const r of rows){
  if(!["split","refund","fx-confirmation"].includes(r?.sourceType)||r.ownerId!==ownerId||r.currency!=="MYR")throw Error("Unsupported or foreign-owner debt");
  v3Uuid(r.sourceId,"split ID");v3Uuid(r.contactId,"contact ID");requireCalendarDate(r.date);
  direction(r.direction);activity(r.activityId);
  if(r.dueDate!==null)requireCalendarDate(r.dueDate);
  const key=textKey(r.key);
  if(key!==[r.sourceType,r.sourceId,"debt",r.contactId,r.direction].map(encodeURIComponent).join(":")||map.has(key))throw Error("Duplicate or mismatched debt identity");
  const n=positive(r.originalMinor,"original debt");
  if(r.outstandingMinor!==n||r.date>asOfDate)throw Error("Unverified starting obligation");
  const initialVersion=r.associationVersion??1;
  if(!Number.isSafeInteger(initialVersion)||initialVersion<1)throw Error("Invalid debt association version");
  map.set(key,{...r,originalMinor:n,outstandingMinor:n,version:initialVersion});
 }
 return map;
}
// Every event consumes an exact, explicit set of original debts. Version
// comparisons apply to each allocation; historical net display is NOT a settlement.
export function replayV3DebtEvents(obligations,events,{ownerId,asOfDate}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 if(!Array.isArray(events))throw Error("Complete settlement history required");
 const debts=initialState(obligations,ownerId,asOfDate),touched=new Set(),history=new Map(),operations=new Set(),reversed=new Set(),cashMovements=[],personalEntries=[],fxAdjustments=[];
 for(let i=0;i<events.length;i++){
  const e=events[i];
  if(e?.ownerId!==ownerId||e.currency!=="MYR"||e.sequence!==i+1)throw Error("Unverified settlement authority or incomplete sequence");
  v3Uuid(e.id,"event ID");v3Uuid(e.operationId,"operation ID");v3Uuid(e.contactId,"contact ID");
  requireCalendarDate(e.date);
  if(e.date>asOfDate||history.has(e.id)||operations.has(e.operationId))throw Error("Future or duplicate settlement event");
  if(!Array.isArray(e.allocations)||!e.allocations.length||new Set(e.allocations.map(a=>a?.debtKey)).size!==e.allocations.length)throw Error("Explicit unique debt allocations required");
  const excess=validateV3SettlementExcess(e),fx=validateV3SettlementFx(e),native=validateV3NativeEvidence(e);
  const changes=e.allocations.map(a=>{
   const d=debts.get(textKey(a.debtKey));
   if(!d||d.cancelled||d.contactId!==e.contactId||d.currency!==e.currency||d.date>e.date)throw Error("Debt outside settlement owner/contact/date scope");
   if(a.expectedVersion!==d.version)throw Error("Debt version conflict");
   return {d,minor:positive(a.minor,"allocated amount")};
  });
  if(new Set(changes.map(x=>scope(x.d))).size>1&&e.allowCrossActivity!==true)throw Error("Cross-Activity confirmation required");
  if(e.kind==="denominate"){
   const {d,minor}=changes[0];if(touched.has(d.key)||d.native||d.sourceType==="overpayment"||minor!==d.originalMinor||minor!==d.outstandingMinor||d.direction!==e.direction)throw Error("Only an untouched original debt may be denominated");
   debts.set(d.key,{...d,version:safe(d.version+1,"Debt version"),native:{currency:native.currency,originalMinor:native.foreignMinor,outstandingMinor:native.foreignMinor,agreedOn:e.date,agreementId:e.id}});touched.add(d.key);history.set(e.id,{event:structuredClone(e),method:null,cashMinor:0});operations.add(e.operationId);continue;
  }
  if(e.kind!=="reverse"&&(native?changes.some(x=>!x.d.native||x.d.native.currency!==native.currency||x.d.native.agreedOn>e.date):changes.some(x=>x.d.native)))throw Error("Native debt requires explicit original-currency repayment");
  let sign=0,method=null,restore=false,nativeRestore=null;
  const nativePlan=native?.allocations?planV3NativeAllocations({obligations:changes.map(x=>x.d),allocations:native.allocations.map((a,i)=>({...a,expectedVersion:e.allocations[i].expectedVersion})),ownerId,contactId:e.contactId,currency:native.currency,date:e.date,kind:e.kind,direction:e.direction,actualMyrMinor:Math.abs(e.cashMinor),allowCrossActivity:e.allowCrossActivity}):null;
  if(nativePlan&&nativePlan.rows.some((r,i)=>r.minor!==changes[i].minor))throw Error("Native repayment book release mismatch");
  const recv=total(changes.filter(x=>x.d.direction==="receivable"),x=>x.minor);
  const pay=total(changes.filter(x=>x.d.direction==="payable"),x=>x.minor);
  if(e.kind==="settlement"){
   if((e.direction==="receivable"&&pay===0&&recv>0)||(e.direction==="payable"&&recv===0&&pay>0)){
    sign=e.direction==="receivable"?1:-1;
   }else throw Error("Mixed or incorrect settlement direction");
   if(typeof e.method!=="string"||!e.method.trim()||e.method!==e.method.trim()||e.method.length>120)throw Error("Actual cash method required");
   method=e.method;
   if(native){const d=changes[0].d;if(!nativePlan&&changes[0].minor!==v3NativeBookRelease(d,native.foreignMinor))throw Error("Native repayment book release mismatch");fxAdjustments.push(v3NativeFxAdjustment(e));}
   else if(fx){if(recv+pay!==fx.principalMinor)throw Error("FX settlement principal does not match explicit allocations");fxAdjustments.push(v3SettlementFxAdjustment(e));}
   else if(e.cashMinor!==safe(sign*(recv+pay+(excess?.minor??0)),"Settlement cash"))throw Error("Actual cash does not match explicit allocations; overpayment requires a separate approved adjustment");
   if(excess){
    if(changes.some(x=>x.minor!==x.d.outstandingMinor)||!changes.some(x=>x.d.activityId===excess.activityId))throw Error("Overpayment must settle selected debts and use their explicit Activity scope");
    if(isV3ExcessDebt(excess)){const key=v3ExcessDebtKey(e);if(debts.has(key))throw Error("Duplicate excess debt origin");debts.set(key,{sourceType:"overpayment",sourceId:e.id,key,ownerId,date:e.date,currency:"MYR",activityId:excess.activityId,contactId:e.contactId,direction:v3ExcessDirection(e),originalMinor:excess.minor,outstandingMinor:excess.minor,version:1,dueDate:null,disposition:excess.disposition});}
    else personalEntries.push(v3ExcessPersonalEntry(e));
   }
  }else if(e.kind==="offset"){
   if(nativePlan){fxAdjustments.push(v3NativeFxAdjustment(e));}
   else if(recv!==pay||recv===0||e.cashMinor!==0||e.method!==null||e.direction!==null)throw Error("Offset must match equal opposite debts without cash");
  }else if(e.kind==="reverse"){
   const target=history.get(v3Uuid(e.reversesEventId,"reversed event ID"));
   if(!target||["reverse","denominate"].includes(target.event.kind)||reversed.has(target.event.id)||target.event.contactId!==e.contactId||e.date<target.event.date)throw Error("Invalid settlement reversal");
   if(!!e.walletFunding!==!!target.event.walletFunding)throw Error("Wallet reversal funding mismatch");
   if(e.direction!==target.event.direction||e.method!==target.method||e.cashMinor!==-target.cashMinor)throw Error("Reversal must exactly reverse original cash");
   const previous=new Map(target.event.allocations.map(a=>[a.debtKey,a.minor]));
   if(changes.length!==previous.size||changes.some(x=>previous.get(x.d.key)!==x.minor))throw Error("Reversal must restore every original allocation exactly");
   nativeRestore=validateV3NativeEvidence(target.event);if(changes.some(x=>!!x.d.native!==!!nativeRestore||nativeRestore&&x.d.native.currency!==nativeRestore.currency))throw Error("Native reversal scope mismatch");
   const originalFx=v3NativeFxAdjustment(e,target.event)??v3SettlementFxAdjustment(e,target.event);if(originalFx)fxAdjustments.push(originalFx);
   const x=validateV3SettlementExcess(target.event);
   if(x){
    if(isV3ExcessDebt(x)){const key=v3ExcessDebtKey(target.event),d=debts.get(key);if(!d||d.cancelled||d.outstandingMinor!==d.originalMinor)throw Error("Reverse applications of excess balance before reversing original settlement");debts.set(key,{...d,outstandingMinor:0,version:safe(d.version+1,"Debt version"),cancelled:true});}
    else personalEntries.push(v3ExcessPersonalEntry(e,target.event));
   }
   reversed.add(target.event.id);restore=true;method=target.method;
  }else throw Error("Unsupported debt operation");
  const nominalTerms=restore?nativeRestore:native;
  const nominalByKey=nominalTerms?.allocations?new Map(nominalTerms.allocations.map(a=>[a.debtKey,a.foreignMinor])):null;
  for(const {d,minor} of changes){
   const next=safe(d.outstandingMinor+(restore?minor:-minor),"Outstanding debt");
   if(next<0||next>d.originalMinor)throw Error("Debt overpayment or invalid reversal");
   const terms=d.native;if(terms){const nominal=positive(nominalByKey?nominalByKey.get(d.key):nominalTerms?.foreignMinor,"Native nominal allocation");const qty=safe(terms.outstandingMinor+(restore?nominal:-nominal),"Native outstanding");if(qty<0||qty>terms.originalMinor||(qty===0)!==(next===0))throw Error("Native reversal or repayment violates principal conservation");debts.set(d.key,{...d,outstandingMinor:next,version:safe(d.version+1,"Debt version"),native:{...terms,outstandingMinor:qty}});}else debts.set(d.key,{...d,outstandingMinor:next,version:safe(d.version+1,"Debt version")});touched.add(d.key);
  }
  if(e.cashMinor!==0&&!e.walletFunding)cashMovements.push({sourceType:"debt-event",sourceId:e.id,key:"debt-event:"+e.id,ownerId,date:e.date,currency:"MYR",method,minor:e.cashMinor,kind:e.kind==="reverse"?"settlement-reversal":"settlement"});
  history.set(e.id,{event:structuredClone(e),method,cashMinor:e.cashMinor});operations.add(e.operationId);
 }
 return {obligations:[...debts.values()],cashMovements,personalEntries,fxAdjustments,fxGainMinor:total(fxAdjustments,a=>a.gainMinor),history:[...history.values()].map(x=>x.event)};
}
export function summarizeV3Debts(obligations,{ownerId,asOfDate}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 if(!Array.isArray(obligations))throw Error("Complete debts required");
 const groups=new Map(),ids=new Set();
 let receivableMinor=0,payableMinor=0;
 for(const d of obligations){
  if(d.ownerId!==ownerId||!["split","refund","overpayment","fx-confirmation"].includes(d.sourceType)||d.currency!=="MYR"||ids.has(textKey(d.key)))throw Error("Unverified debt identity");
  ids.add(d.key);v3Uuid(d.contactId,"contact ID");activity(d.activityId);direction(d.direction);
  requireCalendarDate(d.date);if(d.date>asOfDate)throw Error("Future debt");
  positive(d.originalMinor,"original debt");
  const n=d.outstandingMinor;
  if(!Number.isSafeInteger(n)||n<0||n>d.originalMinor)throw Error("Invalid outstanding debt");
  if(d.dueDate!==null)requireCalendarDate(d.dueDate);
  const k=scope(d),g=groups.get(k)||{key:k,contactId:d.contactId,activityId:d.activityId,currency:d.native?.currency??d.currency,receivableMinor:0,payableMinor:0,nativeReceivableMinor:0,nativePayableMinor:0,openCount:0,overdueCount:0};
  const field=d.direction+"Minor";
  g[field]=safe(g[field]+n,"Grouped debt");if(d.native){const f=d.direction==="receivable"?"nativeReceivableMinor":"nativePayableMinor";g[f]=safe(g[f]+d.native.outstandingMinor,"Nominal debt total");}
  if(d.direction==="receivable")receivableMinor=safe(receivableMinor+n,"Receivable");
  else payableMinor=safe(payableMinor+n,"Payable");
  if(n>0){g.openCount++;if(d.dueDate!==null&&d.dueDate<asOfDate)g.overdueCount++;}
  groups.set(k,g);
 }
 return {receivableMinor,payableMinor,netMinor:safe(receivableMinor-payableMinor,"Net debt"),groups:[...groups.values()].sort((a,b)=>cmp(a.key,b.key)).map(g=>({...g,netMinor:safe(g.receivableMinor-g.payableMinor,"Group net")}))};
}
// Stable notification identities; no writes or auto settlement. A read receipt
// is keyed by debt and content revision, not by a fresh ID each refresh.
export function projectV3DebtNotifications(obligations,{ownerId,asOfDate,readRevisions}){
 summarizeV3Debts(obligations,{ownerId,asOfDate});
 if(!readRevisions||typeof readRevisions!=="object"||Array.isArray(readRevisions))throw Error("Notification read-state unavailable");
 return obligations.filter(d=>d.outstandingMinor>0).map(d=>{
  const days=Math.floor((Date.parse(asOfDate+"T00:00:00Z")-Date.parse(d.date+"T00:00:00Z"))/86400000);
  const overdue=d.dueDate!==null&&d.dueDate<asOfDate;
  const revision=JSON.stringify([d.version,d.originalMinor,d.outstandingMinor,d.dueDate,overdue,...(d.native?[d.native.currency,d.native.outstandingMinor]:[])]);
  return {id:"debt:"+d.key,revision,contactId:d.contactId,activityId:d.activityId,direction:d.direction,currency:d.currency,...(d.native?{native:{...d.native}}:{}),date:d.date,dueDate:d.dueDate,daysOpen:days,originalMinor:d.originalMinor,repaidMinor:d.originalMinor-d.outstandingMinor,outstandingMinor:d.outstandingMinor,overdue,unread:readRevisions["debt:"+d.key]!==revision};
 }).sort((a,b)=>Number(b.overdue)-Number(a.overdue)||cmp(a.date,b.date)||cmp(a.id,b.id));
}

// Only this small service reads/writes the new split table. Existing writers stay untouched.
import {isFinanceActivityProtocolClient,requireProductionActivityRelease} from "./financeActivityReleaseTarget.js";
import {loadEveryOwnedRow} from "./financeData.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {calculateActivitySplit,splitMinorText,activitySplitPositions,activitySplitTotals,actualActivitySplitCashMinor,verifySplitPercentEvidence} from "./financeActivitySplit.js";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonical=x=>x===null||typeof x!=="object"?JSON.stringify(x):Array.isArray(x)?"["+x.map(canonical).join(",")+"]":"{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}";
const same=(a,b)=>canonical(a)===canonical(b);
const validText=(s,n)=>typeof s==="string"&&s.trim()===s&&s.length>0&&s.length<=n&&!/[\u0000-\u001f\u007f]/.test(s);
const validMinor=n=>Number.isSafeInteger(n)&&n>0&&n<=99999999999999;
const party=x=>x==="self"||uuid.test(String(x??""));
export function verifyActivitySplitEntry(row,ownerId,activities){
 if(!uuid.test(ownerId)||row?.user_id!==ownerId||!uuid.test(row.id)||!uuid.test(row.activity_id)||Number(row.version)!==1||!Number.isFinite(Date.parse(row.created_at))||!["expense","settlement","correction"].includes(row.kind))throw Error("Invalid saved Activity split identity");
 const p=row.payload;
 if(!p||p.activityId!==row.activity_id||!activities.some(a=>a.id===row.activity_id&&a.userId===ownerId))throw Error("Split Activity ownership mismatch");
 requireCalendarDate(p.date);
 if(row.kind==="expense"){
  if(!Array.isArray(p.shares)||!["equal","amount","percent","ratio"].includes(p.mode))throw Error("Invalid saved split shares");
  const quote=p.currency==="MYR"?null:{currency:p.currency,requestedDate:p.date,date:p.rateDate,rate:p.rate,source:p.rateSource};
  const rebuilt=calculateActivitySplit({...p,amount:splitMinorText(p.foreignMinor,p.foreignDigits),quote,participants:p.shares.map(x=>({id:x.id,name:x.name})),mode:"amount",values:Object.fromEntries(p.shares.map(x=>[x.id,splitMinorText(x.foreignMinor,p.foreignDigits)]))});
  const {actualCashMinor:actual,percentBps:percent,...reference}=p;
  if(!same({...rebuilt,mode:p.mode},reference))throw Error("Saved split money does not reconcile");
  if(Object.hasOwn(p,"actualCashMinor"))actualActivitySplitCashMinor(p);
  if(Object.hasOwn(p,"percentBps"))verifySplitPercentEvidence(p);
 }else if(row.kind==="correction"){
  if(Object.keys(p).length!==6||!["activityId","date","targetId","expectedVersion","action","replacement"].every(k=>Object.hasOwn(p,k))||!uuid.test(p.targetId)||!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<1||!["edit","void","restore"].includes(p.action))throw Error("Invalid saved split correction");
  if(p.action==="edit")verifyActivitySplitEntry({...row,kind:Array.isArray(p.replacement?.shares)?"expense":"settlement",payload:p.replacement},ownerId,activities);
  else if(p.replacement!==null)throw Error("Unexpected saved replacement");
 }else{
  if(Object.keys(p).length!==6||!["activityId","date","from","to","minor","method"].every(k=>Object.hasOwn(p,k))||!party(p.from)||!party(p.to)||p.from===p.to||!validMinor(p.minor)||((p.from==="self"||p.to==="self")?!validText(p.method,120):p.method!==null))throw Error("Invalid saved settlement");
 }
 return {id:row.id,activityId:row.activity_id,kind:row.kind,createdAt:row.created_at,version:1,...structuredClone(p)};
}
export function validateActivitySplitEntries(rows,ownerId,activities){
 if(!Array.isArray(rows))throw Error("Incomplete split data");
 const entries=rows.map(r=>verifyActivitySplitEntry(r,ownerId,activities));
 if(new Set(entries.map(e=>e.id)).size!==entries.length)throw Error("Duplicate split ID");
 const effective=activeActivitySplitEntries(entries);
 for(const a of activities){
  const bills=effective.filter(e=>e.activityId===a.id&&e.kind==="expense"),payments=effective.filter(e=>e.activityId===a.id&&e.kind==="settlement");
  const known=new Set(entries.filter(e=>e.activityId===a.id).flatMap(e=>e.kind==="expense"?e.shares.map(p=>p.id):e.kind==="correction"&&Array.isArray(e.replacement?.shares)?e.replacement.shares.map(p=>p.id):[]));
  if(payments.some(p=>!known.has(p.from)||!known.has(p.to)))throw Error("Unknown settlement participant");
  activitySplitPositions(bills,payments);
 }
 return entries;
}
// Corrections never replace an original cloud row. Fold only complete version chains.
export function effectiveActivitySplitEntries(entries){
 const rows=new Map(entries.filter(e=>e.kind!=="correction").map(e=>[e.id,e]));
 const changes=entries.filter(e=>e.kind==="correction").slice().sort((a,b)=>a.expectedVersion-b.expectedVersion);
 for(const c of changes){
  const prior=rows.get(c.targetId);
  if(!prior||!["expense","settlement"].includes(prior.kind)||prior.activityId!==c.activityId||prior.version!==c.expectedVersion||Boolean(prior.voided)!==(c.action==="restore"))throw Error("Incomplete or conflicting split correction chain");
  if(c.action==="edit"&&((Array.isArray(c.replacement?.shares)?"expense":"settlement")!==prior.kind))throw Error("Correction kind mismatch");
  if(prior.kind==="expense"&&c.action==="edit"&&(c.replacement.currency!==prior.currency||(prior.currency!=="MYR"&&(c.replacement.date!==prior.date||c.replacement.rate!==prior.rate||c.replacement.rateDate!==prior.rateDate||c.replacement.rateSource!==prior.rateSource))))throw Error("Historical FX correction mismatch");
  const next={...prior,...(c.action==="edit"?c.replacement:{}),version:prior.version+1,voided:c.action==="void",lastCorrectionId:c.id};
  if(prior.kind==="expense"&&c.action==="edit")for(const key of ["actualCashMinor","percentBps"])if(!Object.hasOwn(c.replacement,key))delete next[key];
  rows.set(prior.id,next);
 }
 return [...rows.values()];
}
export function activeActivitySplitEntries(entries){
 return effectiveActivitySplitEntries(entries).filter(e=>!e.voided);
}
export function canCorrectActivitySplit(entry,entries){
 if(!["expense","settlement"].includes(entry.kind))return false;
 return true;
}
export function buildActivitySplitCorrection(entry,action,replacement,date,entries){
 requireCalendarDate(date);
 const current=effectiveActivitySplitEntries(entries).find(e=>e.id===entry.id);
 if(!current||current.version!==entry.version||!canCorrectActivitySplit(current,entries))throw Error("Split changed; reopen and review");
 if(!["edit","void","restore"].includes(action)||Boolean(current.voided)!==(action==="restore"))throw Error("Invalid split correction state");
 if(action==="edit"){
  if(!replacement||replacement.activityId!==current.activityId||(Array.isArray(replacement.shares)?"expense":"settlement")!==current.kind||replacement.currency!==current.currency||!canCorrectActivitySplit({...current,date:replacement.date},entries))throw Error("Replacement affects an earlier settlement or currency");
  if(current.kind==="expense"&&current.currency!=="MYR"&&(replacement.date!==current.date||replacement.rate!==current.rate||replacement.rateDate!==current.rateDate||replacement.rateSource!==current.rateSource))throw Error("Retain original FX quote");
 }else if(replacement!==null)throw Error("Unexpected replacement");
 return {activityId:current.activityId,date,targetId:current.id,expectedVersion:current.version,action,replacement};
}
async function verifyOwner(client,ownerId){
 if(!isFinanceActivityProtocolClient(client)||!uuid.test(ownerId))throw Error("Split development is TEST only unless the production release target is verified");
 const {data:session,error:sessionError}=await client.auth.getSession();
 if(sessionError||session?.session?.user?.id!==ownerId||!session.session.access_token)throw Error("Split login not verified");
 const token=session.session.access_token;
 const {data,error}=await client.auth.getUser(token);
 if(error||data?.user?.id!==ownerId)throw Error("Split owner changed");
 await requireProductionActivityRelease(client,ownerId,token);
 return token;
}
export async function fetchActivitySplitEntriesTest(client,ownerId,activities,onProgress){
 await verifyOwner(client,ownerId);
 const rows=await loadEveryOwnedRow(client,"finance_activity_split_entries","id,user_id,activity_id,kind,payload,version,created_at",ownerId,onProgress);
 await verifyOwner(client,ownerId);
 return validateActivitySplitEntries(rows,ownerId,activities);
}
export async function saveActivitySplitEntryTest(client,{ownerId,activities,id,kind,payload,confirmedMatches=null}){
 if(!uuid.test(id)||!["expense","settlement","correction"].includes(kind))throw Error("Stable split request ID required");
 const token=await verifyOwner(client,ownerId);
 const args={p_id:id,p_kind:kind,p_payload:payload};
 const request=confirmedMatches===null?client.rpc("finance_activity_split_save",args):client.rpc("finance_activity_split_save_confirmed",{...args,p_matches:confirmedMatches});
 if(typeof request?.setHeader!=="function")throw Error("Cannot bind original split login");
 const {data,error}=await request.setHeader("Authorization","Bearer "+token);
 if(error)throw error;
 if(data?.id!==id||data.kind!==kind||!same(data.payload,payload))throw Error("Unverified split save");
 const entry=verifyActivitySplitEntry(data,ownerId,activities);
 await verifyOwner(client,ownerId);
 return entry;
}
// Read-only personal-expense rows for existing charts/filters. These IDs must NEVER
// be sent to the original Records/Activity link writers.
export function projectActivitySplitReadOnly(entries,asOfDate){
 return projectEffectiveActivitySplitReadOnly(activeActivitySplitEntries(entries),asOfDate);
}
// Already folded active rows; no changes to authoritative input.
export function projectEffectiveActivitySplitReadOnly(active,asOfDate){
 requireCalendarDate(asOfDate);
 const bills=active.filter(e=>e.kind==="expense"),settlements=active.filter(e=>e.kind==="settlement");
 const personalRows=bills.filter(s=>s.personalMinor>0).map(s=>({
  id:"activity-split:"+s.id,splitId:s.id,activityId:s.activityId,type:"expense",amount:s.personalMinor/100,category:s.category,
  method:s.payerId==="self"?s.method:"Split · Friend paid",note:s.note,date:s.date,version:s.version,
  deleted_at:null,source:"activity-split",fx_currency:s.currency==="MYR"?null:s.currency,
  fx_amount:s.currency==="MYR"?null:splitMinorText(s.shares.find(p=>p.id==="self").foreignMinor,s.foreignDigits),
  fx_rate:s.rate,fx_rate_date:s.rateDate,fx_provider:s.rateSource
 }));
 // These are DIFFERENCES between personal expense and cash, only for net-balance
 // calculations that already include personalRows. Account balances should use raw
 // ordinary records + actual cash movements instead, never the friend-paid label.
 const adjustments=[];
 for(const s of bills){const cash=actualActivitySplitCashMinor(s);if(s.date<=asOfDate&&s.personalMinor!==cash)adjustments.push({id:"activity-split-adjustment:"+s.id,date:s.date,sen:s.personalMinor-cash,kind:"split-adjustment",method:s.method});}
 for(const s of settlements)if(s.date<=asOfDate&&(s.from==="self"||s.to==="self"))adjustments.push({id:"activity-split-settlement:"+s.id,date:s.date,sen:s.from==="self"?-s.minor:s.minor,kind:"split-settlement",method:s.method});
 return {personalRows,adjustments,...activitySplitTotals(bills,settlements,asOfDate)};
}

export function withActivitySplitMethodBalances(base,splitProjection,normalize=x=>String(x||"").trim()){
 if(!splitProjection.movements.length)return base;
 const map=new Map(base.map(row=>[normalize(row.method),{...row,splitIn:0,splitOut:0}]));
 for(const m of splitProjection.movements){
  const method=normalize(m.method);if(!method)throw Error("Split actual account missing");
  if(!map.has(method))map.set(method,{method,openingBalance:0,income:0,expense:0,transferIn:0,transferOut:0,claimIn:0,claimOut:0,balance:0,splitIn:0,splitOut:0});
  const row=map.get(method);
  if(m.minor>0)row.splitIn=Math.round(row.splitIn*100+m.minor)/100;
  else row.splitOut=Math.round(row.splitOut*100-m.minor)/100;
  const next=Math.round(row.balance*100)+m.minor;
  if(!Number.isSafeInteger(next))throw Error("Split account balance exceeds safe precision");
  row.balance=next/100;
 }
 return [...map.values()];
}
export function activitySplitPersonalRecords(records,projection){
 return projection.personalRows.length?[...records,...projection.personalRows]:records;
}
export function activitySplitPersonalLinks(links,projection){
 return projection.personalRows.length?[...links,...projection.personalRows.map(r=>({id:r.id,recordId:r.id,activityId:r.activityId,removedAt:null,source:"activity-split"}))]:links;
}

// A lost response can be retried with exactly the same request. Only a hash
// and UUID are stored; no financial values or names are persisted locally.
const pendingKey=owner=>"mh-activity-split-pending:"+owner;
export function readPendingActivitySplit(owner,storage){
 const raw=storage.getItem(pendingKey(owner));
 if(raw===null)return null;
 const v=JSON.parse(raw);
 if(!uuid.test(v?.id??"")||!/^[a-f0-9]{64}$/.test(v?.hash??""))throw Error("Invalid pending split request marker. Do not submit another split until reviewed.");
 return v;
}
export async function activitySplitRequestHash(owner,kind,payload,cryptoProvider){
 const bytes=await cryptoProvider.subtle.digest("SHA-256",new TextEncoder().encode(canonical({owner,kind,payload})));
 return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("");
}
// A non-queued origin-wide lock covers marker migration, save, recovery and
// release. Never replay a queued click after another tab has completed it.
export async function withActivitySplitRequestLock(owner,locks,work){
 if(!uuid.test(owner)||typeof locks?.request!=="function")throw Error("Secure cross-tab request tracking is unavailable. Use a supported Chrome/Edge browser.");
 return locks.request("mh-finance-split:"+owner,{mode:"exclusive",ifAvailable:true},lock=>{
  if(!lock)throw Error("Another tab is saving or resolving a split. Review its result first.");
  return work();
 });
}
export async function prepareActivitySplitRequest(owner,kind,payload,storage,cryptoProvider){
 const hash=await activitySplitRequestHash(owner,kind,payload,cryptoProvider);
 const old=readPendingActivitySplit(owner,storage);
 if(old){if(old.hash!==hash)throw Error("A prior split save is unconfirmed. Retry exactly the same data or refresh to verify its receipt first.");return old.id;}
 const id=cryptoProvider.randomUUID();storage.setItem(pendingKey(owner),JSON.stringify({id,hash}));return id;
}
export function confirmActivitySplitRequest(owner,id,storage){
 if(readPendingActivitySplit(owner,storage)?.id===id)storage.removeItem(pendingKey(owner));
}

export function activityAnalysisScope(activityId,records,links,entries,asOfDate){
 const ids=new Set(links.filter(l=>l.activityId===activityId&&!l.removedAt).map(l=>String(l.recordId)));
 const ordinary=records.filter(r=>r.type==="expense"&&!r.deleted_at&&ids.has(String(r.id)));
 const events=activeActivitySplitEntries(entries).filter(e=>e.activityId===activityId);
 const projection=projectEffectiveActivitySplitReadOnly(events,asOfDate);
 const actualCashMinor=projection.cashDeltaMinor-ordinary.filter(r=>r.date<=asOfDate).reduce((n,r)=>n+Math.round(Number(r.amount)*100),0);
 return {ordinary,events,records:activitySplitPersonalRecords(ordinary,projection),adjustments:projection.adjustments,actualCashMinor};
}

// Reuse historic identities even after a correction removes a participant.
// The raw immutable history remains the source, not only effective bills.
export function activitySplitParticipantHistory(entries,activityId){
 const people=new Map();
 for(const e of entries){
  if(e.activityId!==activityId)continue;
  const shares=e.kind==="correction"?e.replacement?.shares:e.kind==="expense"?e.shares:null;
  for(const p of shares??[])if(!people.has(p.id))people.set(p.id,{id:p.id,name:p.name});
 }
 return [...people.values()];
}
// Local persistence retains ONLY an opaque hash and UUID. Migrate the old
// per-tab marker without silently replacing a different unconfirmed request.
export function durableActivitySplitStorage(owner,persistent,legacy){
 const old=readPendingActivitySplit(owner,legacy),current=readPendingActivitySplit(owner,persistent);
 if(old&&current&&!same(old,current))throw Error("Two unconfirmed split requests exist. Check both original tabs before retrying.");
 if(old&&!current){persistent.setItem(pendingKey(owner),JSON.stringify(old));if(!same(readPendingActivitySplit(owner,persistent),old))throw Error("Pending split marker was not persisted");}
 if(old)confirmActivitySplitRequest(owner,old.id,legacy);
 return persistent;
}
export function activitySplitReceiptPayload(entry){
 const {id,kind,createdAt,version,...payload}=entry;
 return payload;
}
export function matchingActivitySplitEntries(entries,kind,payload){
 if(kind!=="expense"&&kind!=="settlement")return [];
 // Exclude voided expense rows; actual repayments remain authoritative.
 const comparable=(p)=>kind==="settlement"?{activityId:p.activityId,date:p.date,from:p.from,to:p.to,minor:p.minor,method:p.method}:
 {activityId:p.activityId,date:p.date,currency:p.currency,foreignMinor:p.foreignMinor,totalMinor:p.totalMinor,category:p.category,note:p.note,payerId:p.payerId,method:p.method,shares:p.shares.map(x=>({id:x.id,foreignMinor:x.foreignMinor,myrMinor:x.myrMinor})).sort((a,b)=>a.id.localeCompare(b.id))};
 return activeActivitySplitEntries(entries).filter(e=>e.kind===kind&&same(comparable(e),comparable(payload)));
}
export async function activitySplitPendingMatches(owner,entry,pending,cryptoProvider){
 if(!pending||entry?.id!==pending.id)return false;
 const bytes=await cryptoProvider.subtle.digest("SHA-256",new TextEncoder().encode(canonical({owner,kind:entry.kind,payload:activitySplitReceiptPayload(entry)})));
 const hash=Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("");
 return hash===pending.hash;
}

// Separate read-only review and account history, never insert these projections
// in original records or feed actual cash amounts into personal expense charts.
export function activitySplitReviewRows(effective){
 return effective.filter(b=>b.kind==="expense"&&!b.voided).map(b=>({
  id:"activity-split:"+b.id,splitId:b.id,activityId:b.activityId,source:"activity-split",
  type:"expense",amount:Math.max(b.personalMinor,actualActivitySplitCashMinor(b))/100,category:b.category,note:b.note,date:b.date,version:b.version,
  method:b.payerId==="self"?b.method:"Split · Friend paid",deleted_at:null
 })).filter(b=>b.amount>0);
}
export function activitySplitAccountHistory(effective,asOfDate){
 return effective.filter(e=>!e.voided&&e.date<=asOfDate).flatMap(e=>{
  if(e.kind==="expense"&&actualActivitySplitCashMinor(e))return [{id:"split-cash:"+e.id,date:e.date,kind:"split-purchase",method:e.method,sen:-actualActivitySplitCashMinor(e),note:e.note||e.category}];
  if(e.kind==="settlement"&&(e.from==="self"||e.to==="self"))return [{id:"split-cash:"+e.id,date:e.date,kind:"split-settlement",method:e.method,sen:e.from==="self"?-e.minor:e.minor,note:"Split settlement"}];
  return [];
 });
}

export function activitySplitDuplicateConflict(error){
 if(error?.code!=="P0001"||error.message!=="Possible duplicate split or repayment; confirm current matching entries")return null;
 try{
  const rows=JSON.parse(error.details);
  if(!Array.isArray(rows)||!rows.length||rows.length>5000||rows.some(r=>Object.keys(r).length!==2||!uuid.test(r.id)||!Number.isSafeInteger(r.version)||r.version<1)||new Set(rows.map(r=>r.id)).size!==rows.length)return null;
  return rows;
 }catch{return null;}
}
export async function probeActivitySplitSafetyCapability(client,ownerId){
 try{
  const token=await verifyOwner(client,ownerId);
  const req=client.rpc("finance_split_safety_capability",{p_owner:ownerId});
  if(typeof req?.setHeader!=="function")return "unknown";
  const r=await req.setHeader("Authorization","Bearer "+token);
  await verifyOwner(client,ownerId);
  if(r.error?.code==="PGRST202"&&String(r.error.message||"").includes("finance_split_safety_capability"))return "legacy";
  return !r.error&&r.data===true?"ready":"unknown";
 }catch{return "unknown";}
}
export async function checkActivitySplitSafetyCapability(client,ownerId){return await probeActivitySplitSafetyCapability(client,ownerId)==="ready";}

export async function cancelActivitySplitRequestTest(client,{ownerId,activities,pending,cryptoProvider}){
 if(!uuid.test(pending?.id??"")||!/^([a-f0-9]{64})$/.test(pending?.hash??""))throw Error("Unconfirmed split request required");
 const token=await verifyOwner(client,ownerId);
 const request=client.rpc("finance_split_cancel_request",{p_id:pending.id});
 if(typeof request?.setHeader!=="function")throw Error("Cannot bind original split login");
 const {data,error}=await request.setHeader("Authorization","Bearer "+token);
 if(error)throw error;
 await verifyOwner(client,ownerId);
 if(data?.id!==pending.id)throw Error("Unverified request status");
 if(data.status==="cancelled")return {status:"cancelled",id:pending.id};
 if(data.status==="committed"){
  const receipt=verifyActivitySplitEntry(data.receipt,ownerId,activities);
  if(!await activitySplitPendingMatches(ownerId,receipt,pending,cryptoProvider))throw Error("Committed receipt differs from pending request; review history");
  return {status:"committed",id:pending.id,receipt};
 }
 throw Error("Unverified request status");
}

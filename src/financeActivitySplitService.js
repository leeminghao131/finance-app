// Only this small service reads/writes the new split table. Existing writers stay untouched.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {loadEveryOwnedRow} from "./financeData.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {calculateActivitySplit,splitMinorText,activitySplitPositions,activitySplitTotals} from "./financeActivitySplit.js";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canonical=x=>x===null||typeof x!=="object"?JSON.stringify(x):Array.isArray(x)?"["+x.map(canonical).join(",")+"]":"{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}";
const same=(a,b)=>canonical(a)===canonical(b);
const validText=(s,n)=>typeof s==="string"&&s.trim()===s&&s.length>0&&s.length<=n&&!/[\u0000-\u001f\u007f]/.test(s);
const validMinor=n=>Number.isSafeInteger(n)&&n>0&&n<=99999999999999;
const party=x=>x==="self"||uuid.test(String(x??""));
export function verifyActivitySplitEntry(row,ownerId,activities){
 if(!uuid.test(ownerId)||row?.user_id!==ownerId||!uuid.test(row.id)||!uuid.test(row.activity_id)||Number(row.version)!==1||!Number.isFinite(Date.parse(row.created_at))||!["expense","settlement"].includes(row.kind))throw Error("Invalid saved Activity split identity");
 const p=row.payload;
 if(!p||p.activityId!==row.activity_id||!activities.some(a=>a.id===row.activity_id&&a.userId===ownerId))throw Error("Split Activity ownership mismatch");
 requireCalendarDate(p.date);
 if(row.kind==="expense"){
  if(!Array.isArray(p.shares)||!["equal","amount","percent","ratio"].includes(p.mode))throw Error("Invalid saved split shares");
  const quote=p.currency==="MYR"?null:{currency:p.currency,requestedDate:p.date,date:p.rateDate,rate:p.rate,source:p.rateSource};
  const rebuilt=calculateActivitySplit({...p,amount:splitMinorText(p.foreignMinor,p.foreignDigits),quote,participants:p.shares.map(x=>({id:x.id,name:x.name})),mode:"amount",values:Object.fromEntries(p.shares.map(x=>[x.id,splitMinorText(x.foreignMinor,p.foreignDigits)]))});
  if(!same({...rebuilt,mode:p.mode},p))throw Error("Saved split money does not reconcile");
 }else{
  if(Object.keys(p).length!==6||!["activityId","date","from","to","minor","method"].every(k=>Object.hasOwn(p,k))||!party(p.from)||!party(p.to)||p.from===p.to||!validMinor(p.minor)||((p.from==="self"||p.to==="self")?!validText(p.method,120):p.method!==null))throw Error("Invalid saved settlement");
 }
 return {id:row.id,activityId:row.activity_id,kind:row.kind,createdAt:row.created_at,version:1,...structuredClone(p)};
}
export function validateActivitySplitEntries(rows,ownerId,activities){
 if(!Array.isArray(rows))throw Error("Incomplete split data");
 const entries=rows.map(r=>verifyActivitySplitEntry(r,ownerId,activities));
 if(new Set(entries.map(e=>e.id)).size!==entries.length)throw Error("Duplicate split ID");
 for(const a of activities){
  const bills=entries.filter(e=>e.activityId===a.id&&e.kind==="expense"),payments=entries.filter(e=>e.activityId===a.id&&e.kind==="settlement");
  activitySplitPositions(bills,payments);
 }
 return entries;
}
async function verifyOwner(client,ownerId){
 if(client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL||!uuid.test(ownerId))throw Error("Split development is TEST only");
 const {data:session,error:sessionError}=await client.auth.getSession();
 if(sessionError||session?.session?.user?.id!==ownerId||!session.session.access_token)throw Error("Split login not verified");
 const token=session.session.access_token;
 const {data,error}=await client.auth.getUser(token);
 if(error||data?.user?.id!==ownerId)throw Error("Split owner changed");
 return token;
}
export async function fetchActivitySplitEntriesTest(client,ownerId,activities,onProgress){
 await verifyOwner(client,ownerId);
 const rows=await loadEveryOwnedRow(client,"finance_activity_split_entries","id,user_id,activity_id,kind,payload,version,created_at",ownerId,onProgress);
 await verifyOwner(client,ownerId);
 return validateActivitySplitEntries(rows,ownerId,activities);
}
export async function saveActivitySplitEntryTest(client,{ownerId,activities,id,kind,payload}){
 if(!uuid.test(id)||!["expense","settlement"].includes(kind))throw Error("Stable split request ID required");
 const token=await verifyOwner(client,ownerId);
 const request=client.rpc("finance_activity_split_save",{p_id:id,p_kind:kind,p_payload:payload});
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
 requireCalendarDate(asOfDate);
 const bills=entries.filter(e=>e.kind==="expense"),settlements=entries.filter(e=>e.kind==="settlement");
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
 for(const s of bills)if(s.date<=asOfDate&&s.personalMinor!==s.cashMinor)adjustments.push({id:"activity-split-adjustment:"+s.id,date:s.date,sen:s.personalMinor-s.cashMinor,kind:"split-adjustment",method:s.method});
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
 try{const v=JSON.parse(storage.getItem(pendingKey(owner))||"null");return uuid.test(v?.id??"")&&/^[a-f0-9]{64}$/.test(v?.hash??"")?v:null;}catch{return null;}
}
export async function prepareActivitySplitRequest(owner,kind,payload,storage,cryptoProvider){
 const bytes=await cryptoProvider.subtle.digest("SHA-256",new TextEncoder().encode(canonical({owner,kind,payload})));
 const hash=Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("");
 const old=readPendingActivitySplit(owner,storage);
 if(old){if(old.hash!==hash)throw Error("A prior split save is unconfirmed. Retry exactly the same data or refresh to verify its receipt first.");return old.id;}
 const id=cryptoProvider.randomUUID();storage.setItem(pendingKey(owner),JSON.stringify({id,hash}));return id;
}
export function confirmActivitySplitRequest(owner,id,storage){
 if(readPendingActivitySplit(owner,storage)?.id===id)storage.removeItem(pendingKey(owner));
}

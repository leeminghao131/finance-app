// TEST-only atomic ordinary Expense + Activity association. No legacy writer
// changes; the persistent marker contains UUIDs, version, and opaque hashes.
import {isFinanceActivityProtocolClient,requireProductionActivityRelease} from "./financeActivityReleaseTarget.js";
import {getRecordRequestId,assertRecoveredRecordMatchesPayload} from "./financeSaveIdempotency.js";
import {normalizeActivityLink} from "./financeActivity.js";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const key=owner=>"mh-activity-atomic-expense:"+owner;
const hash=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export function readAtomicActivityExpense(owner,storage){
 const raw=storage.getItem(key(owner));
 if(!raw)return null;
 const p=JSON.parse(raw);
 if(!uuid.test(p?.activityId)||!Number.isSafeInteger(p.activityVersion)||p.activityVersion<1||!uuid.test(p.request?.requestId)||!hash(p.request.fingerprint)||
 !["myr","fx"].includes(p.request.intent)||(p.request.intent==="fx"?!hash(p.request.fxFingerprint):Object.hasOwn(p.request,"fxFingerprint")))throw Error("Invalid pending Activity Expense marker; do not submit another expense");
 return p;
}
export async function prepareAtomicActivityExpense(owner,payload,activity,storage,cryptoProvider){
 if(!uuid.test(owner)||payload.user_id!==owner||payload.type!=="expense")throw Error("Invalid atomic expense owner");
 const old=readAtomicActivityExpense(owner,storage);
 let data=old?JSON.stringify(old.request):null;
 const temporary={getItem:()=>data,setItem:(_k,v)=>{data=v;}};
 const id=await getRecordRequestId(owner,payload,temporary,cryptoProvider);
 if(old){if(id!==old.request.requestId)throw Error("Prior Activity Expense is unconfirmed; retry the same data or resolve it first");return old;}
 if(!activity||activity.userId!==owner||activity.status!=="active"||activity.deletedAt||!uuid.test(activity.id)||!Number.isSafeInteger(activity.version)||activity.version<1)throw Error("Select verified active Activity");
 const marker={activityId:activity.id,activityVersion:activity.version,request:JSON.parse(data)};
 if(readAtomicActivityExpense(owner,storage))throw Error("Another tab has a pending Activity Expense");
 storage.setItem(key(owner),JSON.stringify(marker));
 if(readAtomicActivityExpense(owner,storage)?.request.requestId!==id)throw Error("Pending Activity Expense storage changed");
 return marker;
}
export function confirmAtomicActivityExpense(owner,id,storage){
 if(readAtomicActivityExpense(owner,storage)?.request.requestId===id)storage.removeItem(key(owner));
}
async function ownerToken(client,owner){
 if(!isFinanceActivityProtocolClient(client)||!uuid.test(owner))throw Error("Atomic Activity Expense is TEST only unless the production release target is verified");
 const s=await client.auth.getSession(),token=s.data?.session?.access_token;
 if(s.error||s.data?.session?.user?.id!==owner||!token)throw Error("Unverified TEST login");
 const u=await client.auth.getUser(token);
 if(u.error||u.data?.user?.id!==owner)throw Error("Account changed");
 await requireProductionActivityRelease(client,owner,token);
 return token;
}
async function rpc(client,owner,name,args){
 const token=await ownerToken(client,owner),req=client.rpc(name,args);
 if(typeof req?.setHeader!=="function")throw Error("Cannot bind original TEST login");
 const result=await req.setHeader("Authorization","Bearer "+token);
 if(result.error)throw result.error;
 await ownerToken(client,owner);
 return result.data;
}
export async function probeAtomicActivityExpenseCapability(client,owner){
 try{return await rpc(client,owner,"finance_activity_atomic_capability",{p_owner:owner})===true?"ready":"unknown";}
 catch(e){return e?.code==="PGRST202"&&String(e.message||"").includes("finance_activity_atomic_capability")?"legacy":"unknown";}
}
export async function checkAtomicActivityExpenseCapability(client,owner){return await probeAtomicActivityExpenseCapability(client,owner)==="ready";}
function verifyReceipt(data,owner,marker,payload){
 const row=data?.record,link=data?.link;
 if(row?.user_id!==owner||row.client_request_id!==marker.request.requestId||row.deleted_at||!link||link.user_id!==owner||link.activity_id!==marker.activityId||String(link.record_id)!==String(row.id)||link.removed_at)throw Error("Original Expense or Activity link differs; review cloud history");
 assertRecoveredRecordMatchesPayload(row,payload);
 return {data:row,link:normalizeActivityLink(link)};
}
export async function saveAtomicActivityExpense(client,owner,marker,payload){
 const data=await rpc(client,owner,"finance_activity_create_expense_atomic",{p_id:marker.request.requestId,p_activity:marker.activityId,p_activity_version:marker.activityVersion,p_payload:payload});
 return verifyReceipt(data,owner,marker,payload);
}
export async function resolveAtomicActivityExpense(client,owner,marker,cryptoProvider){
 const data=await rpc(client,owner,"finance_activity_resolve_expense_request",{p_id:marker.request.requestId});
 if(data?.id!==marker.request.requestId)throw Error("Unverified Activity Expense request status");
 if(data.status==="cancelled")return {status:"cancelled"};
 if(data.status!=="committed")throw Error("Unverified Activity Expense request status");
 const row=data.record;
 if(row?.user_id!==owner||row.client_request_id!==marker.request.requestId)throw Error("Original expense identity differs");
 let serialized=JSON.stringify(marker.request);
 const temp={getItem:()=>serialized,setItem:(_k,v)=>{serialized=v;}};
 const recovered=await getRecordRequestId(owner,row,temp,cryptoProvider);
 // The immutable request identity establishes that a write happened, even if
 // another device subsequently changed or removed the original association.
 if(recovered!==marker.request.requestId||row.deleted_at||data.link?.user_id!==owner||data.link?.activity_id!==marker.activityId||String(data.link?.record_id)!==String(row.id)||data.link?.removed_at)return {status:"committedChanged",recordId:String(row.id)};
 return {status:"committed",...verifyReceipt(data,owner,marker,row)};
}

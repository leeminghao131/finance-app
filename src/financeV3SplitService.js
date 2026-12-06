// Isolated TEST-only persistence. Never imported by existing App or finance writers.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {loadEveryOwnedRow} from "./financeData.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {validateV3SplitActivityFields} from "./financeV3Activity.js";
import {v3Uuid} from "./financeV3Contacts.js";
import {previewV3Split} from "./financeV3SplitCore.js";
import {verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {buildV3SplitCreateCommand,fingerprintV3Command,verifyV3CreateReceipt} from "./financeV3SplitCommand.js";
const TABLE="finance_v3_splits";
const COLS="id,user_id,operation_id,version,expense_date,payload,computed,fingerprint,created_at";
async function verifyOwner(client,target,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("V3 splits are TEST only");
 const {data,error}=await client.auth.getUser();
 if(error)throw error;
 if(data?.user?.id!==ownerId)throw Error("Split owner not authenticated");
}
const cmp=(a,b)=>a<b?-1:a>b?1:0;
function canonical(v){
 if(v===null||typeof v==="string"||typeof v==="boolean")return JSON.stringify(v);
 if(typeof v==="number"&&Number.isSafeInteger(v))return JSON.stringify(v===0?0:v);
 if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
 if(v&&Object.getPrototypeOf(v)===Object.prototype)return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
 throw Error("Invalid server split projection");
}
function orderedProjection(x){
 if(!x||!Array.isArray(x.allocations)||!Array.isArray(x.cashByMethod)||!Array.isArray(x.obligations))throw Error("Incomplete split projection");
 return {...x,allocations:[...x.allocations].sort((a,b)=>cmp(a.participantId,b.participantId)),
 cashByMethod:[...x.cashByMethod].sort((a,b)=>cmp(a.methodId,b.methodId)),
 obligations:[...x.obligations].sort((a,b)=>cmp(a.contactId,b.contactId)||cmp(a.direction,b.direction))};
}
export async function validateV3SavedSplit(row,ownerId,cryptoProvider){
 v3Uuid(ownerId,"owner ID");
 if(row?.user_id!==ownerId||![1,"1"].includes(row.version))throw Error("Split owner or version mismatch");
 const id=v3Uuid(row.id,"split ID"),operationId=v3Uuid(row.operation_id,"operation ID"),p=row.payload;
 if(!p||p.ownerId!==ownerId||p.splitId!==id||p.selfId!=="self"||p.schemaVersion!==1||p.expectedVersion!==0||p.kind!=="split.create"||p.currency!=="MYR"||p.date!==row.expense_date)throw Error("Invalid split authority");
 validateV3SplitActivityFields(p);
 requireCalendarDate(p.date);
 if(typeof row.created_at!=="string"||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid split creation time");
 verifyV3FxSplitPayload(p);
 const computed=previewV3Split(p);
 if(canonical(orderedProjection(computed))!==canonical(orderedProjection(row.computed)))throw Error("Server split projection mismatch");
 if(row.fingerprint!==await fingerprintV3Command({payload:p},cryptoProvider))throw Error("Split fingerprint mismatch");
 return {sourceType:"split",id,operationId,ownerId,version:1,date:p.date,payload:structuredClone(p),computed,createdAt:new Date(row.created_at).toISOString()};
}
export async function loadV3SplitsTest(client,{target,ownerId,cryptoProvider}){
 await verifyOwner(client,target,ownerId);
 const rows=await loadEveryOwnedRow(client,TABLE,COLS,ownerId);
 const result=await Promise.all(rows.map(row=>validateV3SavedSplit(row,ownerId,cryptoProvider)));
 if(new Set(result.map(x=>x.operationId)).size!==result.length)throw Error("Duplicate split operation ID");
 await verifyOwner(client,target,ownerId);
 return result;
}
// A future encrypted journal must persist this exact intent and fingerprint together.
// On a lost ACK retry, do not rebuild the command from changed categories or contacts.
export async function submitV3FrozenSplitCommandTest(client,{target,ownerId,command,expectedFingerprint,cryptoProvider}){
 if(!command?.payload||command.payload.ownerId!==ownerId||command.payload.kind!=="split.create"||command.payload.currency!=="MYR")throw Error("Invalid frozen split command");
 const intent=structuredClone({operationId:command.operationId,payload:command.payload});
 verifyV3FxSplitPayload(intent.payload);
 v3Uuid(intent.operationId,"operation ID");v3Uuid(intent.payload.splitId,"split ID");
 if(typeof expectedFingerprint!=="string"||!/^[0-9a-f]{64}$/.test(expectedFingerprint)||await fingerprintV3Command(intent,cryptoProvider)!==expectedFingerprint)throw Error("Frozen split fingerprint mismatch");
 await verifyOwner(client,target,ownerId);
 // Never send client computed amount, balance, debt or trusted server flags.
 const {data,error}=await client.rpc("finance_v3_create_split",{p_operation_id:intent.operationId,p_payload:intent.payload});
 if(error)throw error;
 const receipt=await verifyV3CreateReceipt(intent,data,cryptoProvider);
 await verifyOwner(client,target,ownerId);
 return receipt;
}
export async function createV3SplitTest(client,{target,draft,context,cryptoProvider}){
 await verifyOwner(client,target,context.ownerId);
 const command=buildV3SplitCreateCommand(draft,context);
 const expectedFingerprint=await fingerprintV3Command(command,cryptoProvider);
 return submitV3FrozenSplitCommandTest(client,{target,ownerId:context.ownerId,command,expectedFingerprint,cryptoProvider});
}

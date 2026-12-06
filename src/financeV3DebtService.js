// V3 TEST-only debt event transport. No UI call site or legacy financial mutation.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {loadEveryOwnedRow} from "./financeData.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid} from "./financeV3Contacts.js";
import {projectV3Splits} from "./financeV3LedgerProjection.js";
import {replayV3DebtEvents} from "./financeV3DebtProjection.js";
import {validateV3SettlementExcess} from "./financeV3SettlementExcess.js";
import {validateV3SettlementFx} from "./financeV3SettlementFx.js";
import {validateV3NativeEvidence} from "./financeV3NativeDebt.js";
const TABLE="finance_v3_debt_events",COLS="id,user_id,operation_id,sequence,event_date,payload,created_at";
const MAX=99999999999999;
const eventKeys=["id","operationId","sequence","ownerId","contactId","date","currency","kind","direction","method","cashMinor","allocations","allowCrossActivity","reversesEventId"];
function exactKeys(v,keys){return v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));}
function positive(n,label){if(!Number.isSafeInteger(n)||n<1||n>MAX)throw Error("Invalid "+label);return n;}
function canonical(v){
 if(v===null||typeof v==="string"||typeof v==="boolean"||Number.isSafeInteger(v))return JSON.stringify(v);
 if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
 if(v&&Object.getPrototypeOf(v)===Object.prototype)return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
 throw Error("Invalid debt event data");
}
async function verifyOwner(client,target,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("V3 debt events are TEST only");
 const {data,error}=await client.auth.getUser();
 if(error)throw error;
 if(data?.user?.id!==ownerId)throw Error("Debt event owner not authenticated");
}
export function validateV3DebtEventEnvelope(event,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!(exactKeys(event,eventKeys)||exactKeys(event,[...eventKeys,"excess"])||exactKeys(event,[...eventKeys,"fx"])||exactKeys(event,[...eventKeys,"native"])||exactKeys(event,[...eventKeys,"native","walletFunding"])||exactKeys(event,[...eventKeys,"walletFunding"]))||event.ownerId!==ownerId||event.currency!=="MYR"||typeof event.allowCrossActivity!=="boolean")throw Error("Invalid debt event envelope or owner");
 v3Uuid(event.id,"event ID");v3Uuid(event.operationId,"operation ID");v3Uuid(event.contactId,"contact ID");
 if(Object.hasOwn(event,"walletFunding")&&(!exactKeys(event.walletFunding,["expectedVersion"])||!Number.isSafeInteger(event.walletFunding.expectedVersion)||event.walletFunding.expectedVersion<0||event.walletFunding.expectedVersion>=MAX||event.id===event.operationId||!(event.kind==="settlement"&&event.native||event.kind==="reverse")||typeof event.method!=="string"||!event.method.startsWith("WALLET:")||event.kind==="settlement"&&event.method!=="WALLET:"+event.native.currency))throw Error("Invalid wallet settlement funding");
 validateV3SettlementExcess(event);validateV3SettlementFx(event);validateV3NativeEvidence(event);
 positive(event.sequence,"event sequence");requireCalendarDate(event.date);
 if(!Number.isSafeInteger(event.cashMinor)||Math.abs(event.cashMinor)>MAX)throw Error("Invalid settlement cash");
 if(!["settlement","offset","reverse","denominate"].includes(event.kind))throw Error("Unsupported debt event");
 if(event.kind==="reverse")v3Uuid(event.reversesEventId,"reversal target");
 else if(event.reversesEventId!==null)throw Error("Unexpected reversal target");
 if(event.method!==null&&(typeof event.method!=="string"||!event.method||event.method!==event.method.trim()||[...event.method].length>120||/[\u0000-\u001f\u007f]/u.test(event.method)))throw Error("Invalid cash method");
 if(event.direction!==null&&!["receivable","payable"].includes(event.direction))throw Error("Invalid debt direction");
 if(!Array.isArray(event.allocations)||!event.allocations.length||event.allocations.length>2000)throw Error("Explicit allocations required");
 const seen=new Set();
 for(const a of event.allocations){
  if(!exactKeys(a,["debtKey","minor","expectedVersion"])||typeof a.debtKey!=="string")throw Error("Invalid allocation shape");
  const parts=a.debtKey.split(":");
  if(parts.length!==5||!["split","refund","overpayment","fx-confirmation"].includes(parts[0])||parts[2]!=="debt"||parts[3]!==event.contactId||!["receivable","payable"].includes(parts[4])||seen.has(a.debtKey))throw Error("Invalid or duplicate debt key");
  v3Uuid(parts[1],"source split ID");seen.add(a.debtKey);
  positive(a.minor,"allocated amount");positive(a.expectedVersion,"debt version");
 }
 return structuredClone(event);
}
export function validateV3SavedDebtEvent(row,ownerId){
 if(row?.user_id!==ownerId)throw Error("Saved debt event owner mismatch");
 const e=validateV3DebtEventEnvelope(row.payload,ownerId);
 if(row.id!==e.id||row.operation_id!==e.operationId||![e.sequence,String(e.sequence)].includes(row.sequence)||row.event_date!==e.date||typeof row.created_at!=="string"||!Number.isFinite(Date.parse(row.created_at)))throw Error("Saved debt event identity mismatch");
 return e;
}
export async function loadV3DebtEventsTest(client,{target,ownerId,onProgress}){
 await verifyOwner(client,target,ownerId);
 const rows=await loadEveryOwnedRow(client,TABLE,COLS,ownerId,onProgress);
 const events=rows.map(row=>validateV3SavedDebtEvent(row,ownerId)).sort((a,b)=>a.sequence-b.sequence);
 if(events.some((e,i)=>e.sequence!==i+1)||new Set(events.map(e=>e.operationId)).size!==events.length)throw Error("Incomplete or duplicate debt event history");
 await verifyOwner(client,target,ownerId);
 return events;
}
export function buildV3DebtEvent(draft,{snapshot,ownerId,asOfDate}){
 if(snapshot?.ownerId!==ownerId||snapshot.asOfDate!==asOfDate||!Array.isArray(snapshot.splits)||!Array.isArray(snapshot.debtEvents)||draft?.ownerId!==ownerId)throw Error("Complete owner settlement snapshot required");
 const e=validateV3DebtEventEnvelope({...draft,sequence:snapshot.debtEvents.length+1},ownerId);
 const projection=projectV3Splits(snapshot.splits,{ownerId,asOfDate,activities:snapshot.legacy?.activities??[],refunds:snapshot.refunds??[],fxConfirmations:snapshot.fxConfirmations??[],splitMoves:snapshot.splitMoves??[],debtEvents:snapshot.debtEvents,splitChanges:snapshot.splitChanges??[],debtStates:snapshot.debtStates??[],receipts:snapshot.receipts??[]});
 replayV3DebtEvents(projection.obligations,[...snapshot.debtEvents,e],{ownerId,asOfDate});
 return e;
}
// Freeze the exact event before network I/O. Retry the same event even if the
// cloud sequence has advanced after the original commit. Never infer success
// from a duplicate error or HTTP status. The server receipt includes full intent.
export async function submitV3FrozenDebtEventTest(client,{target,ownerId,event}){
 const frozen=validateV3DebtEventEnvelope(event,ownerId);
 // Independent TEST migration 20261206135322 validates the native batch shape.
 // The same owner/target checks and exact receipt contract apply to every event.
 await verifyOwner(client,target,ownerId);
 const {data,error}=await client.rpc("finance_v3_append_debt_event",{p_payload:structuredClone(frozen)});
 if(error)throw error;
 if(!data||data.status!=="committed"||data.ownerId!==ownerId||data.id!==frozen.id||data.operationId!==frozen.operationId||data.sequence!==frozen.sequence||canonical(data.payload)!==canonical(frozen))throw Error("Unverified debt event receipt or operation conflict");
 await verifyOwner(client,target,ownerId);
 return {id:frozen.id,operationId:frozen.operationId,sequence:frozen.sequence,ownerId,status:"committed",payload:structuredClone(frozen)};
}

// Owner-scoped append-only due-date and notification read receipts.
// This metadata NEVER changes amount, cash, debt version, settlement or expense.
import {v3Uuid} from "./financeV3Contacts.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
const fields=["ownerId","operationId","kind","debtKey","expectedVersion","dueDate","readRevision"];
const MAX=99999999999999;
const canonical=v=>{
 if(v===null||typeof v==="string"||typeof v==="boolean"||Number.isSafeInteger(v))return JSON.stringify(v);
 if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
 if(v&&Object.getPrototypeOf(v)===Object.prototype)return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
 throw Error("Invalid debt state data");
};
export function validateV3DebtStateCommand(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!p||Object.getPrototypeOf(p)!==Object.prototype||Object.keys(p).length!==fields.length||fields.some(k=>!Object.hasOwn(p,k))||p.ownerId!==ownerId||p.kind!=="debt.state")throw Error("Invalid debt state owner or envelope");
 v3Uuid(p.operationId,"operation ID");
 if(typeof p.debtKey!=="string")throw Error("Invalid debt key");
 const parts=p.debtKey.split(":");
 if(parts.length!==5||!["split","refund","overpayment","fx-confirmation"].includes(parts[0])||parts[2]!=="debt"||!["receivable","payable"].includes(parts[4]))throw Error("Invalid debt key");
 v3Uuid(parts[1],"split ID");v3Uuid(parts[3],"contact ID");
 if(!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<0||p.expectedVersion>=MAX)throw Error("Invalid notification version");
 if(p.dueDate!==null)requireCalendarDate(p.dueDate);
 if(p.readRevision!==null&&(typeof p.readRevision!=="string"||!p.readRevision||p.readRevision.length>256||/[\u0000-\u001f\u007f]/u.test(p.readRevision)))throw Error("Invalid read revision");
 return structuredClone(p);
}
export function verifyV3DebtStateReceipt(p,r,ownerId){
 const cmd=validateV3DebtStateCommand(p,ownerId);
 if(!r||r.status!=="committed"||r.ownerId!==ownerId||r.operationId!==cmd.operationId||r.debtKey!==cmd.debtKey||r.version!==cmd.expectedVersion+1||canonical(r.payload)!==canonical(cmd))throw Error("Unverified debt state receipt");
 return {status:"committed",ownerId,operationId:cmd.operationId,debtKey:cmd.debtKey,version:r.version,payload:cmd};
}
export function decodeV3DebtStateRow(row,ownerId){
 if(row?.user_id!==ownerId||row.id!==row.payload?.operationId||row.debt_key!==row.payload?.debtKey||typeof row.created_at!=="string"||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved debt state identity");
 return verifyV3DebtStateReceipt(row.payload,{status:"committed",ownerId,operationId:row.id,debtKey:row.debt_key,version:Number(row.version),payload:row.payload},ownerId);
}
export function projectV3DebtStates(obligations,events,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!Array.isArray(obligations)||!Array.isArray(events))throw Error("Complete debt and notification history required");
 const byKey=new Map(),ops=new Set();
 for(const d of obligations){
  if(d.ownerId!==ownerId||typeof d.key!=="string"||byKey.has(d.key))throw Error("Invalid debt notification authority");
  byKey.set(d.key,d);
 }
 const latest=new Map();
 const checked=events.map(e=>verifyV3DebtStateReceipt(e?.payload,e,ownerId)).sort((a,b)=>a.debtKey<b.debtKey?-1:a.debtKey>b.debtKey?1:a.version-b.version);
 for(const r of checked){
  const origin=byKey.get(r.debtKey);
  if(!origin||ops.has(r.operationId)||r.version!==(latest.get(r.debtKey)?.version??0)+1)throw Error("Debt state history missing, duplicate or outside owner authority");
  if(r.payload.dueDate!==null&&r.payload.dueDate<origin.date)throw Error("Due date predates debt");
  latest.set(r.debtKey,r);ops.add(r.operationId);
 }
 const readRevisions=Object.create(null);
 const projected=obligations.map(d=>{
  const state=latest.get(d.key);
  if(state?.payload.readRevision!==null&&state?.payload.readRevision!==undefined)readRevisions["debt:"+d.key]=state.payload.readRevision;
  return {...d,dueDate:state?state.payload.dueDate:(d.dueDate??null)};
 });
 return {obligations:projected,readRevisions,latest:[...latest.values()]};
}
export function buildV3DebtStateCommand({snapshot,debtKey,operationId,dueDate,readRevision}){
 const ownerId=snapshot?.ownerId;
 if(snapshot?.authoritySchema!==1||snapshot.notificationAuthority!==1||!Array.isArray(snapshot.debtStates)||!Array.isArray(snapshot.debt?.obligations))throw Error("Complete confirmed debt state snapshot required");
 const state=projectV3DebtStates(snapshot.debt.obligations,snapshot.debtStates,ownerId);
 const original=state.obligations.find(d=>d.key===debtKey);
 if(!original)throw Error("Unknown owner debt");
 const prior=state.latest.find(r=>r.debtKey===debtKey);
 const cmd=validateV3DebtStateCommand({ownerId,operationId,kind:"debt.state",debtKey,expectedVersion:prior?.version??0,dueDate:dueDate===undefined?prior?.payload.dueDate??null:dueDate,readRevision:readRevision===undefined?prior?.payload.readRevision??null:readRevision},ownerId);
 if(cmd.dueDate!==null&&cmd.dueDate<original.date)throw Error("Due date predates debt");
 return cmd;
}
export async function submitV3DebtStateTest(client,{target,ownerId,command}){
 const p=validateV3DebtStateCommand(command,ownerId);
 async function verify(){
  if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Debt state is TEST only");
  const {data,error}=await client.auth.getUser();if(error)throw error;
  if(data?.user?.id!==ownerId)throw Error("Debt state owner not authenticated");
 }
 await verify();
 const {data,error}=await client.rpc("finance_v3_apply_debt_state",{p_payload:structuredClone(p)});
 if(error)throw error;
 const r=verifyV3DebtStateReceipt(p,data,ownerId);
 await verify();return r;
}

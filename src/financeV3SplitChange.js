// Immutable correction history. Originals remain available for audit and lost ACK recovery.
import {v3Uuid} from "./financeV3Contacts.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {previewV3Split} from "./financeV3SplitCore.js";
const fields=["ownerId","operationId","kind","splitId","expectedVersion","replacementId","replacementOperationId","replacement"];
const exact=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
export function validateV3SplitChange(p,ownerId){
 v3Uuid(ownerId,"Owner");if(!exact(p,fields)||p.ownerId!==ownerId||!["split.void","split.restore","split.replace"].includes(p.kind)||!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<1||p.expectedVersion>=99999999999999)throw Error("Invalid split correction command");
 v3Uuid(p.operationId,"Operation");v3Uuid(p.splitId,"Split");
 if(p.kind==="split.replace"){
  v3Uuid(p.replacementId,"Replacement");v3Uuid(p.replacementOperationId,"Replacement operation");
  const q=p.replacement;
  if(new Set([p.operationId,p.splitId,p.replacementId,p.replacementOperationId]).size!==4||!q||q.ownerId!==ownerId||q.splitId!==p.replacementId||q.kind!=="split.create"||q.currency!=="MYR"||q.schemaVersion!==1||q.expectedVersion!==0||Object.hasOwn(q,"fx")||Object.hasOwn(q,"walletFunding"))throw Error("Invalid MYR replacement split");
  previewV3Split(q);
 }else if(p.replacement!==null||p.replacementId!==null||p.replacementOperationId!==null)throw Error("Unexpected replacement");
 return structuredClone(p);
}
export function verifyV3SplitChangeReceipt(p,r,ownerId){
 const cmd=validateV3SplitChange(p,ownerId);
 if(r?.status!=="committed"||r.ownerId!==ownerId||r.operationId!==cmd.operationId||r.splitId!==cmd.splitId||r.version!==cmd.expectedVersion+1||canonical(r.payload)!==canonical(cmd))throw Error("Unverified split correction receipt");
 return {status:"committed",ownerId,operationId:cmd.operationId,splitId:cmd.splitId,version:r.version,payload:cmd};
}
export function decodeV3SplitChange(row,ownerId){
 if(row?.user_id!==ownerId||row.id!==row.payload?.operationId||row.split_id!==row.payload?.splitId||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved split correction");
 return verifyV3SplitChangeReceipt(row.payload,{status:"committed",ownerId,operationId:row.id,splitId:row.split_id,version:Number(row.version),payload:row.payload},ownerId);
}
export function projectV3SplitChanges(splits,changes=[],ctx={}){
 const {ownerId}=ctx;
 if(!Array.isArray(splits)||!Array.isArray(changes))throw Error("Complete split correction history required");
 const byId=new Map(splits.map(s=>[s.id,s])),states=new Map(splits.map(s=>[s.id,{version:1,status:"active"}])),ops=new Set(),replacements=new Set();
 for(const r of changes.map(r=>verifyV3SplitChangeReceipt(r.payload,r,ownerId)).sort((a,b)=>a.splitId.localeCompare(b.splitId)||a.version-b.version)){
  const p=r.payload,s=byId.get(p.splitId),state=states.get(p.splitId);
  if(!s||s.payload.fx||s.payload.walletFunding||ops.has(r.operationId)||state.version!==p.expectedVersion||(p.kind==="split.restore"?state.status!=="void":state.status!=="active"))throw Error("Invalid split correction history or revision");
  if(p.kind==="split.replace"){
   const next=byId.get(p.replacementId);
   if(!next||next.operationId!==p.replacementOperationId||canonical(next.payload)!==canonical(p.replacement)||replacements.has(next.id))throw Error("Missing exact replacement split");
   replacements.add(next.id);
  }
  ops.add(r.operationId);states.set(p.splitId,{version:r.version,status:p.kind==="split.restore"?"active":p.kind==="split.void"?"void":"replaced",replacementId:p.replacementId});
 }
 for(const [id,state] of states)if(state.status!=="active"&&hasV3SplitDependencies(ctx,id))throw Error("Inactive split has dependent history");
 return states;
}
export function hasV3SplitDependencies(s,id){
 const prefix="split:"+id+":";
 return (s.refunds??[]).some(r=>r.payload.splitId===id)||(s.fxConfirmations??[]).some(r=>r.payload.splitId===id)||(s.splitMoves??[]).some(r=>r.payload.splitId===id)||(s.debtEvents??[]).some(e=>e.allocations.some(a=>a.debtKey.startsWith(prefix)))||(s.debtStates??[]).some(r=>r.debtKey.startsWith(prefix))||(s.receipts??[]).some(r=>r.sourceType==="split"&&r.sourceId===id);
}
export function activeV3Splits(s){
 const states=projectV3SplitChanges(s.splits,s.splitChanges??[],s);
 return s.splits.filter(r=>states.get(r.id).status==="active");
}
export function buildV3SplitChange({snapshot,splitId,operationId,kind,replacement=null}){
 if(snapshot?.splitChangeAuthority!==1)throw Error("Verified split correction authority required");
 const s=snapshot.splits.find(r=>r.id===splitId),state=projectV3SplitChanges(snapshot.splits,snapshot.splitChanges,snapshot).get(splitId);
 if(!s||s.payload.fx||s.payload.walletFunding||hasV3SplitDependencies(snapshot,splitId)||!state||(kind==="split.restore"?state.status!=="void":state.status!=="active"))throw Error("Split correction unavailable: linked or inactive bill");
 return validateV3SplitChange({ownerId:snapshot.ownerId,operationId,kind,splitId,expectedVersion:state.version,replacementId:replacement?.payload.splitId??null,replacementOperationId:replacement?.operationId??null,replacement:replacement?.payload??null},snapshot.ownerId);
}
export async function submitV3SplitChangeTest(client,{target,ownerId,command}){
 const p=validateV3SplitChange(command,ownerId);
 async function verify(){if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Split corrections TEST only");const {data,error}=await client.auth.getUser();if(error)throw error;if(data?.user?.id!==ownerId)throw Error("Split correction owner mismatch");}
 await verify();const {data,error}=await client.rpc("finance_v3_change_split",{p_payload:p});if(error)throw error;const receipt=verifyV3SplitChangeReceipt(p,data,ownerId);await verify();return receipt;
}

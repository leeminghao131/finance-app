import {activeV3Splits} from "./financeV3SplitChange.js";
// Association changes are independent immutable metadata; the original split
// payload, fingerprint, payment and debt IDs never change.
import {v3Uuid} from "./financeV3Contacts.js";
import {verifyV3HistoricalSplitActivity} from "./financeV3Activity.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
const MAX=99999999999999;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const nullableId=v=>v===null?null:v3Uuid(v,"Activity ID");
const same=(a,b)=>JSON.stringify(a,Object.keys(a).sort())===JSON.stringify(b,Object.keys(b).sort());
export function validateV3SplitMove(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!exact(p,["ownerId","operationId","kind","splitId","expectedVersion","fromActivityId","activityId","activityVersion"])||p.ownerId!==ownerId||p.kind!=="split.relink"||!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<1||p.expectedVersion>=MAX)throw Error("Invalid split Activity move");
 v3Uuid(p.operationId,"operation ID");v3Uuid(p.splitId,"split ID");
 nullableId(p.fromActivityId);nullableId(p.activityId);
 if(p.fromActivityId===p.activityId|| (p.activityId===null?p.activityVersion!==null:!Number.isSafeInteger(p.activityVersion)||p.activityVersion<1))throw Error("Explicit changed Activity destination required");
 return structuredClone(p);
}
export function verifyV3SplitMoveReceipt(p,r,ownerId){
 const cmd=validateV3SplitMove(p,ownerId);
 if(r?.status!=="committed"||r.ownerId!==ownerId||r.operationId!==cmd.operationId||r.splitId!==cmd.splitId||r.version!==cmd.expectedVersion+1||!r.payload||!same(cmd,validateV3SplitMove(r.payload,ownerId))||!Number.isSafeInteger(r.debtSequence)||r.debtSequence<0)throw Error("Unverified split Activity move receipt");
 return {status:"committed",ownerId,operationId:cmd.operationId,splitId:cmd.splitId,version:r.version,debtSequence:r.debtSequence,payload:cmd};
}
export function decodeV3SplitMove(row,ownerId){
 if(row?.user_id!==ownerId||row.id!==row.payload?.operationId||row.split_id!==row.payload?.splitId||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved split Activity move");
 return verifyV3SplitMoveReceipt(row.payload,{status:"committed",ownerId,operationId:row.id,splitId:row.split_id,version:Number(row.version),debtSequence:Number(row.debt_sequence),payload:row.payload},ownerId);
}
// All debt keys belonging to the parent, including refund and FX corrections.
export function v3SplitDebtOrigins(splitId,{refunds=[],fxConfirmations=[]}){
 return new Set(["split:"+splitId,...refunds.filter(r=>r.payload.splitId===splitId).map(r=>"refund:"+r.refundId),...fxConfirmations.filter(r=>r.payload.splitId===splitId).map(r=>"fx-confirmation:"+r.confirmationId)]);
}
function touches(e,keys){return e.allocations.some(a=>keys.has(a.debtKey.split(":").slice(0,2).join(":")));}
export function projectV3SplitMoves(moves,{ownerId,splits,activities,debtEvents=[],refunds=[],fxConfirmations=[]}){
 if(!Array.isArray(moves))throw Error("Complete split Activity history required");
 const states=new Map(splits.map(s=>[s.id,{activityId:verifyV3HistoricalSplitActivity(s.payload,{ownerId,activities}),version:1}]));
 const ids=new Set(),bySplit=new Map(),activityMap=new Map(activities.map(a=>[a.id,a])),lastSequence=debtEvents.reduce((n,e)=>Math.max(n,e.sequence),0);
 for(const row of moves){const r=verifyV3SplitMoveReceipt(row.payload,row,ownerId);if(ids.has(r.operationId)||!states.has(r.splitId))throw Error("Invalid split move history");ids.add(r.operationId);const list=bySplit.get(r.splitId)??[];list.push(r);bySplit.set(r.splitId,list);}
 for(const [splitId,rows] of bySplit){
  let state=states.get(splitId),last=0;const origins=v3SplitDebtOrigins(splitId,{refunds,fxConfirmations});
  for(const r of rows.sort((a,b)=>a.version-b.version)){
   const p=r.payload,a=activityMap.get(p.activityId);
   if(p.expectedVersion!==state.version||p.fromActivityId!==state.activityId||p.activityId!==null&&(!a||a.userId!==ownerId||a.version<p.activityVersion)||r.debtSequence<last||r.debtSequence>lastSequence||debtEvents.some(e=>e.sequence<=r.debtSequence&&touches(e,origins)))throw Error("Split Activity history conflicts with settled debt or versions");
   state={activityId:p.activityId,version:r.version};last=r.debtSequence;
  }
  states.set(splitId,state);
 }
 return states;
}
export function canV3MoveSplit(snapshot,splitId){
 const keys=v3SplitDebtOrigins(splitId,snapshot);
 return !snapshot.debtEvents.some(e=>touches(e,keys));
}
export function buildV3SplitMove({snapshot,operationId,splitId,activityId}){
 if(snapshot?.splitMoveAuthority!==1)throw Error("Complete split Activity move authority required");
 if(!activeV3Splits(snapshot).some(s=>s.id===splitId)||!canV3MoveSplit(snapshot,splitId))throw Error("Split with settlement history cannot yet be moved");
 const states=projectV3SplitMoves(snapshot.splitMoves,{...snapshot,activities:snapshot.legacy.activities});
 const state=states.get(splitId),a=snapshot.legacy.activities.find(a=>a.id===activityId);
 if(!state||activityId!==null&&!a)throw Error("Unknown split or Activity");
 return validateV3SplitMove({ownerId:snapshot.ownerId,operationId,kind:"split.relink",splitId,expectedVersion:state.version,fromActivityId:state.activityId,activityId,activityVersion:a?.version??null},snapshot.ownerId);
}
export async function submitV3SplitMoveTest(client,{target,ownerId,command}){
 const p=validateV3SplitMove(command,ownerId);
 async function verify(){if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Split Activity move is TEST only");const {data,error}=await client.auth.getUser();if(error)throw error;if(data?.user?.id!==ownerId)throw Error("Split move owner not authenticated");}
 await verify();const {data,error}=await client.rpc("finance_v3_relink_split",{p_payload:p});if(error)throw error;const receipt=verifyV3SplitMoveReceipt(p,data,ownerId);await verify();return receipt;
}

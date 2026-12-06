// Internal TEST workspace orchestration. Every monetary command must be
// encrypted and CAS-persisted before its RPC is dispatched. No legacy writers.
import {createV3OfflineJournal,enqueueV3OfflineOperation,reconcileV3OfflineSnapshot,inspectV3OfflineQueue,retryV3FailedOperation,abandonV3RejectedOperation} from "./financeV3OfflineJournal.js";
import {createV3IndexedDBVaultStore,createV3OfflineVault,verifyV3OfflineOwnerTest} from "./financeV3OfflineVault.js";
import {syncV3OfflineStepTest} from "./financeV3OfflineSync.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {projectV3Splits,summarizeV3Projection} from "./financeV3LedgerProjection.js";
import {replayV3DebtEvents,projectV3DebtNotifications} from "./financeV3DebtProjection.js";
import {projectV3DebtStates} from "./financeV3DebtState.js";
import {localDateMY} from "./financeCalendar.js";
import {canStageIndependentV3Creates,isV3IndependentCreate} from "./financeV3PendingCreates.js";
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
// Decrypt only within a live, owner-bound local lease. Derived fields are
// rebuilt from the same confirmed financial authorities, never cached guesses.
export function hydrateV3WorkspaceSnapshot(s){
 if(s?.authoritySchema!==1)throw Error("Complete encrypted atomic snapshot required");
 const {ownerId,asOfDate}=s,projection=projectV3Splits(s.splits,{ownerId,asOfDate,activities:s.legacy.activities,refunds:s.refunds??[],fxConfirmations:s.fxConfirmations??[],splitMoves:s.splitMoves??[],debtEvents:s.debtEvents,splitChanges:s.splitChanges??[],debtStates:s.debtStates??[],receipts:s.receipts??[]});
 const rawDebt=replayV3DebtEvents(projection.obligations,s.debtEvents,{ownerId,asOfDate});
 const states=s.notificationAuthority===1?projectV3DebtStates(rawDebt.obligations,s.debtStates,ownerId):null;
 const debt=states?{...rawDebt,obligations:states.obligations}:rawDebt;
 return {...structuredClone(s),projection,splitSummary:summarizeV3Projection(projection),debt,notifications:projectV3DebtNotifications(debt.obligations,{ownerId,asOfDate,readRevisions:states?.readRevisions??{}})};
}
export function createV3Workspace({client,target,ownerId,store,cryptoProvider,ownerIsCurrent,now=Date.now}){
 if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL||typeof ownerIsCurrent!=="function")throw Error("Internal TEST workspace required");
 const ensure=()=>{if(closed||!ownerIsCurrent())throw Error("Workspace locked or owner changed");};
 const verify=async id=>{ensure();const confirmed=await verifyV3OfflineOwnerTest(client,{target,ownerId:id});ensure();return confirmed;};
 const vault=createV3OfflineVault({store,cryptoProvider,verifyOnlineOwner:verify,now});
 let session=null,busy=false,closed=false;
 const open=()=>{ensure();if(closed||!session)throw Error("Unlock the encrypted TEST workspace first");};
 async function serial(fn){
  ensure();if(closed||busy)throw Error("Workspace is locked or busy");
  busy=true;try{return await fn();}finally{busy=false;if(closed){if(session){session.lock();session=null;}await store.close?.();}}
 }
 async function reconcile(snapshot){
  open();
  const state=await session.read();
  const next=reconcileV3OfflineSnapshot(state.journal,snapshot,{syncedAt:now()});
  ensure();
  return session.save(next,state.revision);
 }
 async function unlock({passphrase,snapshot}){
  return serial(async()=>{
   if(session)throw Error("Workspace is already unlocked");
   if(snapshot?.ownerId!==ownerId||snapshot.authoritySchema!==1)throw Error("Verified atomic snapshot required");
   const existing=await store.read(ownerId);ensure();
   session=existing?await vault.unlockOnline({ownerId,passphrase}):await vault.initialize({ownerId,passphrase,journal:createV3OfflineJournal({ownerId,confirmedSnapshot:snapshot})});
   try{ensure();const saved=await reconcile(snapshot);return inspectV3OfflineQueue(saved.journal);}
   catch(e){session.lock();session=null;throw e;}
  });
 }
 async function unlockOffline({passphrase}){
  return serial(async()=>{
   if(session)throw Error("Workspace is already unlocked");
   session=await vault.unlock({ownerId,passphrase});
   try{ensure();const state=await session.read();ensure();return {snapshot:hydrateV3WorkspaceSnapshot(state.journal.confirmedSnapshot),queue:inspectV3OfflineQueue(state.journal),expiresAt:state.expiresAt};}
   catch(e){session.lock();session=null;throw e;}
  });
 }
 async function readConfirmed(){open();const state=await session.read();ensure();return {snapshot:hydrateV3WorkspaceSnapshot(state.journal.confirmedSnapshot),queue:inspectV3OfflineQueue(state.journal),expiresAt:state.expiresAt};}
 async function inspect(){open();return inspectV3OfflineQueue((await session.read()).journal);}
 async function update(snapshot){return serial(async()=>inspectV3OfflineQueue((await reconcile(snapshot)).journal));}
 // The caller uses the exact preview command. A different operation is blocked
 // while anything is unresolved, including a verified ACK not yet in snapshot.
 async function queueOperation(state,{kind,id,intent},offline=false){
   const prior=state.journal.operations.find(o=>o.id===id);
   if(prior){
    if(prior.kind!==kind||canonical(prior.intent)!==canonical(intent)||prior.status==="abandoned")throw Error("Frozen operation cannot be changed or replayed after abandonment");
    return inspectV3OfflineQueue(state.journal);
   }
   if((kind==="fx.confirm"||kind.startsWith("wallet."))&&intent.date>localDateMY(new Date(now())))throw Error("Future FX or foreign cash operation date");
   const queue=inspectV3OfflineQueue(state.journal);
   if(queue.hasUnconfirmed&&!(offline&&isV3IndependentCreate(kind)&&canStageIndependentV3Creates(queue)))throw Error("Resolve the existing pending operation before starting another");
   const next=await enqueueV3OfflineOperation(state.journal,{kind,id,intent,cryptoProvider});ensure();
   const saved=await session.save(next,state.revision);return inspectV3OfflineQueue(saved.journal);
 }
 async function enqueue({kind,id,intent,snapshot}){
  return serial(async()=>{open();const state=await reconcile(snapshot);return queueOperation(state,{kind,id,intent});});
 }
 // Offline enqueue never renews the online lease or marks the snapshot synced.
 // The exact command is persisted only in the owner-bound encrypted vault.
 async function enqueueOffline({kind,id,intent}){
  return serial(async()=>{open();const state=await session.read();return queueOperation(state,{kind,id,intent},true);});
 }
 async function sync(){return serial(async()=>{open();const queue=inspectV3OfflineQueue((await session.read()).journal);if(queue.failedCount||queue.conflictCount)throw Error("Resolve the rejected operation before continuing synchronization");await verify(ownerId);return syncV3OfflineStepTest({client,target,ownerId,session,cryptoProvider,now});});}
 async function retryFailed(id){return serial(async()=>{open();const state=await session.read();const next=retryV3FailedOperation(state.journal,id);ensure();const saved=await session.save(next,state.revision);return inspectV3OfflineQueue(saved.journal);});}
 async function keepCloud(id,snapshot,confirmed){
  return serial(async()=>{
   open();await verify(ownerId);const state=await session.read();
   const next=abandonV3RejectedOperation(state.journal,{id,verifiedSnapshot:snapshot,verifiedAt:now(),confirmKeepCloud:confirmed});
   ensure();const saved=await session.save(next,state.revision);
   return inspectV3OfflineQueue(saved.journal);
  });
 }
 function lock(){closed=true;if(!busy){if(session){session.lock();session=null;}void store.close?.();}}
 return {unlock,unlockOffline,readConfirmed,inspect,update,enqueue,enqueueOffline,sync,retryFailed,keepCloud,lock};
}
export function createBrowserV3Workspace(options){
 return createV3Workspace({...options,store:createV3IndexedDBVaultStore(globalThis.indexedDB),cryptoProvider:globalThis.crypto});
}

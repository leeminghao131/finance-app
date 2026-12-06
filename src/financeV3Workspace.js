// Internal TEST workspace orchestration. Every monetary command must be
// encrypted and CAS-persisted before its RPC is dispatched. No legacy writers.
import {createV3OfflineJournal,enqueueV3OfflineOperation,reconcileV3OfflineSnapshot,inspectV3OfflineQueue,retryV3FailedOperation,abandonV3RejectedOperation} from "./financeV3OfflineJournal.js";
import {createV3IndexedDBVaultStore,createV3OfflineVault,verifyV3OfflineOwnerTest} from "./financeV3OfflineVault.js";
import {syncV3OfflineStepTest} from "./financeV3OfflineSync.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
export function createV3Workspace({client,target,ownerId,store,cryptoProvider,ownerIsCurrent,now=Date.now}){
 if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL||typeof ownerIsCurrent!=="function")throw Error("Internal TEST workspace required");
 const ensure=()=>{if(closed||!ownerIsCurrent())throw Error("Workspace locked or owner changed");};
 const verify=async id=>{ensure();const confirmed=await verifyV3OfflineOwnerTest(client,{target,ownerId:id});ensure();return confirmed;};
 const vault=createV3OfflineVault({store,cryptoProvider,verifyOnlineOwner:verify,now});
 let session=null,busy=false,closed=false;
 const open=()=>{ensure();if(closed||!session)throw Error("Unlock the encrypted TEST workspace first");};
 async function serial(fn){
  ensure();if(closed||busy)throw Error("Workspace is locked or busy");
  busy=true;try{return await fn();}finally{busy=false;if(closed&&session){session.lock();session=null;}}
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
 async function inspect(){open();return inspectV3OfflineQueue((await session.read()).journal);}
 async function update(snapshot){return serial(async()=>inspectV3OfflineQueue((await reconcile(snapshot)).journal));}
 // The caller uses the exact preview command. A different operation is blocked
 // while anything is unresolved, including a verified ACK not yet in snapshot.
 async function enqueue({kind,id,intent,snapshot}){
  return serial(async()=>{
   open();const state=await reconcile(snapshot);
   const prior=state.journal.operations.find(o=>o.id===id);
   if(prior){
    if(prior.kind!==kind||canonical(prior.intent)!==canonical(intent))throw Error("Frozen operation cannot be changed");
    return inspectV3OfflineQueue(state.journal);
   }
   if(inspectV3OfflineQueue(state.journal).hasUnconfirmed)throw Error("Resolve the existing pending operation before starting another");
   const next=await enqueueV3OfflineOperation(state.journal,{kind,id,intent,cryptoProvider});ensure();
   const saved=await session.save(next,state.revision);return inspectV3OfflineQueue(saved.journal);
  });
 }
 async function sync(){return serial(async()=>{open();await verify(ownerId);return syncV3OfflineStepTest({client,target,ownerId,session,cryptoProvider,now});});}
 async function retryFailed(id){return serial(async()=>{open();const state=await session.read();const next=retryV3FailedOperation(state.journal,id);ensure();const saved=await session.save(next,state.revision);return inspectV3OfflineQueue(saved.journal);});}
 async function keepCloud(id,snapshot,confirmed){
  return serial(async()=>{
   open();await verify(ownerId);const state=await session.read();
   const next=abandonV3RejectedOperation(state.journal,{id,verifiedSnapshot:snapshot,verifiedAt:now(),confirmKeepCloud:confirmed});
   ensure();const saved=await session.save(next,state.revision);
   return inspectV3OfflineQueue(saved.journal);
  });
 }
 function lock(){closed=true;if(!busy&&session){session.lock();session=null;}}
 return {unlock,inspect,update,enqueue,sync,retryFailed,keepCloud,lock};
}
export function createBrowserV3Workspace(options){
 return createV3Workspace({...options,store:createV3IndexedDBVaultStore(globalThis.indexedDB),cryptoProvider:globalThis.crypto});
}

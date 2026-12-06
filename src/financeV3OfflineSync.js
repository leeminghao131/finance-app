// TEST-only online bridge for the encrypted offline queue. One step per call.
// No automatic browser background process, no legacy writer interception.
// Save claim BEFORE sending; lost acknowledgements retry identical intent.
import {localDateMY} from "./financeCalendar.js";
import {verifyV3OfflineOwnerTest} from "./financeV3OfflineVault.js";
import {submitV3FrozenSplitCommandTest} from "./financeV3SplitService.js";
import {submitV3FrozenDebtEventTest} from "./financeV3DebtService.js";
import {submitV3ActivityOperationTest} from "./financeV3ActivityService.js";
import {submitV3DebtStateTest} from "./financeV3DebtState.js";
import {V3_SETTINGS_KINDS,submitV3SettingsOperationTest} from "./financeV3SettingsService.js";
import {V3_LEGACY_KINDS,submitV3LegacyOperationTest} from "./financeV3LegacyService.js";
import {submitV3RefundTest} from "./financeV3Refund.js";
import {submitV3FxConfirmationTest} from "./financeV3FxConfirmation.js";
import {submitV3WalletTest} from "./financeV3Wallet.js";
import {submitV3SplitChangeTest} from "./financeV3SplitChange.js";
import {submitV3SplitMoveTest} from "./financeV3SplitMove.js";
import {fetchV3UnifiedSnapshotTest} from "./financeV3UnifiedSnapshot.js";
import {claimV3OfflineOperation,recoverV3ExpiredLeases,confirmV3OfflineOperation,failV3OfflineOperation,reconcileV3OfflineSnapshot,inspectV3OfflineQueue} from "./financeV3OfflineJournal.js";
function owned(state,ownerId){
 if(state?.journal?.ownerId!==ownerId||!Number.isSafeInteger(state.revision))throw Error("Offline vault owner mismatch");
 return state;
}
function failure(error){
 const code=error?.code;
 if(code==="40001"||code==="23505")return {status:"conflict",reason:"conflict"};
 if(typeof code==="string"&&/^(22|23|42|P0)/.test(code))return {status:"failed",reason:"server-rejected"};
 // Network, authentication after dispatch, malformed response, and unknown
 // outcome must never mean "not committed". Retry exact operation after ACK loss.
 return {status:"pending",reason:/receipt|fingerprint|not authenticated/i.test(String(error?.message??""))?"receipt-unverified":"transport"};
}
export async function syncV3OfflineStepTest({client,target,ownerId,session,cryptoProvider,now=Date.now}){
 await verifyV3OfflineOwnerTest(client,{target,ownerId});
 let state=owned(await session.read(),ownerId);
 const at=now();
 const recovered=recoverV3ExpiredLeases(state.journal,at);
 if(state.journal.operations.some(o=>o.status==="syncing"&&o.leaseExpiresAt<=at)){
  state=owned(await session.save(recovered,state.revision),ownerId);
 }
 if(!cryptoProvider?.randomUUID)throw Error("Secure sync lease ID unavailable");
 const leaseId=cryptoProvider.randomUUID();
 const {journal,operation}=claimV3OfflineOperation(state.journal,{leaseId,now:at});
 if(!operation)return {status:"idle",queue:inspectV3OfflineQueue(state.journal)};
 // Cross-tab CAS is mandatory. Never issue RPC if local claim was not committed.
 await session.save(journal,state.revision);
 let receipt;
 try{
  if(operation.kind==="split.create"){
   const verified=await submitV3FrozenSplitCommandTest(client,{target,ownerId,command:{operationId:operation.id,payload:operation.intent},expectedFingerprint:operation.fingerprint,cryptoProvider});
   // The transport has already verified these fields against the actual server
   // committed receipt; preserve the normalized receipt with its owner and kind.
   receipt={...verified,ownerId,kind:"split.create",status:"committed"};
  }else if(operation.kind==="debt.append"){
   receipt=await submitV3FrozenDebtEventTest(client,{target,ownerId,event:operation.intent});
  }else if(operation.kind.startsWith("activity.")){
   receipt=await submitV3ActivityOperationTest(client,{target,ownerId,command:operation.intent,contacts:state.journal.confirmedSnapshot.contacts});
  }else if(operation.kind.startsWith("wallet.")){
   receipt=await submitV3WalletTest(client,{target,ownerId,command:operation.intent});
  }else if(["split.void","split.restore","split.replace"].includes(operation.kind)){
   receipt=await submitV3SplitChangeTest(client,{target,ownerId,command:operation.intent});
  }else if(operation.kind==="split.relink"){
   receipt=await submitV3SplitMoveTest(client,{target,ownerId,command:operation.intent});
  }else if(operation.kind==="fx.confirm"){
   receipt=await submitV3FxConfirmationTest(client,{target,ownerId,command:operation.intent,snapshot:state.journal.confirmedSnapshot});
  }else if(operation.kind==="refund.create"){
   receipt=await submitV3RefundTest(client,{target,ownerId,command:operation.intent});
  }else if(V3_LEGACY_KINDS.includes(operation.kind)){
   receipt=await submitV3LegacyOperationTest(client,{target,ownerId,command:operation.intent});
  }else if(V3_SETTINGS_KINDS.includes(operation.kind)){
   receipt=await submitV3SettingsOperationTest(client,{target,ownerId,command:operation.intent});
  }else if(operation.kind==="debt.state"){
   receipt=await submitV3DebtStateTest(client,{target,ownerId,command:operation.intent});
  }else throw Error("Unsupported queued RPC");
 }catch(error){
  const disposition=failure(error);
  const latest=owned(await session.read(),ownerId);
  const next=failV3OfflineOperation(latest.journal,{id:operation.id,leaseId,...disposition});
  const saved=owned(await session.save(next,latest.revision),ownerId);
  return {status:disposition.status,reason:disposition.reason,operationId:operation.id,queue:inspectV3OfflineQueue(saved.journal)};
 }
 // ACK is verified, but is not durable until the receipt CAS succeeds. If
 // saving fails, leave the leased exact command for safe replay after expiry.
 const latest=owned(await session.read(),ownerId);
 const next=await confirmV3OfflineOperation(latest.journal,{id:operation.id,leaseId,receipt,cryptoProvider});
 const saved=owned(await session.save(next,latest.revision),ownerId);
 return {status:"synced",operationId:operation.id,queue:inspectV3OfflineQueue(saved.journal)};
}
export async function refreshV3OfflineSnapshotTest({client,target,ownerId,session,cryptoProvider,onProgress}){
 await verifyV3OfflineOwnerTest(client,{target,ownerId});
 const state=owned(await session.read(),ownerId);
 const snapshot=await fetchV3UnifiedSnapshotTest(client,{target,ownerId,asOfDate:localDateMY(),onProgress,cryptoProvider});
 // Refuse a stale snapshot if any other tab changed the vault during the network read.
 const next=reconcileV3OfflineSnapshot(state.journal,snapshot,{syncedAt:Date.now()});
 const saved=owned(await session.save(next,state.revision),ownerId);
 return {revision:saved.revision,queue:inspectV3OfflineQueue(saved.journal)};
}

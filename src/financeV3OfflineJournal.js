// V3 TEST offline queue foundation; only the two implemented V3 RPCs.
// The immutable intent and confirmed snapshot belong in ONE encrypted CAS record.
// Legacy writers, optimistic financial projection, and browser lifecycle integration
// are separate gates; this module never invokes a server or writes localStorage.
import {v3Uuid,validateV3Contacts} from "./financeV3Contacts.js";
import {verifyV3ActivityReceipt,validateV3ActivityOperation} from "./financeV3ActivityService.js";
import {projectV3DebtStates,validateV3DebtStateCommand,verifyV3DebtStateReceipt} from "./financeV3DebtState.js";
import {validateV3Receipts} from "./financeV3Receipts.js";
import {V3_SETTINGS_KINDS,validateV3SettingsOperation,verifyV3SettingsReceipt,verifyV3SettingsHistory} from "./financeV3SettingsService.js";
import {V3_LEGACY_KINDS,validateV3LegacyOperation,verifyV3LegacyReceipt,verifyV3LegacyHistory} from "./financeV3LegacyService.js";
import {validateV3RefundCommand,verifyV3RefundReceipt,verifyV3RefundHistory} from "./financeV3Refund.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {projectV3Splits} from "./financeV3LedgerProjection.js";
import {replayV3DebtEvents} from "./financeV3DebtProjection.js";
import {validateV3DebtEventEnvelope} from "./financeV3DebtService.js";
import {fingerprintV3Command,verifyV3CreateReceipt} from "./financeV3SplitCommand.js";
import {verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {validateV3SplitChange,verifyV3SplitChangeReceipt} from "./financeV3SplitChange.js";
import {validateV3SplitMove,verifyV3SplitMoveReceipt} from "./financeV3SplitMove.js";
import {validateV3FxConfirmation,verifyV3FxConfirmationReceipt,verifyV3FxConfirmationHistory,computeV3FxConfirmation,v3FxIntentContext} from "./financeV3FxConfirmation.js";
import {validateV3WalletCommand,verifyV3WalletReceipt,projectV3Wallet,reconcileV3WalletSplitFunding} from "./financeV3Wallet.js";
const STATES=["draft","pending","syncing","synced","failed","conflict","abandoned"];
const MAX_OPS=10000;
const ERRORS=["transport","conflict","server-rejected","receipt-unverified","lease-expired"];
function canonical(v){
 if(v===null||typeof v==="boolean"||typeof v==="string"||typeof v==="number"&&Number.isFinite(v))return JSON.stringify(v);
 if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
 if(v&&Object.getPrototypeOf(v)===Object.prototype)return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
 throw Error("Unsupported offline data");
}
const same=(a,b)=>canonical(a)===canonical(b);
function verifySnapshot(s,ownerId){
 if(!s||s.ownerId!==ownerId||!s.legacy||!Array.isArray(s.splits)||!Array.isArray(s.debtEvents))throw Error("Complete confirmed owner snapshot required");
 requireCalendarDate(s.asOfDate);
 for(const k of ["records","deletedRecords","transfers","deletedTransfers","activities","activityLinks","claims","repayments","monthRows"])if(!Array.isArray(s.legacy[k]))throw Error("Incomplete confirmed legacy snapshot");
 if(!Object.hasOwn(s.legacy,"settingsRow"))throw Error("Incomplete confirmed settings snapshot");
 const projection=projectV3Splits(s.splits,{ownerId,asOfDate:s.asOfDate,activities:s.legacy.activities,refunds:s.refunds??[],fxConfirmations:s.fxConfirmations??[],splitMoves:s.splitMoves??[],debtEvents:s.debtEvents,splitChanges:s.splitChanges??[],debtStates:s.debtStates??[],receipts:s.receipts??[]});
 const debt=replayV3DebtEvents(projection.obligations,s.debtEvents,{ownerId,asOfDate:s.asOfDate});
 if(s.receiptAuthority===1)validateV3Receipts(s.receipts,{ownerId,records:s.legacy.records,deletedRecords:s.legacy.deletedRecords,splits:s.splits});
 else if(s.receiptAuthority!==undefined)throw Error("Unknown receipt authority");
 const ops=new Map();
 if(s.splitChangeAuthority===1){for(const r of s.splitChanges){const v=verifyV3SplitChangeReceipt(r.payload,r,ownerId);if(ops.has(v.operationId))throw Error("Duplicate split correction");ops.set(v.operationId,{kind:v.payload.kind,intent:v.payload,entityId:v.splitId,version:v.version});}}else if(s.splitChangeAuthority!==undefined||s.splitChanges?.length)throw Error("Unknown split correction authority");
 if(s.walletAuthority===1){for(const r of reconcileV3WalletSplitFunding(projectV3Wallet(s.walletEvents,{ownerId,asOfDate:s.asOfDate,activities:s.legacy.activities}),s.splits,s.refunds??[],s.debtEvents).events){if(ops.has(r.operationId))throw Error("Duplicate wallet operation");ops.set(r.operationId,{kind:r.payload.kind,intent:r.payload,entityId:r.payload.currency,computed:r.computed});}}
 else if(s.walletAuthority!==undefined||s.walletEvents?.length||s.splits.some(r=>r.payload?.walletFunding))throw Error("Unknown wallet authority");
 if(s.splitMoveAuthority===1){for(const r of s.splitMoves){const v=verifyV3SplitMoveReceipt(r.payload,r,ownerId);if(ops.has(v.operationId))throw Error("Duplicate split move operation");ops.set(v.operationId,{kind:"split.relink",intent:v.payload,entityId:v.splitId,version:v.version,debtSequence:v.debtSequence});}}
 else if(s.splitMoveAuthority!==undefined||s.splitMoves?.length)throw Error("Unknown split move authority");
 if(s.refundAuthority===1){for(const r of verifyV3RefundHistory(s.refunds,{ownerId,asOfDate:s.asOfDate,splits:s.splits,fxConfirmations:s.fxConfirmations??[]})){if(ops.has(r.operationId))throw Error("Duplicate refund operation");ops.set(r.operationId,{kind:"refund.create",intent:r.payload,entityId:r.refundId});}}
 else if(s.refundAuthority!==undefined||s.refunds?.length)throw Error("Unknown refund authority");
 if(s.fxConfirmationAuthority===1){for(const r of verifyV3FxConfirmationHistory(s.fxConfirmations,{ownerId,asOfDate:s.asOfDate,splits:s.splits})){if(ops.has(r.operationId))throw Error("Duplicate FX confirmation operation");ops.set(r.operationId,{kind:"fx.confirm",intent:r.payload,entityId:r.confirmationId});}}
 else if(s.fxConfirmationAuthority!==undefined||s.fxConfirmations?.length)throw Error("Unknown FX confirmation authority");
 if(s.legacyOperationAuthority===1){
  for(const r of verifyV3LegacyHistory(s.legacyOperations,{ownerId,legacy:s.legacy})){
   if(ops.has(r.operationId))throw Error("Duplicate original transaction operation");
   ops.set(r.operationId,{kind:r.payload.kind,intent:r.payload,entityId:r.result.after.entityId});
  }
 }else if(s.legacyOperationAuthority!==undefined)throw Error("Unknown original operation schema");
 if(s.settingsAuthority===1){
  for(const r of verifyV3SettingsHistory(s.settingsOperations,{ownerId,legacy:s.legacy})){
   if(ops.has(r.operationId))throw Error("Duplicate settings operation");
   ops.set(r.operationId,{kind:r.payload.kind,intent:r.payload,entityId:r.payload.month??"settings"});
  }
 }else if(s.settingsAuthority!==undefined)throw Error("Unknown settings operation schema");
 if(s.notificationAuthority===1){
  projectV3DebtStates(debt.obligations,s.debtStates,ownerId);
  for(const r of s.debtStates){if(ops.has(r.operationId))throw Error("Duplicate notification operation");ops.set(r.operationId,{kind:"debt.state",intent:r.payload,entityId:r.debtKey});}
 }else if(s.notificationAuthority!==undefined)throw Error("Unknown debt state schema");
 if(s.authoritySchema===1){
  const contacts=validateV3Contacts(s.contacts,ownerId);
  if(!Array.isArray(s.activityOperations))throw Error("Complete Activity operation history required");
  for(const op of s.activityOperations){
   const receipt=verifyV3ActivityReceipt(op.payload,op,{ownerId,contacts});
   const a=s.legacy.activities.find(x=>x.id===receipt.activityId&&x.userId===ownerId);
   if(!a||a.version<Number(receipt.result.version)||ops.has(receipt.operationId))throw Error("Invalid Activity operation history");
   ops.set(receipt.operationId,{kind:receipt.payload.kind,intent:receipt.payload,entityId:receipt.activityId});
  }
  const contactIds=new Set(contacts.map(c=>c.id));
  for(const row of s.splits)if(row.payload.participantIds.some(id=>id!=="self"&&!contactIds.has(id)))throw Error("Split participant missing from owner contacts");
 }else if(s.authoritySchema!==undefined)throw Error("Unknown offline snapshot authority schema");
 for(const row of s.splits){
  if(row.ownerId!==ownerId||row.sourceType!=="split"||row.payload?.ownerId!==ownerId||row.payload?.splitId!==row.id)throw Error("Invalid confirmed split owner");
  const id=v3Uuid(row.operationId,"split operation ID");
  if(ops.has(id))throw Error("Duplicate confirmed operation");
  ops.set(id,{kind:"split.create",intent:row.payload,entityId:row.id});
 }
 for(const row of s.debtEvents){
  const e=validateV3DebtEventEnvelope(row,ownerId),id=e.operationId;
  if(ops.has(id))throw Error("Duplicate confirmed operation");
  ops.set(id,{kind:"debt.append",intent:e,entityId:e.id});
 }
 return ops;
}
function validateOperation(op,ownerId){
 if(!op||op.ownerId!==ownerId||!STATES.includes(op.status)||!Number.isSafeInteger(op.attempts)||op.attempts<0||!Array.isArray(op.dependencies))throw Error("Invalid offline operation");
 v3Uuid(op.id,"operation ID");
 if(new Set(op.dependencies).size!==op.dependencies.length||op.dependencies.includes(op.id))throw Error("Invalid operation dependencies");
 for(const d of op.dependencies)v3Uuid(d,"dependency ID");
 if(op.kind==="split.create"){
  const p=op.intent;
  if(p?.ownerId!==ownerId||p.kind!=="split.create"||p.currency!=="MYR"||p.expectedVersion!==0||p.schemaVersion!==1||!/^[0-9a-f]{64}$/.test(op.fingerprint??""))throw Error("Invalid frozen split intent");
  verifyV3FxSplitPayload(p);
  v3Uuid(p.splitId,"split ID");
 }else if(op.kind==="debt.append"){
  if(validateV3DebtEventEnvelope(op.intent,ownerId).operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen debt intent");
 }else if(["activity.plan","activity.transition","activity.edit"].includes(op.kind)){
  const p=validateV3ActivityOperation(op.intent,ownerId);
  if(p.kind!==op.kind||p.operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen Activity intent");
 }else if(op.kind.startsWith("wallet.")){
  const p=validateV3WalletCommand(op.intent,ownerId);if(p.kind!==op.kind||p.operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen wallet intent");
 }else if(["split.void","split.restore","split.replace"].includes(op.kind)){
  if(validateV3SplitChange(op.intent,ownerId).operationId!==op.id||op.kind!==op.intent.kind||op.fingerprint!==null)throw Error("Invalid frozen split correction");
 }else if(op.kind==="split.relink"){
  if(validateV3SplitMove(op.intent,ownerId).operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen split move intent");
 }else if(op.kind==="fx.confirm"){
  if(validateV3FxConfirmation(op.intent,ownerId).operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen FX confirmation intent");
 }else if(op.kind==="refund.create"){
  if(validateV3RefundCommand(op.intent,ownerId).operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen refund intent");
 }else if(V3_LEGACY_KINDS.includes(op.kind)){
  const p=validateV3LegacyOperation(op.intent,ownerId);
  if(p.kind!==op.kind||p.operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen original transaction intent");
 }else if(V3_SETTINGS_KINDS.includes(op.kind)){
  const p=validateV3SettingsOperation(op.intent,ownerId);
  if(p.kind!==op.kind||p.operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen settings intent");
 }else if(op.kind==="debt.state"){
  if(validateV3DebtStateCommand(op.intent,ownerId).operationId!==op.id||op.fingerprint!==null)throw Error("Invalid frozen reminder intent");
 }else throw Error("Offline operation kind not implemented");
 if(op.lastError!==null&&!ERRORS.includes(op.lastError))throw Error("Invalid offline failure reason");
 if(op.status==="abandoned"){
  if(!op.resolution||op.resolution.choice!=="keep-cloud"||!["failed","conflict"].includes(op.resolution.previousStatus)||!Number.isSafeInteger(op.resolution.verifiedAt)||op.resolution.verifiedAt<=0||op.lastError===null)throw Error("Invalid explicit conflict resolution");
 }else if(op.resolution!==undefined)throw Error("Unexpected offline conflict resolution");
 if(op.status==="syncing"){v3Uuid(op.leaseId,"sync lease ID");if(!Number.isSafeInteger(op.leaseExpiresAt)||op.leaseExpiresAt<=0)throw Error("Invalid sync lease");}
 else if(op.leaseId!==null||op.leaseExpiresAt!==null)throw Error("Unexpected sync lease");
 if(op.status==="synced"){
  if(!op.receipt||op.receipt.operationId!==op.id||op.receipt.ownerId!==ownerId||op.receipt.status!=="committed")throw Error("Missing committed receipt");
  if(op.kind==="split.create"&&(op.receipt.splitId!==op.intent.splitId||op.receipt.fingerprint!==op.fingerprint||op.receipt.version!==1))throw Error("Unverified stored split receipt");
  if(op.kind==="debt.append"&&(op.receipt.id!==op.intent.id||op.receipt.sequence!==op.intent.sequence||!same(op.receipt.payload,op.intent)))throw Error("Unverified stored debt receipt");
  if(["activity.plan","activity.transition","activity.edit"].includes(op.kind)&&(op.receipt.activityId!==op.intent.activityId||Number(op.receipt.result?.version)!==op.intent.expectedVersion+1||!same(op.receipt.payload,op.intent)))throw Error("Unverified stored Activity receipt");
  if(op.kind.startsWith("wallet."))verifyV3WalletReceipt(op.intent,op.receipt,ownerId);
  if(["split.void","split.restore","split.replace"].includes(op.kind))verifyV3SplitChangeReceipt(op.intent,op.receipt,ownerId);
  if(op.kind==="split.relink")verifyV3SplitMoveReceipt(op.intent,op.receipt,ownerId);
  if(op.kind==="fx.confirm"&&(op.receipt.confirmationId!==op.intent.confirmationId||op.receipt.version!==1||!same(op.receipt.payload,op.intent)))throw Error("Unverified stored FX confirmation receipt");
  if(op.kind==="refund.create")verifyV3RefundReceipt(op.intent,op.receipt,ownerId);
  if(V3_LEGACY_KINDS.includes(op.kind))verifyV3LegacyReceipt(op.intent,op.receipt,ownerId);
  if(V3_SETTINGS_KINDS.includes(op.kind))verifyV3SettingsReceipt(op.intent,op.receipt,ownerId);
  if(op.kind==="debt.state")verifyV3DebtStateReceipt(op.intent,op.receipt,ownerId);
 }else if(op.receipt!==null)throw Error("Unexpected operation receipt");
 canonical(op.intent);return op;
}
export function validateV3OfflineJournal(journal,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(journal?.schema!==1||journal.ownerId!==ownerId||!Array.isArray(journal.operations)||journal.operations.length>MAX_OPS||(journal.lastSyncAt!==null&&(!Number.isSafeInteger(journal.lastSyncAt)||journal.lastSyncAt<=0)))throw Error("Invalid owner offline journal");
 const confirmed=verifySnapshot(journal.confirmedSnapshot,ownerId),seen=new Map(),entities=new Set();
 if(journal.operations.filter(o=>o.status==="syncing").length>1)throw Error("Multiple in-flight owner operations");
 for(const op of journal.operations){
  validateOperation(op,ownerId);
  const entity=op.kind==="split.create"?"split:"+op.intent.splitId:op.kind==="debt.append"?"debt:"+op.intent.id:op.kind.startsWith("activity.")?"activity:"+op.intent.activityId+":"+op.intent.expectedVersion:op.kind.startsWith("wallet.")?"wallet:"+op.intent.currency+":"+op.intent.expectedVersion:["split.void","split.restore","split.replace"].includes(op.kind)?"split-change:"+op.intent.splitId+":"+op.intent.expectedVersion:op.kind==="split.relink"?"split-move:"+op.intent.splitId+":"+op.intent.expectedVersion:op.kind==="fx.confirm"?"fx:"+op.intent.splitId+":"+op.intent.paymentId:op.kind==="refund.create"?"refund:"+op.intent.splitId+":"+op.intent.expectedVersion:V3_LEGACY_KINDS.includes(op.kind)?op.kind.split(".")[0]+":"+(op.intent.entityId??op.id)+":"+op.intent.expectedVersion:V3_SETTINGS_KINDS.includes(op.kind)?"settings:"+(op.intent.month??"global")+":"+op.intent.expectedVersion:"reminder:"+op.intent.debtKey+":"+op.intent.expectedVersion;
  if(seen.has(op.id)||(op.status!=="abandoned"&&entities.has(entity)))throw Error("Duplicate offline operation or entity");
  for(const id of op.dependencies)if(!seen.has(id)&&!confirmed.has(id))throw Error("Missing or forward dependency");
  if(op.kind.startsWith("wallet.")&&journal.confirmedSnapshot.walletAuthority!==1)throw Error("Missing confirmed wallet authority");
  if(["split.void","split.restore","split.replace"].includes(op.kind)&&journal.confirmedSnapshot.splitChangeAuthority!==1)throw Error("Missing split correction authority");
  if(op.kind==="split.relink"&&journal.confirmedSnapshot.splitMoveAuthority!==1)throw Error("Missing confirmed split move authority");
  if(op.kind==="fx.confirm"){const snapshot=journal.confirmedSnapshot;if(snapshot.fxConfirmationAuthority!==1)throw Error("Missing confirmed FX authority");const context=v3FxIntentContext(snapshot,op.intent);computeV3FxConfirmation(op.intent,context.splits.find(s=>s.id===op.intent.splitId),context.asOfDate);if(op.status==="synced")verifyV3FxConfirmationReceipt(op.intent,op.receipt,context);}
  if(op.status==="synced"&&op.kind.startsWith("activity."))verifyV3ActivityReceipt(op.intent,op.receipt,{ownerId,contacts:journal.confirmedSnapshot.contacts});
  const saved=confirmed.get(op.id);
  if(saved&&(saved.kind!==op.kind||!same(saved.intent,op.intent)))throw Error("Cloud operation differs from frozen intent");
  if(saved&&op.kind.startsWith("wallet.")&&op.status==="synced"&&!same(saved.computed,op.receipt.computed))throw Error("Cloud wallet receipt differs from acknowledgement");
  if(saved&&op.kind==="split.relink"&&op.status==="synced"&&(saved.version!==op.receipt.version||saved.debtSequence!==op.receipt.debtSequence))throw Error("Cloud split move receipt differs from frozen acknowledgement");
  if(saved&&op.status==="abandoned")throw Error("Previously abandoned operation appeared in cloud; verify before continuing");
  seen.set(op.id,op);if(op.status!=="abandoned")entities.add(entity);
 }
 canonical(journal);
 return journal;
}
function authorityOnly(s){return structuredClone({ownerId:s.ownerId,asOfDate:s.asOfDate,legacy:s.legacy,splits:s.splits,debtEvents:s.debtEvents,...(s.authoritySchema===1?{authoritySchema:1,contacts:s.contacts,activityOperations:s.activityOperations,...(s.notificationAuthority===1?{notificationAuthority:1,debtStates:s.debtStates}:{}),...(s.receiptAuthority===1?{receiptAuthority:1,receipts:s.receipts}:{}),...(s.settingsAuthority===1?{settingsAuthority:1,settingsOperations:s.settingsOperations}:{}),...(s.legacyOperationAuthority===1?{legacyOperationAuthority:1,legacyOperations:s.legacyOperations}:{}),...(s.refundAuthority===1?{refundAuthority:1,refunds:s.refunds}:{}),...(s.fxConfirmationAuthority===1?{fxConfirmationAuthority:1,fxConfirmations:s.fxConfirmations}:{}),...(s.splitChangeAuthority===1?{splitChangeAuthority:1,splitChanges:s.splitChanges}:{}),...(s.splitMoveAuthority===1?{splitMoveAuthority:1,splitMoves:s.splitMoves}:{}),...(s.walletAuthority===1?{walletAuthority:1,walletEvents:s.walletEvents}:{})}:{})});}
export function createV3OfflineJournal({ownerId,confirmedSnapshot}){
 return validateV3OfflineJournal({schema:1,ownerId,confirmedSnapshot:authorityOnly(confirmedSnapshot),operations:[],lastSyncAt:null},ownerId);
}
export async function enqueueV3OfflineOperation(journal,{kind,id,intent,dependencies=[],cryptoProvider}){
 const j=structuredClone(validateV3OfflineJournal(journal,journal.ownerId)),ownerId=j.ownerId;
 if(j.operations.length>=MAX_OPS)throw Error("Offline queue limit reached; synchronize first");
 v3Uuid(id,"operation ID");
 const frozen=structuredClone(intent);
 const fingerprint=kind==="split.create"?await fingerprintV3Command({payload:frozen},cryptoProvider):null;
 if(j.operations.some(o=>o.id===id)||verifySnapshot(j.confirmedSnapshot,ownerId).has(id))throw Error("Operation ID already used");
 j.operations.push({ownerId,id,kind,intent:frozen,fingerprint,dependencies:[...dependencies],status:"pending",attempts:0,leaseId:null,leaseExpiresAt:null,receipt:null,lastError:null});
 return validateV3OfflineJournal(j,ownerId);
}
// Claim the first dependency-ready pending operation. Persist the returned
// journal by atomic CAS BEFORE attempting its RPC; callers may never send a
// command if CAS failed. Lease protects a second tab; lost ACK repeats intent.
export function claimV3OfflineOperation(journal,{leaseId,now,leaseDurationMs=60000}){
 const j=structuredClone(validateV3OfflineJournal(journal,journal.ownerId));
 v3Uuid(leaseId,"lease ID");
 if(!Number.isSafeInteger(now)||now<=0||!Number.isSafeInteger(leaseDurationMs)||leaseDurationMs<1000||leaseDurationMs>300000||!Number.isSafeInteger(now+leaseDurationMs))throw Error("Invalid sync lease time");
 const confirmed=verifySnapshot(j.confirmedSnapshot,j.ownerId);
 const byId=new Map(j.operations.map(o=>[o.id,o]));
 // One in-flight command per owner, including in another tab after reload.
 if(j.operations.some(o=>o.status==="syncing"))return {journal:j,operation:null};
 const op=j.operations.find(o=>o.status==="pending"&&!confirmed.has(o.id)&&o.dependencies.every(id=>confirmed.has(id)||byId.get(id)?.status==="synced"));
 if(!op)return {journal:j,operation:null};
 op.status="syncing";op.lastError=null;op.attempts++;op.leaseId=leaseId;op.leaseExpiresAt=now+leaseDurationMs;
 return {journal:validateV3OfflineJournal(j,j.ownerId),operation:structuredClone(op)};
}
export function recoverV3ExpiredLeases(journal,now){
 const j=structuredClone(validateV3OfflineJournal(journal,journal.ownerId));
 if(!Number.isSafeInteger(now)||now<=0)throw Error("Invalid recovery time");
 for(const o of j.operations)if(o.status==="syncing"&&o.leaseExpiresAt<=now){o.status="pending";o.lastError="lease-expired";o.leaseId=null;o.leaseExpiresAt=null;}
 return validateV3OfflineJournal(j,j.ownerId);
}
function leased(j,id,leaseId){
 const op=j.operations.find(o=>o.id===id);
 if(!op||op.status!=="syncing"||op.leaseId!==leaseId)throw Error("Stale sync lease");
 return op;
}
export async function confirmV3OfflineOperation(journal,{id,leaseId,receipt,cryptoProvider}){
 const j=structuredClone(validateV3OfflineJournal(journal,journal.ownerId)),op=leased(j,id,leaseId);
 const r=structuredClone(receipt);
 if(op.kind==="split.create"){
  const verified=await verifyV3CreateReceipt({operationId:op.id,payload:op.intent},r,cryptoProvider);
  if(verified.fingerprint!==op.fingerprint)throw Error("Frozen split receipt mismatch");
 }else if(op.kind.startsWith("activity."))verifyV3ActivityReceipt(op.intent,r,{ownerId:j.ownerId,contacts:j.confirmedSnapshot.contacts});
 else if(op.kind.startsWith("wallet."))verifyV3WalletReceipt(op.intent,r,j.ownerId);
 else if(["split.void","split.restore","split.replace"].includes(op.kind))verifyV3SplitChangeReceipt(op.intent,r,j.ownerId);
 else if(op.kind==="split.relink")verifyV3SplitMoveReceipt(op.intent,r,j.ownerId);
 else if(op.kind==="fx.confirm")verifyV3FxConfirmationReceipt(op.intent,r,v3FxIntentContext(j.confirmedSnapshot,op.intent));
 else if(op.kind==="refund.create")verifyV3RefundReceipt(op.intent,r,j.ownerId);
 else if(V3_LEGACY_KINDS.includes(op.kind))verifyV3LegacyReceipt(op.intent,r,j.ownerId);
 else if(V3_SETTINGS_KINDS.includes(op.kind))verifyV3SettingsReceipt(op.intent,r,j.ownerId);
 else if(op.kind==="debt.state")verifyV3DebtStateReceipt(op.intent,r,j.ownerId);
 else if(!r||r.ownerId!==j.ownerId||r.operationId!==op.id||r.id!==op.intent.id||r.sequence!==op.intent.sequence||r.status!=="committed"||!same(r.payload,op.intent))throw Error("Unverified debt receipt");
 op.status="synced";op.lastError=null;op.receipt=r;op.leaseId=null;op.leaseExpiresAt=null;
 return validateV3OfflineJournal(j,j.ownerId);
}
export function failV3OfflineOperation(journal,{id,leaseId,status,reason=status==="conflict"?"conflict":status==="pending"?"transport":"server-rejected"}){
 if(!["pending","failed","conflict"].includes(status)||!ERRORS.includes(reason))throw Error("Invalid failure disposition");
 const j=structuredClone(validateV3OfflineJournal(journal,journal.ownerId)),op=leased(j,id,leaseId);
 op.status=status;op.lastError=reason;op.leaseId=null;op.leaseExpiresAt=null;
 return validateV3OfflineJournal(j,j.ownerId);
}
export function retryV3FailedOperation(journal,id){
 const j=structuredClone(validateV3OfflineJournal(journal,journal.ownerId)),op=j.operations.find(o=>o.id===id);
 if(!op||op.status!=="failed")throw Error("Only failed operations may retry; conflicts require explicit resolution");
 op.status="pending";op.lastError=null;return validateV3OfflineJournal(j,j.ownerId);
}
// A rejected/conflicting exact command may be abandoned only by an explicit
// keep-cloud decision after a fresh verified snapshot. Preserve the full intent,
// error and audit history. Never abandon an uncertain network/ACK outcome.
export function abandonV3RejectedOperation(journal,{id,verifiedSnapshot,verifiedAt,confirmKeepCloud}){
 if(confirmKeepCloud!==true||!Number.isSafeInteger(verifiedAt)||verifiedAt<=0)throw Error("Explicit keep-cloud confirmation required");
 const j=reconcileV3OfflineSnapshot(journal,verifiedSnapshot,{syncedAt:verifiedAt});
 const op=j.operations.find(o=>o.id===id);
 if(!op||!["failed","conflict"].includes(op.status)||verifySnapshot(j.confirmedSnapshot,j.ownerId).has(id))throw Error("Only an uncommitted rejected operation can be abandoned");
 if(j.operations.some(o=>o.status!=="abandoned"&&o.dependencies.includes(id)))throw Error("Dependent operations must be resolved first");
 op.resolution={choice:"keep-cloud",previousStatus:op.status,verifiedAt};op.status="abandoned";
 return validateV3OfflineJournal(j,j.ownerId);
}
// Snapshot replacement is explicit and must come from verified online readers.
// Never quietly discard a confirmed immutable operation or mismatching intent.
function verifyReceiptProgress(before,after){
 if(before.receiptAuthority!==1)return;
 if(after.receiptAuthority!==1)throw Error("Confirmed receipt authority cannot regress");
 for(const r of before.receipts){const n=after.receipts.find(x=>x.id===r.id);if(!n||n.version<r.version||n.path!==r.path||n.sha256!==r.sha256||n.sizeBytes!==r.sizeBytes||n.sourceType!==r.sourceType||n.sourceId!==r.sourceId||(r.status==="archived"&&n.status!=="archived")||(r.status==="ready"&&n.status==="pending"))throw Error("Confirmed receipt history regressed");}
}
export function reconcileV3OfflineSnapshot(journal,confirmedSnapshot,{syncedAt=null}={}){
 const j=structuredClone(validateV3OfflineJournal(journal,journal.ownerId)),old=verifySnapshot(j.confirmedSnapshot,j.ownerId),next=verifySnapshot(confirmedSnapshot,j.ownerId);
 for(const [id,prior] of old){const found=next.get(id);if(!found||!same(found,prior))throw Error("Confirmed immutable history regressed");}
 verifyReceiptProgress(j.confirmedSnapshot,confirmedSnapshot);
 if(j.confirmedSnapshot.walletAuthority===1&&confirmedSnapshot.walletAuthority!==1)throw Error("Confirmed wallet authority cannot regress");
 if(j.confirmedSnapshot.splitChangeAuthority===1&&confirmedSnapshot.splitChangeAuthority!==1)throw Error("Confirmed split correction authority cannot regress");
 if(j.confirmedSnapshot.splitMoveAuthority===1&&confirmedSnapshot.splitMoveAuthority!==1)throw Error("Confirmed split move authority cannot regress");
 if(j.confirmedSnapshot.fxConfirmationAuthority===1&&confirmedSnapshot.fxConfirmationAuthority!==1)throw Error("Confirmed FX confirmation authority cannot regress");
 if(j.confirmedSnapshot.refundAuthority===1&&confirmedSnapshot.refundAuthority!==1)throw Error("Confirmed refund authority cannot regress");
 if(j.confirmedSnapshot.legacyOperationAuthority===1&&confirmedSnapshot.legacyOperationAuthority!==1)throw Error("Confirmed original transaction authority cannot regress");
 if(j.confirmedSnapshot.settingsAuthority===1&&confirmedSnapshot.settingsAuthority!==1)throw Error("Confirmed settings operation authority cannot regress");
 if(j.confirmedSnapshot.notificationAuthority===1&&confirmedSnapshot.notificationAuthority!==1)throw Error("Confirmed notification history cannot regress");
 if(j.confirmedSnapshot.authoritySchema===1&&confirmedSnapshot.authoritySchema!==1)throw Error("Confirmed atomic snapshot cannot regress to older authority");
 if(confirmedSnapshot.asOfDate<j.confirmedSnapshot.asOfDate)throw Error("Confirmed snapshot date regressed");
 if(syncedAt!==null){if(!Number.isSafeInteger(syncedAt)||syncedAt<=0||(j.lastSyncAt!==null&&syncedAt<j.lastSyncAt))throw Error("Invalid synchronization timestamp");j.lastSyncAt=syncedAt;}
 j.confirmedSnapshot=authorityOnly(confirmedSnapshot);
 return validateV3OfflineJournal(j,j.ownerId);
}
export function inspectV3OfflineQueue(journal){
 const j=validateV3OfflineJournal(journal,journal.ownerId),confirmed=verifySnapshot(j.confirmedSnapshot,j.ownerId);
 const outstanding=j.operations.filter(o=>!confirmed.has(o.id)&&o.status!=="abandoned");
 return {lastSyncAt:j.lastSyncAt,outstanding:outstanding.map(o=>structuredClone(o)),pendingCount:outstanding.filter(o=>o.status==="pending"||o.status==="syncing").length,
 failedCount:outstanding.filter(o=>o.status==="failed").length,conflictCount:outstanding.filter(o=>o.status==="conflict").length,
 awaitingSnapshotCount:outstanding.filter(o=>o.status==="synced").length,abandonedCount:j.operations.filter(o=>o.status==="abandoned").length,hasUnconfirmed:outstanding.length>0};
}

// Storage guard: ordinary saves cannot discard immutable confirmed or pending
// history. A future explicit, separately authorized discard/export workflow is
// required to purge local operations, including logout and cache cleanup.
export function assertV3OfflineJournalTransition(before,after){
 const ownerId=before?.ownerId;
 validateV3OfflineJournal(before,ownerId);validateV3OfflineJournal(after,ownerId);
 const old=verifySnapshot(before.confirmedSnapshot,ownerId),next=verifySnapshot(after.confirmedSnapshot,ownerId);
 for(const [id,row] of old)if(!next.has(id)||!same(next.get(id),row))throw Error("Confirmed immutable history regressed");
 verifyReceiptProgress(before.confirmedSnapshot,after.confirmedSnapshot);
 if(before.confirmedSnapshot.walletAuthority===1&&after.confirmedSnapshot.walletAuthority!==1)throw Error("Confirmed wallet authority cannot regress");
 if(before.confirmedSnapshot.splitChangeAuthority===1&&after.confirmedSnapshot.splitChangeAuthority!==1)throw Error("Confirmed split correction authority cannot regress");
 if(before.confirmedSnapshot.splitMoveAuthority===1&&after.confirmedSnapshot.splitMoveAuthority!==1)throw Error("Confirmed split move authority cannot regress");
 if(before.confirmedSnapshot.fxConfirmationAuthority===1&&after.confirmedSnapshot.fxConfirmationAuthority!==1)throw Error("Confirmed FX confirmation authority cannot regress");
 if(before.confirmedSnapshot.refundAuthority===1&&after.confirmedSnapshot.refundAuthority!==1)throw Error("Confirmed refund authority cannot regress");
 if(before.confirmedSnapshot.legacyOperationAuthority===1&&after.confirmedSnapshot.legacyOperationAuthority!==1)throw Error("Confirmed original transaction authority cannot regress");
 if(before.confirmedSnapshot.settingsAuthority===1&&after.confirmedSnapshot.settingsAuthority!==1)throw Error("Confirmed settings operation authority cannot regress");
 if(before.confirmedSnapshot.notificationAuthority===1&&after.confirmedSnapshot.notificationAuthority!==1)throw Error("Confirmed notification history cannot regress");
 if(before.confirmedSnapshot.authoritySchema===1&&after.confirmedSnapshot.authoritySchema!==1)throw Error("Confirmed atomic snapshot cannot regress to older authority");
 if(after.confirmedSnapshot.asOfDate<before.confirmedSnapshot.asOfDate||(before.lastSyncAt!==null&&(after.lastSyncAt===null||after.lastSyncAt<before.lastSyncAt)))throw Error("Confirmed snapshot chronology regressed");
 if(after.operations.length<before.operations.length)throw Error("Offline operation history cannot be discarded");
 const fields=o=>({ownerId:o.ownerId,id:o.id,kind:o.kind,intent:o.intent,fingerprint:o.fingerprint,dependencies:o.dependencies});
 for(let i=0;i<before.operations.length;i++){
  const a=before.operations[i],b=after.operations[i];
  if(!same(fields(a),fields(b))||b.attempts<a.attempts)throw Error("Frozen offline operation changed");
  if(a.status==="synced"&&(b.status!=="synced"||!same(a.receipt,b.receipt)))throw Error("Committed receipt cannot regress");
  if(a.status==="abandoned"&&(b.status!=="abandoned"||!same(a.resolution,b.resolution)||a.lastError!==b.lastError))throw Error("Resolved rejected history cannot regress");
  if(a.status!=="abandoned"&&b.status==="abandoned"&&(!["failed","conflict"].includes(a.status)||b.resolution.previousStatus!==a.status||b.lastError!==a.lastError||next.has(b.id)||b.resolution.verifiedAt!==after.lastSyncAt))throw Error("Unsafe conflict resolution");
 }
 return after;
}

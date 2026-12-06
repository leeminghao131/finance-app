// TEST-only one-statement MVCC snapshot transport. No legacy fallback, no writes.
// Server returns exact source counts; client validates each authority and derives totals.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid,validateV3Contacts} from "./financeV3Contacts.js";
import {decodeV3ContactRow} from "./financeV3ContactService.js";
import {validateV3Activities} from "./financeV3Activity.js";
import {decodeV3ActivityOperationRow} from "./financeV3ActivityService.js";
import {validateActivityLinks} from "./financeActivity.js";
import {validateFinanceSnapshotRows} from "./financeIntegrity.js";
import {normalizeRecord,normalizeTransfer} from "./financeRecords.js";
import {splitRecordStatus} from "./financeData.js";
import {validateClaimSnapshot} from "./financeClaims.js";
import {validateV3SavedSplit} from "./financeV3SplitService.js";
import {validateV3SavedDebtEvent} from "./financeV3DebtService.js";
import {projectV3Splits,summarizeV3Projection} from "./financeV3LedgerProjection.js";
import {decodeV3SplitChange} from "./financeV3SplitChange.js";
import {decodeV3SplitMove} from "./financeV3SplitMove.js";
import {replayV3DebtEvents,projectV3DebtNotifications} from "./financeV3DebtProjection.js";
import {decodeV3DebtStateRow,projectV3DebtStates} from "./financeV3DebtState.js";
import {decodeV3Receipt,validateV3Receipts} from "./financeV3Receipts.js";
import {decodeV3SettingsOperation,verifyV3SettingsHistory} from "./financeV3SettingsService.js";
import {decodeV3LegacyOperation,verifyV3LegacyHistory} from "./financeV3LegacyService.js";
import {decodeV3RefundRow,verifyV3RefundHistory} from "./financeV3Refund.js";
import {decodeV3FxConfirmation,verifyV3FxConfirmationHistory} from "./financeV3FxConfirmation.js";
import {decodeV3WalletRow,projectV3Wallet} from "./financeV3Wallet.js";
const arrays=["records","transfers","activities","activityLinks","claims","repayments","monthRows","contacts","splits","debtEvents","activityOperations","debtStates","receipts","settingsOperations","legacyOperations","refunds","fxConfirmations","splitMoves","walletEvents"];
const settingsFields=["category_budgets","custom_options","version","forecast_plans","opening_balances","savings_goals","saved_filters","recurring_bills","review_state","account_checks"];
function versioned(r){if(!Number.isSafeInteger(Number(r.version))||Number(r.version)<1)throw Error("Invalid source version");}
function checkRows(rows,ownerId,key,cap){
 if(!Array.isArray(rows)||rows.length>cap)throw Error("Incomplete or oversized "+key+" source");
 const ids=new Set();
 for(const r of rows){
  if(!r||r.user_id!==ownerId)throw Error("Cross-owner "+key+" source");
  const id=key==="monthRows"?r.month:r.id;
  if(typeof id!=="string"||!id||ids.has(id))throw Error("Invalid or duplicate "+key+" identity");
  if(key==="records"){
   if(!/^[1-9][0-9]*$/.test(id))throw Error("Invalid original record ID");
  }else if(key==="monthRows"){
   if(typeof id!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(id))throw Error("Invalid budget month");
   requireCalendarDate(id+"-01");
  }else v3Uuid(id,key+" ID");
  if(!["activityOperations","debtEvents"].includes(key))versioned(r);
  ids.add(id);
 }
}
function checkSources(raw,ownerId,asOfDate){
 if(raw?.schemaVersion!==1||raw.ownerId!==ownerId||raw.asOfDate!==asOfDate||!raw.sources||!raw.counts)throw Error("Invalid atomic snapshot owner/schema/date");
 const keys=[...arrays,...(Object.hasOwn(raw.sources,"splitChanges")?["splitChanges"]:[]),"settingsRow"];
 if(Object.keys(raw.sources).length!==keys.length||Object.keys(raw.counts).length!==keys.length||keys.some(k=>!Object.hasOwn(raw.sources,k)||!Object.hasOwn(raw.counts,k)))throw Error("Incomplete atomic snapshot sources");
 const s=raw.sources;
 for(const key of keys.filter(k=>k!=="settingsRow")){
  const cap=["activities","monthRows"].includes(key)?1000:250000;
  checkRows(s[key],ownerId,key,cap);
  if(raw.counts[key]!==s[key].length)throw Error("Atomic snapshot count mismatch: "+key);
 }
 if(s.settingsRow!==null){
  if(s.settingsRow?.user_id!==ownerId||settingsFields.some(k=>!Object.hasOwn(s.settingsRow,k)))throw Error("Invalid owner settings source");
  versioned(s.settingsRow);
 }
 if(raw.counts.settingsRow!==(s.settingsRow===null?0:1))throw Error("Atomic snapshot settings count mismatch");
 return s;
}
const newest=(a,b)=>String(b.date||"").localeCompare(String(a.date||""))||new Date(b.created_at||0)-new Date(a.created_at||0);
export async function decodeV3AtomicSnapshot(raw,{ownerId,asOfDate,cryptoProvider}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 const s=structuredClone(checkSources(raw,ownerId,asOfDate));
 const contacts=validateV3Contacts(s.contacts.map(r=>decodeV3ContactRow(r,ownerId)),ownerId);
 // Historical stored currency codes must remain readable offline even if a
 // reference-rate provider no longer lists them. Selection is separately gated.
 const supportedCurrencies=[...new Set(["MYR",...s.activities.map(r=>r.default_currency)])];
 const activities=validateV3Activities(s.activities,{ownerId,supportedCurrencies,contactRows:contacts});
 const activityById=new Map(activities.map(a=>[a.id,a]));
 const activityOperations=s.activityOperations.map(r=>decodeV3ActivityOperationRow(r,{ownerId,contacts}));
 for(const op of activityOperations){
  const a=activityById.get(op.activityId);
  if(!a||a.version<Number(op.result.version))throw Error("Activity operation history exceeds current authority");
 }
 const settingsRow=s.settingsRow===null?null:Object.fromEntries(settingsFields.map(k=>[k,s.settingsRow[k]]));
 validateFinanceSnapshotRows(s.records,s.transfers,settingsRow);
 const {active:records,deleted:deletedRecords}=splitRecordStatus(s.records.slice().sort(newest).map(normalizeRecord));
 const {active:transfers,deleted:deletedTransfers}=splitRecordStatus(s.transfers.slice().sort(newest).map(normalizeTransfer));
 const activityLinks=validateActivityLinks(s.activityLinks,activities,[...records,...deletedRecords]);
 const {claims,repayments}=validateClaimSnapshot(s.claims,s.repayments,ownerId);
 const legacy={records,deletedRecords,transfers,deletedTransfers,settingsRow,monthRows:s.monthRows,activities,activityLinks,claims,repayments};
 const legacyOperations=verifyV3LegacyHistory(s.legacyOperations.map(r=>decodeV3LegacyOperation(r,ownerId)),{ownerId,legacy});
 const settingsOperations=verifyV3SettingsHistory(s.settingsOperations.map(r=>decodeV3SettingsOperation(r,ownerId)),{ownerId,legacy});
 const splits=await Promise.all(s.splits.map(r=>validateV3SavedSplit(r,ownerId,cryptoProvider)));
 const receipts=validateV3Receipts(s.receipts.map(r=>decodeV3Receipt(r,ownerId)),{ownerId,records,deletedRecords,splits});
 const contactIds=new Set(contacts.map(c=>c.id));
 for(const row of splits)if(row.payload.participantIds.some(id=>id!=="self"&&!contactIds.has(id)))throw Error("Split participant missing from owner contacts");
 const debtEvents=s.debtEvents.map(r=>validateV3SavedDebtEvent(r,ownerId)).sort((a,b)=>a.sequence-b.sequence);
 const fxContext={ownerId,asOfDate,splits};
 const fxConfirmations=verifyV3FxConfirmationHistory(s.fxConfirmations.map(r=>decodeV3FxConfirmation(r,fxContext)),fxContext);
 const walletEvents=s.walletEvents.map(r=>decodeV3WalletRow(r,ownerId));
 projectV3Wallet(walletEvents,{ownerId,asOfDate,activities});
 const refunds=verifyV3RefundHistory(s.refunds.map(r=>decodeV3RefundRow(r,ownerId)),{ownerId,asOfDate,splits,fxConfirmations});
 const splitMoves=s.splitMoves.map(r=>decodeV3SplitMove(r,ownerId));
 const splitChanges=(s.splitChanges??[]).map(r=>decodeV3SplitChange(r,ownerId));
 const projection=projectV3Splits(splits,{ownerId,asOfDate,activities,refunds,fxConfirmations,splitMoves,debtEvents,splitChanges,debtStates:s.debtStates.map(r=>decodeV3DebtStateRow(r,ownerId)),receipts});
 const splitSummary=summarizeV3Projection(projection),originalDebt=replayV3DebtEvents(projection.obligations,debtEvents,{ownerId,asOfDate});
 const debtStates=s.debtStates.map(r=>decodeV3DebtStateRow(r,ownerId));
 const state=projectV3DebtStates(originalDebt.obligations,debtStates,ownerId),debt={...originalDebt,obligations:state.obligations};
 const notifications=projectV3DebtNotifications(debt.obligations,{ownerId,asOfDate,readRevisions:state.readRevisions});
 // Cross-table operation UUID collisions fail closed; journal uses one namespace.
 const ops=[...splits.map(r=>r.operationId),...debtEvents.map(r=>r.operationId),...activityOperations.map(r=>r.operationId),...debtStates.map(r=>r.operationId),...settingsOperations.map(r=>r.operationId),...legacyOperations.map(r=>r.operationId),...refunds.map(r=>r.operationId),...fxConfirmations.map(r=>r.operationId),...splitMoves.map(r=>r.operationId),...walletEvents.map(r=>r.operationId),...splitChanges.map(r=>r.operationId)];
 if(new Set(ops).size!==ops.length)throw Error("Duplicate owner operation identity across authorities");
 return {authoritySchema:1,notificationAuthority:1,receiptAuthority:1,settingsAuthority:1,legacyOperationAuthority:1,refundAuthority:1,fxConfirmationAuthority:1,splitMoveAuthority:1,walletAuthority:1,...(Object.hasOwn(s,"splitChanges")?{splitChangeAuthority:1,splitChanges}:{}),ownerId,asOfDate,legacy,contacts,activityOperations,splits,debtEvents,debtStates,receipts,settingsOperations,legacyOperations,refunds,fxConfirmations,splitMoves,walletEvents,projection,splitSummary,debt,notifications};
}
export async function fetchV3AtomicSnapshotTest(client,{target,ownerId,asOfDate,cryptoProvider,onProgress}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 async function verify(){
  if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("V3 unified reads are TEST only");
  const {data,error}=await client.auth.getUser();if(error)throw error;
  if(data?.user?.id!==ownerId)throw Error("V3 snapshot owner not authenticated");
 }
 await verify();
 const {data,error}=await client.rpc("finance_v3_snapshot",{p_expected_owner:ownerId});
 if(error)throw error;
 const snapshot=await decodeV3AtomicSnapshot(data,{ownerId,asOfDate,cryptoProvider});
 await verify();
 const total=Object.values(data.counts).reduce((a,b)=>a+b,0);
 onProgress?.(total,total,"atomic-finance-snapshot");
 return snapshot;
}

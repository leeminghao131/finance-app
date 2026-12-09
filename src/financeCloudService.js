import {FINANCE_PRODUCTION_PROJECT_URL} from "./financeSupabaseTarget.js";
import {isFinanceActivityProtocolClient,isProductionActivityClient,requireProductionActivityRelease,pinFinanceReadClient} from "./financeActivityReleaseTarget.js";
import {fetchActivitySplitEntriesTest,validateActivitySplitEntries} from "./financeActivitySplitService.js";
import { loadEveryOwnedRow,splitRecordStatus } from "./financeData.js";
import { normalizeRecord,normalizeTransfer } from "./financeRecords.js";
import { validateFinanceSnapshotRows } from "./financeIntegrity.js";
import {validateActivities,validateActivityLinks} from "./financeActivity.js";
import {validateClaimSnapshot} from "./financeClaims.js";
import {financeRevisionSignature,verifyFinanceSnapshotRevisions} from "./financeSnapshotConsistency.js";

// Fetch one coherent, count-checked cloud snapshot without mutating the source DB.
// All visible totals are replaced only after the caller receives this full result.
async function readFinanceSnapshotOnce(client,userId,onProgress,reads=client) {
  if(!userId)throw new Error("Authentication is required to fetch finance data.");
  // Independent, read-only, owner-filtered table scans can overlap.
  // Each loader still paginates and count-verifies ALL rows; no cache, RLS or
  // partial result can ever be presented as a complete cloud snapshot.
  const [recordRows,transferRows,activityRows,linkRows,claimRows,repaymentRows] = await Promise.all([
    loadEveryOwnedRow(reads,"records",
      "id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider",
      userId,onProgress),
    loadEveryOwnedRow(reads,"transfers",
      "id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at",
      userId,onProgress),
    loadEveryOwnedRow(reads,"finance_activities",
      "id,user_id,title,budget,status,started_on,ended_on,version,created_at,updated_at"+(isFinanceActivityProtocolClient(client)?",deleted_at":""),
      userId,onProgress),
    loadEveryOwnedRow(reads,"finance_activity_links",
      "id,user_id,activity_id,record_id,removed_at,version,created_at,updated_at",
      userId,onProgress),
    loadEveryOwnedRow(reads,"finance_claims",
      "id,user_id,client_request_id,title,claimant,amount,method,paid_on,note,submitted_on,cancelled_at,version,created_at,updated_at",
      userId,onProgress),
    loadEveryOwnedRow(reads,"finance_claim_repayments",
      "id,user_id,claim_id,client_request_id,amount,method,received_on,note,voided_at,version,created_at,updated_at",
      userId,onProgress),
  ]);
  const {data:settingsRow,error:settingsError}=await reads.from("user_settings")
    .select("category_budgets,custom_options,version,forecast_plans,opening_balances,savings_goals,saved_filters,recurring_bills,review_state,account_checks")
    .eq("user_id",userId).maybeSingle();
  if(settingsError)throw settingsError;
  const {data:savedMonths,error:monthError}=await reads.from("monthly_budgets")
    .select("user_id,month,category_budgets,version,updated_at")
    .eq("user_id",userId).order("month",{ascending:false}).limit(1000);
  if(monthError)throw monthError;
  if((savedMonths||[]).length===1000)
    throw new Error("Monthly budget history reached the read cap; refusing incomplete data.");
  validateFinanceSnapshotRows(recordRows,transferRows,settingsRow);
  const revisionsStable=await verifyFinanceSnapshotRevisions(reads,userId,{
    records:recordRows,transfers:transferRows,
    finance_activities:activityRows,finance_activity_links:linkRows,
    finance_claims:claimRows,finance_claim_repayments:repaymentRows,
  },settingsRow,savedMonths);
  if(!revisionsStable){
    const error=new Error("Finance tables or settings changed during synchronization; retrying full read.");
    error.financeSnapshotDrift=true;
    throw error;
  }
  const byNewest=(a,b)=>String(b.date||"").localeCompare(String(a.date||""))
    || new Date(b.created_at||0)-new Date(a.created_at||0);
  const {active:records,deleted:deletedRecords}=splitRecordStatus(
    recordRows.slice().sort(byNewest).map(normalizeRecord));
  const {active:transfers,deleted:deletedTransfers}=splitRecordStatus(
    transferRows.slice().sort(byNewest).map(normalizeTransfer));
  const {claims,repayments}=validateClaimSnapshot(claimRows,repaymentRows,userId);
  const activities=validateActivities(activityRows);
  const activityLinks=validateActivityLinks(linkRows,activities,[...records,...deletedRecords]);
  // Both approved protocol targets include splits. Production fallback pins
  // the authenticated token for every read; no split-free total is accepted.
  let splitEntries=[];
  if(isFinanceActivityProtocolClient(client)){
    splitEntries=reads===client?await fetchActivitySplitEntriesTest(client,userId,activities,onProgress):validateActivitySplitEntries(await loadEveryOwnedRow(reads,"finance_activity_split_entries","id,user_id,activity_id,kind,payload,version,created_at",userId,onProgress),userId,activities);
    const splitRevisionRows=await loadEveryOwnedRow(reads,"finance_activity_split_entries","id,version",userId);
    if(financeRevisionSignature(splitEntries)!==financeRevisionSignature(splitRevisionRows)){const error=Error("Activity split data changed during synchronization");error.financeSnapshotDrift=true;throw error;}
    if(!await verifyFinanceSnapshotRevisions(reads,userId,{records:recordRows,transfers:transferRows,finance_activities:activityRows,finance_activity_links:linkRows,finance_claims:claimRows,finance_claim_repayments:repaymentRows},settingsRow,savedMonths)){
      const error=Error("Finance data changed while reading Activity splits");error.financeSnapshotDrift=true;throw error;
    }
  }
  return {records,deletedRecords,transfers,deletedTransfers,
    settingsRow:settingsRow||null,monthRows:savedMonths||[],activities,activityLinks,claims,repayments,splitEntries};
}


// A bounded read-only STABLE PostgreSQL function obtains one consistent
// statement snapshot. Missing RPC or explicit capacity limit uses the original
// complete verified pagination; permission, corruption and unknown errors fail closed.
const atomicTables=["records","transfers","finance_activities","finance_activity_links","finance_claims","finance_claim_repayments","finance_activity_split_entries","monthly_budgets"];
const unsupportedAtomic=new WeakMap();
export function validateAtomicFinanceSnapshot(wire,userId){
 if(!wire||wire.schema!==1||wire.ownerId!==userId||!wire.counts)throw Error("Unverified TEST snapshot owner or schema");
 for(const table of atomicTables){
  const rows=wire[table],count=wire.counts[table];
  if(!Array.isArray(rows)||!Number.isSafeInteger(count)||count<0||rows.length!==count||rows.some(r=>r?.user_id!==userId))throw Error("Incomplete or wrong-owner snapshot: "+table);
  if(table!=="monthly_budgets"){
   financeRevisionSignature(rows);
   if(rows.some(r=>typeof r.id==="number"&&!Number.isSafeInteger(r.id)))throw Error("Unsafe snapshot row ID");
  }else{
   if(rows.length>=1000||new Set(rows.map(r=>r.month)).size!==rows.length||rows.some(r=>!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month)||!Number.isSafeInteger(Number(r.version))||Number(r.version)<1))throw Error("Invalid monthly budget snapshot");
  }
 }
 const settingsRow=wire.settingsRow;
 if(settingsRow!==null&&(settingsRow?.user_id!==userId||!Number.isSafeInteger(Number(settingsRow.version))||Number(settingsRow.version)<1))throw Error("Unverified settings owner or version");
 validateFinanceSnapshotRows(wire.records,wire.transfers,settingsRow);
 const byNewest=(a,b)=>String(b.date||"").localeCompare(String(a.date||""))||new Date(b.created_at||0)-new Date(a.created_at||0);
 const {active:records,deleted:deletedRecords}=splitRecordStatus(wire.records.slice().sort(byNewest).map(normalizeRecord));
 const {active:transfers,deleted:deletedTransfers}=splitRecordStatus(wire.transfers.slice().sort(byNewest).map(normalizeTransfer));
 const activities=validateActivities(wire.finance_activities);
 const activityLinks=validateActivityLinks(wire.finance_activity_links,activities,[...records,...deletedRecords]);
 const {claims,repayments}=validateClaimSnapshot(wire.finance_claims,wire.finance_claim_repayments,userId);
 const splitEntries=validateActivitySplitEntries(wire.finance_activity_split_entries,userId,activities);
 return {records,deletedRecords,transfers,deletedTransfers,settingsRow,monthRows:wire.monthly_budgets.slice().sort((a,b)=>b.month.localeCompare(a.month)),activities,activityLinks,claims,repayments,splitEntries};
}
async function atomicOwnerToken(client,owner){
 const s=await client.auth.getSession(),token=s.data?.session?.access_token;
 if(s.error||s.data?.session?.user?.id!==owner||!token)throw Error("Unverified TEST snapshot session");
 const u=await client.auth.getUser(token);
 if(u.error||u.data?.user?.id!==owner)throw Error("Snapshot owner changed");
 return token;
}
export async function tryAtomicFinanceSnapshotTest(client,userId,now=Date.now){
 if(!isFinanceActivityProtocolClient(client)||typeof client.rpc!=="function")return null;
 const production=isProductionActivityClient(client);
 const missingUntil=unsupportedAtomic.get(client)?.get(userId)??0;
 if(!production&&now()<missingUntil)return null;
 const token=await atomicOwnerToken(client,userId);
 await requireProductionActivityRelease(client,userId,token);
 const rpc=client.rpc("finance_pr103_verified_snapshot",{p_owner:userId});
 if(typeof rpc?.setHeader!=="function")throw Error("Cannot bind original snapshot login");
 const {data,error}=await rpc.setHeader("Authorization","Bearer "+token);
 await atomicOwnerToken(client,userId);
 if(error){
  if(error.code==="PGRST202"&&String(error.message||"").includes("finance_pr103_verified_snapshot")){
   if(production)throw Error("Required production Activity snapshot is missing; totals withheld.");
   let owners=unsupportedAtomic.get(client);if(!owners){owners=new Map();unsupportedAtomic.set(client,owners);}owners.set(userId,now()+60000);return null;
  }
  if(error.code==="54000"&&error.message==="PR103 atomic snapshot capacity exceeded")return null;
  throw error;
 }
 return validateAtomicFinanceSnapshot(data,userId);
}

// Retry a cross-table drift only by re-reading the ENTIRE snapshot. Other
// database, permissions, or network errors fail closed immediately.
// The caller updates visible totals ONLY after a complete verified result.
export async function fetchFinanceSnapshot(client,userId,onProgress,{atomicTest=false}={}) {
  const production=isProductionActivityClient(client);
  if(client?.supabaseUrl===FINANCE_PRODUCTION_PROJECT_URL&&!production)throw Error("Unverified production Activity client");
  if(production&&typeof client.rpc!=="function")throw Error("Required production Activity snapshot is unavailable");
  if(atomicTest||production){const atomic=await tryAtomicFinanceSnapshotTest(client,userId);if(atomic)return atomic;}
  const token=production?await atomicOwnerToken(client,userId):null;
  if(production)await requireProductionActivityRelease(client,userId,token);
  const reads=production?pinFinanceReadClient(client,token):client;
  for(let attempt=0;attempt<2;attempt++){
    try{const snapshot=await readFinanceSnapshotOnce(client,userId,onProgress,reads);if(production)await atomicOwnerToken(client,userId);return snapshot;}
    catch(error){
      if(!error?.financeSnapshotDrift)throw error;
      if(attempt===1)throw new Error(
        "Finance data changed across tables while syncing. Totals are withheld; retry when devices stop editing.");
    }
  }
  throw Error("Unable to confirm complete finance cloud snapshot.");
}

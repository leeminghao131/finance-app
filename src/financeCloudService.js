import { loadEveryOwnedRow,splitRecordStatus } from "./financeData.js";
import { normalizeRecord,normalizeTransfer } from "./financeRecords.js";
import { validateFinanceSnapshotRows } from "./financeIntegrity.js";
import {validateActivities,validateActivityLinks} from "./financeActivity.js";
import {validateClaimSnapshot} from "./financeClaims.js";
import {verifyFinanceSnapshotRevisions} from "./financeSnapshotConsistency.js";
import {canUseFinanceDelta,readDeltaOwnedRows} from "./financeIncrementalRead.js";

// Fetch one coherent, count-checked cloud snapshot without mutating the source DB.
// All visible totals are replaced only after the caller receives this full result.
async function readFinanceSnapshotOnce(client,userId,onProgress,options={}) {
  if(!userId)throw new Error("Authentication is required to fetch finance data.");
  // The default (including reconciliation) still performs two complete reads.
  // TEST automatic refreshes may reuse a recent, accepted in-memory wire snapshot
  // for the four tables whose update triggers were independently inspected.
  const previous=canUseFinanceDelta(options.previous,userId)?options.previous:null;
  let reused=false;
  const readTable=async(table,columns,fullRead)=>{
    if(previous&&Object.hasOwn(previous.rows,table)){
      try{
        const rows=await readDeltaOwnedRows(client,table,columns,userId,previous.rows[table],onProgress);
        if(rows!==null){reused=true;return rows;}
      }catch{/* one complete, original read is the safe fallback */}
    }
    return fullRead();
  };
  const [recordRows,transferRows,activityRows,linkRows,claimRows,repaymentRows,settingsResult,monthsResult] = await Promise.all([
    readTable("records","id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider",()=>loadEveryOwnedRow(client,"records",
      "id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider",userId,onProgress)),
    readTable("transfers","id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at",()=>loadEveryOwnedRow(client,"transfers",
      "id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at",userId,onProgress)),
    loadEveryOwnedRow(client,"finance_activities",
      "id,user_id,title,budget,status,started_on,ended_on,version,created_at,updated_at",
      userId,onProgress),
    loadEveryOwnedRow(client,"finance_activity_links",
      "id,user_id,activity_id,record_id,removed_at,version,created_at,updated_at",
      userId,onProgress),
    readTable("finance_claims","id,user_id,client_request_id,title,claimant,amount,method,paid_on,note,submitted_on,cancelled_at,version,created_at,updated_at",()=>loadEveryOwnedRow(client,"finance_claims",
      "id,user_id,client_request_id,title,claimant,amount,method,paid_on,note,submitted_on,cancelled_at,version,created_at,updated_at",userId,onProgress)),
    readTable("finance_claim_repayments","id,user_id,claim_id,client_request_id,amount,method,received_on,note,voided_at,version,created_at,updated_at",()=>loadEveryOwnedRow(client,"finance_claim_repayments",
      "id,user_id,claim_id,client_request_id,amount,method,received_on,note,voided_at,version,created_at,updated_at",userId,onProgress)),
    client.from("user_settings")
      .select("category_budgets,custom_options,version,forecast_plans,opening_balances,savings_goals,saved_filters,recurring_bills,review_state,account_checks")
      .eq("user_id",userId).maybeSingle(),
    client.from("monthly_budgets")
      .select("user_id,month,category_budgets,version,updated_at")
      .eq("user_id",userId).order("month",{ascending:false}).limit(1000),
  ]);
  const {data:settingsRow,error:settingsError}=settingsResult;
  if(settingsError)throw settingsError;
  const {data:savedMonths,error:monthError}=monthsResult;
  if(monthError)throw monthError;
  if((savedMonths||[]).length===1000)
    throw new Error("Monthly budget history reached the read cap; refusing incomplete data.");
  validateFinanceSnapshotRows(recordRows,transferRows,settingsRow);
  const revisionsStable=await verifyFinanceSnapshotRevisions(client,userId,{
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
  const snapshot={records,deletedRecords,transfers,deletedTransfers,
    settingsRow:settingsRow||null,monthRows:savedMonths||[],activities,activityLinks,claims,repayments};
  if(options.capture===true){
    // This sidecar is never a persisted cache, and is adopted by App only after
    // the account/request/write-epoch acceptance gate.
    Object.defineProperty(snapshot,"syncReadCache",{value:{
      owner:userId,fullAt:reused?previous.fullAt:Date.now(),rows:structuredClone({
        records:recordRows,transfers:transferRows,finance_claims:claimRows,finance_claim_repayments:repaymentRows
      })
    }});
  }
  return snapshot;
}


// Retry a cross-table drift only by re-reading the ENTIRE snapshot. Other
// database, permissions, or network errors fail closed immediately.
// The caller updates visible totals ONLY after a complete verified result.
export async function fetchFinanceSnapshot(client,userId,onProgress,options={}) {
  for(let attempt=0;attempt<2;attempt++){
    try{return await readFinanceSnapshotOnce(client,userId,onProgress,attempt===0?options:{...options,previous:null});}
    catch(error){
      if(!error?.financeSnapshotDrift)throw error;
      if(attempt===1)throw new Error(
        "Finance data changed across tables while syncing. Totals are withheld; retry when devices stop editing.");
    }
  }
  throw Error("Unable to confirm complete finance cloud snapshot.");
}

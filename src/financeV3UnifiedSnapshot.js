// V3 Phase 2 read-only integration boundary. TEST only; no legacy UI or writers.
// Two matching complete reads detect observed drift, NOT an atomic SQL snapshot.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {fetchFinanceSnapshot} from "./financeCloudService.js";
import {loadV3SplitsTest} from "./financeV3SplitService.js";
import {loadV3DebtEventsTest} from "./financeV3DebtService.js";
import {replayV3DebtEvents} from "./financeV3DebtProjection.js";
import {projectV3Splits,summarizeV3Projection} from "./financeV3LedgerProjection.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid} from "./financeV3Contacts.js";

const legacyArrays=["records","deletedRecords","transfers","deletedTransfers","monthRows","activities","activityLinks","claims","repayments"];
function requireLegacySnapshot(snapshot){
 if(!snapshot||legacyArrays.some(key=>!Array.isArray(snapshot[key]))||
    !Object.hasOwn(snapshot,"settingsRow")||
    (snapshot.settingsRow!==null&&(!snapshot.settingsRow||Object.getPrototypeOf(snapshot.settingsRow)!==Object.prototype)))
   throw Error("Complete legacy finance snapshot required");
}
function canonical(value){
 if(value===null||typeof value==="string"||typeof value==="boolean")return JSON.stringify(value);
 if(typeof value==="number"&&Number.isFinite(value))return JSON.stringify(value);
 if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
 if(value&&Object.getPrototypeOf(value)===Object.prototype)
   return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonical(value[key])).join(",")+"}";
 throw Error("Unsupported value in finance snapshot");
}
function inspectSources(legacy,splits,debtEvents,context){
 requireLegacySnapshot(legacy);
 const projection=projectV3Splits(splits,context);
 const splitSummary=summarizeV3Projection(projection);
 const debt=replayV3DebtEvents(projection.obligations,debtEvents,context);
 // Keep source arrays distinct; never manufacture a legacy Record or ID.
 return {ownerId:context.ownerId,asOfDate:context.asOfDate,legacy,splits,debtEvents,projection,splitSummary,debt};
}
// Internal orchestration seam for synthetic tests. Production callers must use
// the authenticated TEST wrapper below; no app consumers are enabled yet.
export async function readStableV3UnifiedSnapshot({ownerId,asOfDate,verifyOwner,readLegacy,readSplits,readDebtEvents}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 const context={ownerId,asOfDate};
 async function readOnce(){
   await verifyOwner();
   if(typeof readDebtEvents!=="function")throw Error("Complete settlement history reader required");
   const [legacy,splits,debtEvents]=await Promise.all([readLegacy(),readSplits(),readDebtEvents()]);
   await verifyOwner();
   // Capture an immutable-by-copy observation before the next read begins.
   const result=inspectSources(structuredClone(legacy),structuredClone(splits),structuredClone(debtEvents),context);
   return {result,signature:canonical({legacy:result.legacy,splits:result.splits,debtEvents:result.debtEvents})};
 }
 for(let attempt=0;attempt<2;attempt++){
   const first=await readOnce(),second=await readOnce();
   if(first.signature===second.signature){
     await verifyOwner();
     return second.result;
   }
 }
 throw Error("Finance snapshot changed during V3 synchronization; totals are withheld.");
}
export async function fetchV3UnifiedSnapshotTest(client,{target,ownerId,asOfDate,onProgress,cryptoProvider}){
 async function verifyOwner(){
   if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("V3 unified reads are TEST only");
   const {data,error}=await client.auth.getUser();
   if(error)throw error;
   if(data?.user?.id!==ownerId)throw Error("V3 finance snapshot owner not authenticated");
 }
 return readStableV3UnifiedSnapshot({
   ownerId,asOfDate,verifyOwner,
   readLegacy:()=>fetchFinanceSnapshot(client,ownerId,onProgress),
   readSplits:()=>loadV3SplitsTest(client,{target,ownerId,cryptoProvider}),
   readDebtEvents:()=>loadV3DebtEventsTest(client,{target,ownerId,onProgress})
 });
}

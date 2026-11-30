import {loadEveryOwnedRow} from "./financeData.js";

// TEST-only caller. These four tables have inspected BEFORE UPDATE triggers
// incrementing every version and setting updated_at. Do not extend this list
// without a fresh schema/RLS audit. Other tables retain complete reads.
const auditedTables=new Set(["records","transfers","finance_claims","finance_claim_repayments"]);
export const FINANCE_FULL_READ_INTERVAL=5*60*1000;
const manifestColumns="id,version,created_at,updated_at";
export function canUseFinanceDelta(cache,owner,now=Date.now()){
  return Boolean(owner&&cache?.owner===owner&&cache.rows&&Number.isSafeInteger(cache.fullAt)&&
    now>=cache.fullAt&&now-cache.fullAt<FINANCE_FULL_READ_INTERVAL);
}
function token(row){
  if(!row||typeof row.id!=="string"||!row.id||!Number.isSafeInteger(Number(row.version))||
    Number(row.version)<1||typeof row.created_at!=="string"||typeof row.updated_at!=="string")
    throw Error("Invalid finance revision metadata");
  return JSON.stringify([row.id,Number(row.version),row.created_at,row.updated_at]);
}
function index(rows){
  if(!Array.isArray(rows))throw Error("Invalid revision rows");
  const m=new Map();
  for(const row of rows){token(row);if(m.has(row.id))throw Error("Duplicate revision ID");m.set(row.id,row);}
  return m;
}
// A missing ID, version rollback, excessive changes or malformed manifest
// forces the original full read. No deletion is inferred from a partial page.
export function planFinanceDelta(previous,manifest){
  const old=index(previous),next=index(manifest),changed=[];
  for(const [id,row] of old){
    const latest=next.get(id);
    if(!latest||Number(latest.version)<Number(row.version))return null;
  }
  for(const [id,row] of next){
    const prior=old.get(id);
    if(!prior||token(prior)!==token(row))changed.push(id);
  }
  if(changed.length>200||changed.length>Math.max(5,Math.ceil(manifest.length/4)))return null;
  return {old,next,changed};
}
export async function readDeltaOwnedRows(client,table,columns,owner,previous,onProgress){
  if(!owner||!auditedTables.has(table))return null;
  const manifest=await loadEveryOwnedRow(client,table,manifestColumns,owner);
  const plan=planFinanceDelta(previous,manifest);
  if(!plan)return null;
  const merged=new Map(plan.old);
  for(let i=0;i<plan.changed.length;i+=60){
    const ids=plan.changed.slice(i,i+60);
    const read=async()=>{
      const {data,error}=await client.from(table).select(columns).eq("user_id",owner)
        .in("id",ids).order("id",{ascending:true});
      if(error)throw error;
      const map=index(data);
      if(map.size!==ids.length||ids.some(id=>!map.has(id)||token(map.get(id))!==token(plan.next.get(id))))return null;
      if(data.some(row=>Object.hasOwn(row,"user_id")&&row.user_id!==owner))return null;
      return ids.map(id=>map.get(id));
    };
    const first=await read(),second=await read();
    if(!first||!second||JSON.stringify(first)!==JSON.stringify(second))return null;
    for(const row of second)merged.set(row.id,row);
  }
  const rows=manifest.map(row=>merged.get(row.id));
  if(rows.length!==manifest.length||rows.some((row,i)=>!row||token(row)!==token(manifest[i])))return null;
  onProgress?.(rows.length,manifest.length,table);
  // Cross-table revision verification still runs AFTER this read.
  return rows;
}

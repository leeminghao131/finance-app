// Online-only compatibility bridge for existing idempotent legacy features.
// Never use legacy-only account totals or direct writes to Production.
import {verifyV3OfflineOwnerTest} from "./financeV3OfflineVault.js";
import {parseOpeningAmount,openingTotal} from "./financeOpeningBalance.js";
import {deriveV3ReportContext} from "./financeV3Reports.js";
import {validateBills,validateAccountChecks,withBillOccurrence} from "./financeStage2.js";
import {checkBillPaymentEligibility,createBillPaymentExpense} from "./financeBillPayment.js";
import {planReconciliationTransfers,writeReconciliationTransfer} from "./financeReconciliationTransfers.js";
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function validateV3OpeningBalances(value){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype||Object.keys(value).length>300)throw Error("Invalid opening balance settings");
 const out=Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>{if(!k||k.trim()!==k||k.length>100)throw Error("Invalid opening balance method");return [k,parseOpeningAmount(v)];}));
 openingTotal(out);return out;
}
const validators={recurring_bills:validateBills,account_checks:validateAccountChecks,opening_balances:validateV3OpeningBalances};
export async function verifyV3OnlineTool(client,ownerId,guard){
 if(!guard())throw Error("Current TEST workspace required");
 await verifyV3OfflineOwnerTest(client,{target:"test",ownerId});
 if(!guard())throw Error("Workspace changed");
}
export async function saveV3OnlineSetting({client,ownerId,snapshot,column,value,baseline,guard}){
 const validate=validators[column];if(!validate||snapshot?.ownerId!==ownerId||snapshot.authoritySchema!==1)throw Error("Unsupported or incomplete settings authority");
 const row=snapshot.legacy.settingsRow,old=validate(row?.[column]??(column==="opening_balances"?{}:[])),next=validate(value);
 if(JSON.stringify(old)!==baseline)throw Error("Settings changed; reopen and review");
 await verifyV3OnlineTool(client,ownerId,guard);
 const req=row?client.from("user_settings").update({[column]:next}).eq("user_id",ownerId).eq("version",row.version):client.from("user_settings").insert({user_id:ownerId,[column]:next});
 const {data,error}=await req.select("user_id,version,"+column).maybeSingle();
 if(error)throw error;
 if(!data||data.user_id!==ownerId||Number(data.version)!==(Number(row?.version??0)+1)||!same(validate(data[column]),next))throw Error("Settings save not verified; refresh before retry");
 await verifyV3OnlineTool(client,ownerId,guard);
 return true;
}
export async function payV3OnlineBill({client,ownerId,snapshot,billId,due,refresh,guard,cryptoProvider=globalThis.crypto}){
 await verifyV3OnlineTool(client,ownerId,guard);
 const plans=validateBills(snapshot.legacy.settingsRow?.recurring_bills??[]);
 const bill=checkBillPaymentEligibility(plans,billId,due,snapshot.legacy.records,snapshot.asOfDate);
 const result=await createBillPaymentExpense(client,ownerId,bill,due,snapshot.asOfDate,cryptoProvider);
 try{
  const next=await refresh();
  if(next.ownerId!==ownerId||!next.legacy.records.some(r=>String(r.id)===String(result.record.id)))throw Error("Payment not confirmed in full snapshot");
  const current=validateBills(next.legacy.settingsRow?.recurring_bills??[]);
  if(!same(plans,current))throw Error("Bill plan changed after payment");
  const paid=withBillOccurrence(current,billId,due,{status:"paid",recordId:String(result.record.id)});
  await saveV3OnlineSetting({client,ownerId,snapshot:next,column:"recurring_bills",value:paid,baseline:JSON.stringify(current),guard});
  return {completed:true,recordSaved:true,recordId:String(result.record.id)};
 }catch(e){return {completed:false,recordSaved:true,error:e.message,recordId:String(result.record.id)};}
}
export async function reconcileV3OnlineTransfers({client,ownerId,snapshot,plan,refresh,guard,cryptoProvider=globalThis.crypto}){
 const actual=Object.fromEntries(plan.rows.map(r=>[r.method,r.actual]));
 const validated=planReconciliationTransfers(deriveV3ReportContext(snapshot).model.accounts,actual);
 if(!same(validated,plan)||!plan.transfers.length)throw Error("Reconciliation changed; recheck actual balances");
 let count=0,current=snapshot;
 const expected=new Map(plan.rows.map(r=>[r.method,Math.round(r.ledger*100)]));
 try{
  for(let i=0;i<plan.transfers.length;i++){
   await verifyV3OnlineTool(client,ownerId,guard);
   if(current.ownerId!==ownerId||current.asOfDate!==snapshot.asOfDate)throw Error("Account or date changed");
   const accounts=deriveV3ReportContext(current).model.accounts;
   if(accounts.length!==expected.size||accounts.some(a=>expected.get(a.method)!==Math.round(a.balance*100)))throw Error("Unified balances changed; no further transfers recorded");
   const answer=await writeReconciliationTransfer(client,ownerId,plan,snapshot.asOfDate,i,cryptoProvider);
   const x=plan.transfers[i],sen=Math.round(x.amount*100);
   expected.set(x.fromMethod,expected.get(x.fromMethod)-sen);expected.set(x.toMethod,expected.get(x.toMethod)+sen);
   current=await refresh();
   if(!current.legacy.transfers.some(t=>String(t.id)===String(answer.transfer.id)))throw Error("Transfer not found in verified snapshot");
   count++;
  }
  const accounts=deriveV3ReportContext(current).model.accounts;
  if(accounts.length!==expected.size||accounts.some(a=>expected.get(a.method)!==Math.round(a.balance*100)))throw Error("Balance changed during confirmation; review recorded transfers");
  return {completed:true,count};
 }catch(e){return {completed:false,count,error:e.message+"; confirmed transfers: "+count};}
}

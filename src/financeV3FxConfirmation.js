// Append-only actual debit confirmation. Only the selected estimated payment
// is adjusted. Past expense, funding, repayments and original reference remain immutable.
import {v3Uuid} from "./financeV3Contacts.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {deriveV3FxBill,verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {verifyV3HistoricalSplitActivity} from "./financeV3Activity.js";
const MAX=99999999999999;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
const cmp=(a,b)=>a<b?-1:a>b?1:0;
function checked(n){if(!Number.isSafeInteger(n)||Math.abs(n)>MAX)throw Error("FX adjustment precision exceeded");return n===0?0:n;}
export function validateV3FxConfirmation(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!exact(p,["ownerId","operationId","kind","confirmationId","splitId","paymentId","date","actualDebitMinor","feeMinor","feeIncluded","rule"])||p.ownerId!==ownerId||p.kind!=="fx.confirm")throw Error("Invalid FX confirmation");
 for(const k of ["operationId","confirmationId","splitId","paymentId"])v3Uuid(p[k],k);
 requireCalendarDate(p.date);
 if(checked(p.actualDebitMinor)<=0||checked(p.feeMinor)<0||typeof p.feeIncluded!=="boolean"||!p.rule)throw Error("Actual debit, fee and rule required");
 return structuredClone(p);
}
export function computeV3FxConfirmation(p,origin,asOfDate){
 const cmd=validateV3FxConfirmation(p,p.ownerId);
 if(!origin||origin.ownerId!==cmd.ownerId||origin.id!==cmd.splitId||cmd.date<origin.date||cmd.date>asOfDate)throw Error("FX confirmation outside owner/bill/date scope");
 const before=verifyV3FxSplitPayload(origin.payload);
 const old=before?.details.find(x=>x.paymentId===cmd.paymentId);
 if(!old||old.status!=="estimated")throw Error("Only an estimated payment can be confirmed");
 const fx=structuredClone(origin.payload.fx);
 fx.costs=fx.costs.map(c=>c.paymentId===cmd.paymentId?{paymentId:c.paymentId,status:"actual",actualDebitMinor:cmd.actualDebitMinor,feeMinor:cmd.feeMinor,feeIncluded:cmd.feeIncluded,rule:cmd.rule}:c);
 const after=deriveV3FxBill(fx,origin.payload.participantIds,origin.date),next=after.details.find(x=>x.paymentId===cmd.paymentId);
 const deltaShares=old.recognizedShares.map(r=>({participantId:r.participantId,minor:checked(next.recognizedShares.find(x=>x.participantId===r.participantId).minor-r.minor)})).sort((a,b)=>cmp(a.participantId,b.participantId));
 const personalExpenseMinor=deltaShares.find(x=>x.participantId==="self")?.minor??0;
 const merchantCostMinor=checked(next.recognizedMinor-old.recognizedMinor);
 const cashMinor=old.payerId==="self"?checked(-merchantCostMinor):0;
 const obligations=[];
 for(const r of deltaShares){
  if(!r.minor)continue;
  let contactId,direction;
  if(old.payerId==="self"&&r.participantId!=="self"){contactId=r.participantId;direction=r.minor>0?"receivable":"payable";}
  else if(old.payerId!=="self"&&r.participantId==="self"){contactId=old.payerId;direction=r.minor>0?"payable":"receivable";}
  else continue;
  obligations.push({contactId,direction,minor:Math.abs(r.minor)});
 }
 obligations.sort((a,b)=>cmp(a.contactId,b.contactId)||cmp(a.direction,b.direction));
 const recv=obligations.filter(x=>x.direction==="receivable").reduce((n,x)=>checked(n+x.minor),0),pay=obligations.filter(x=>x.direction==="payable").reduce((n,x)=>checked(n+x.minor),0);
 if(-cashMinor!==checked(personalExpenseMinor+recv-pay))throw Error("FX adjustment conservation failed");
 return {referenceMinor:old.referenceMinor,actualMinor:next.recognizedMinor,merchantCostMinor,personalExpenseMinor,cashMinor,method:old.methodId,payerId:old.payerId,deltaShares,obligations,receivableMinor:recv,payableMinor:pay};
}
// Validate a frozen command independently of an older confirmed snapshot date.
// This does not advance the snapshot or bypass the server actual-date guard.
export function v3FxIntentContext(snapshot,command){return {ownerId:snapshot.ownerId,splits:snapshot.splits,asOfDate:command.date>snapshot.asOfDate?command.date:snapshot.asOfDate};}
export function verifyV3FxConfirmationReceipt(p,r,{ownerId,splits,asOfDate}){
 const cmd=validateV3FxConfirmation(p,ownerId),computed=computeV3FxConfirmation(cmd,splits.find(s=>s.id===cmd.splitId),asOfDate);
 if(r?.status!=="committed"||r.ownerId!==ownerId||r.operationId!==cmd.operationId||r.confirmationId!==cmd.confirmationId||r.version!==1||canonical(r.payload)!==canonical(cmd)||canonical(r.computed)!==canonical(computed))throw Error("Unverified FX confirmation receipt");
 return {status:"committed",ownerId,operationId:cmd.operationId,confirmationId:cmd.confirmationId,version:1,payload:cmd,computed};
}
export function decodeV3FxConfirmation(row,ctx){
 if(row?.user_id!==ctx.ownerId||row.id!==row.payload?.confirmationId||row.operation_id!==row.payload?.operationId||row.split_id!==row.payload?.splitId||row.payment_id!==row.payload?.paymentId||row.confirmed_on!==row.payload?.date||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved FX confirmation identity");
 return verifyV3FxConfirmationReceipt(row.payload,{status:"committed",ownerId:ctx.ownerId,operationId:row.operation_id,confirmationId:row.id,version:Number(row.version),payload:row.payload,computed:row.computed},ctx);
}
export function verifyV3FxConfirmationHistory(rows,ctx){
 if(!Array.isArray(rows))throw Error("Complete FX confirmation history required");
 const ids=new Set(),ops=new Set(),payments=new Set();
 return rows.map(r=>{
  const verified=verifyV3FxConfirmationReceipt(r.payload,r,ctx),p=verified.payload,key=p.splitId+":"+p.paymentId;
  if(ids.has(p.confirmationId)||ops.has(p.operationId)||payments.has(key))throw Error("Duplicate FX confirmation");
  ids.add(p.confirmationId);ops.add(p.operationId);payments.add(key);return verified;
 });
}
export function buildV3FxConfirmation(draft,snapshot){
 if(snapshot?.authoritySchema!==1||snapshot.fxConfirmationAuthority!==1)throw Error("Complete FX confirmation snapshot required");
 const ctx={ownerId:snapshot.ownerId,splits:snapshot.splits,asOfDate:snapshot.asOfDate};
 const p=validateV3FxConfirmation({...draft,kind:"fx.confirm"},ctx.ownerId);
 if(snapshot.fxConfirmations.some(r=>r.payload.splitId===p.splitId&&r.payload.paymentId===p.paymentId))throw Error("Payment already confirmed");
 return {payload:p,computed:computeV3FxConfirmation(p,ctx.splits.find(s=>s.id===p.splitId),ctx.asOfDate)};
}
export function projectV3FxConfirmations(rows,{ownerId,asOfDate,splits,activities,associations}){
 const checked=verifyV3FxConfirmationHistory(rows,{ownerId,asOfDate,splits});
 const transactions=[],personalEntries=[],cashMovements=[],obligations=[];
 for(const r of checked){
  const p=r.payload,c=r.computed,origin=splits.find(s=>s.id===p.splitId),activityId=associations?.has(p.splitId)?associations.get(p.splitId).activityId:verifyV3HistoricalSplitActivity(origin.payload,{ownerId,activities});
  const source={sourceType:"fx-confirmation",sourceId:p.confirmationId,originalSplitId:p.splitId,ownerId,date:p.date,currency:"MYR",activityId};
  transactions.push({...source,key:"fx-confirmation:"+p.confirmationId,paymentId:p.paymentId,originalDate:origin.date,category:origin.payload.category,foreignCurrency:origin.payload.fx.currency,billMinor:c.merchantCostMinor,personalExpenseMinor:c.personalExpenseMinor,merchantPaidMinor:-c.cashMinor,method:c.method,payerId:c.payerId,referenceMinor:c.referenceMinor,actualMinor:c.actualMinor});
  // Expense is a correction to the original purchase date; cash difference
  // and new debt occur on explicit actual debit confirmation date.
  if(c.personalExpenseMinor)personalEntries.push({...source,date:origin.date,key:"fx-confirmation:"+p.confirmationId+":expense",kind:"expense",minor:c.personalExpenseMinor,category:origin.payload.category,note:"",foreignCurrency:origin.payload.fx.currency});
  if(c.cashMinor)cashMovements.push({...source,key:"fx-confirmation:"+p.confirmationId+":cash",kind:"fx-payment-adjustment",method:c.method,minor:c.cashMinor});
  for(const d of c.obligations)obligations.push({...source,key:"fx-confirmation:"+p.confirmationId+":debt:"+d.contactId+":"+d.direction,contactId:d.contactId,direction:d.direction,originalMinor:d.minor,outstandingMinor:d.minor,associationVersion:associations?.get(p.splitId)?.version??1,dueDate:null});
 }
 return {transactions,personalEntries,cashMovements,obligations,confirmed:checked};
}
export async function submitV3FxConfirmationTest(client,{target,ownerId,command,snapshot}){
 const p=validateV3FxConfirmation(command,ownerId),ctx=v3FxIntentContext(snapshot,p);
 async function verify(){if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("FX confirmation is TEST only");const {data,error}=await client.auth.getUser();if(error)throw error;if(data?.user?.id!==ownerId)throw Error("FX confirmation owner not authenticated");}
 await verify();const {data,error}=await client.rpc("finance_v3_confirm_fx",{p_payload:p});if(error)throw error;
 const receipt=verifyV3FxConfirmationReceipt(p,data,ctx);await verify();return receipt;
}

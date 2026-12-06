import {activeV3Splits} from "./financeV3SplitChange.js";
// Append-only merchant refund. No previous bill or settlement is rewritten.
// A refund may create an explicit opposite-direction obligation. Net display
// is not a settlement: the owner can subsequently offset the two debt entries.
import {v3Uuid} from "./financeV3Contacts.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {V3_FX_DIGITS,verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {previewV3Split} from "./financeV3SplitCore.js";
import {verifyV3HistoricalSplitActivity} from "./financeV3Activity.js";
import {parseV3DraftMinor} from "./financeV3SplitDraft.js";
import {projectV3Wallet} from "./financeV3Wallet.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
const MAX=99999999999999,fields=["ownerId","operationId","kind","refundId","splitId","expectedVersion","date","currency","originalMinor","totalMinor","recipientId","method","shares","note"];
const exact=(x,ks)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
const same=(a,b)=>canonical(a)===canonical(b);
const id=x=>x==="self"?x:v3Uuid(x,"participant ID");
const minor=(n,zero=false)=>{if(!Number.isSafeInteger(n)||n<(zero?0:1)||n>MAX)throw Error("Invalid refund amount");return n;};
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n)||Math.abs(n)>MAX)throw Error("Refund precision exceeded");return n===0?0:n;};
const sum=xs=>xs.reduce(add,0);
const cmp=(a,b)=>a<b?-1:a>b?1:0;
export function validateV3RefundCommand(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!(exact(p,fields)||exact(p,[...fields,"fx"])||exact(p,[...fields,"fx","walletFunding"]))||p.ownerId!==ownerId||p.kind!=="refund.create"||p.currency!=="MYR"||(!p.fx&&p.originalMinor!==p.totalMinor)||!Number.isSafeInteger(p.expectedVersion)||p.expectedVersion<0||p.expectedVersion>=MAX||typeof p.note!=="string"||[...p.note].length>1000)throw Error("Invalid refund command");
 for(const k of ["operationId","refundId","splitId"])v3Uuid(p[k],k);
 requireCalendarDate(p.date);minor(p.totalMinor);id(p.recipientId);
 if(Object.hasOwn(p,"walletFunding")&&(!exact(p.walletFunding,["expectedVersion"])||!Number.isSafeInteger(p.walletFunding.expectedVersion)||p.walletFunding.expectedVersion<0||p.walletFunding.expectedVersion>=MAX||p.refundId===p.operationId||p.recipientId!=="self"||!p.fx||p.method!=="WALLET:"+p.fx.currency))throw Error("Invalid wallet refund funding");
 if(p.recipientId==="self"){if(typeof p.method!=="string"||!p.method||p.method!==p.method.trim()||[...p.method].length>120||/[\u0000-\u001f\u007f]/u.test(p.method))throw Error("Actual refund account required");}
 else if(p.method!==null)throw Error("Friend refund does not enter owner account");
 if(!Array.isArray(p.shares)||!p.shares.length||p.shares.length>200)throw Error("Explicit refund shares required");
 const seen=new Set();
 for(const s of p.shares){if(!exact(s,["participantId","minor"])||seen.has(id(s.participantId)))throw Error("Duplicate refund bearer");seen.add(s.participantId);minor(s.minor);}
 if(sum(p.shares.map(s=>s.minor))!==p.totalMinor)throw Error("Refund shares do not equal actual refund");
 if(Object.hasOwn(p,"fx")){
  if(!exact(p.fx,["currency","originalShares"])||!Object.hasOwn(V3_FX_DIGITS,p.fx.currency)||!Array.isArray(p.fx.originalShares)||p.fx.originalShares.length!==p.shares.length)throw Error("Complete foreign refund evidence required");
  const names=new Set();for(const a of p.fx.originalShares){if(!exact(a,["participantId","minor"])||!seen.has(a.participantId)||names.has(a.participantId))throw Error("Foreign refund shares must match MYR bearers");names.add(a.participantId);minor(a.minor);}
  if(sum(p.fx.originalShares.map(a=>a.minor))!==minor(p.originalMinor))throw Error("Foreign refund original total mismatch");
 }
 return structuredClone(p);
}
export function computeV3Refund(p){
 const cmd=validateV3RefundCommand(p,p.ownerId),selfMinor=cmd.shares.find(s=>s.participantId==="self")?.minor??0;
 const cashMinor=cmd.recipientId==="self"?cmd.totalMinor:0;
 const obligations=cmd.recipientId==="self"?cmd.shares.filter(s=>s.participantId!=="self").map(s=>({contactId:s.participantId,direction:"payable",minor:s.minor})):selfMinor?[{contactId:cmd.recipientId,direction:"receivable",minor:selfMinor}]:[];
 obligations.sort((a,b)=>cmp(a.contactId,b.contactId)||cmp(a.direction,b.direction));
 const receivableMinor=sum(obligations.filter(x=>x.direction==="receivable").map(x=>x.minor)),payableMinor=sum(obligations.filter(x=>x.direction==="payable").map(x=>x.minor));
 if(-cashMinor!==add(-selfMinor,add(receivableMinor,-payableMinor)))throw Error("Refund conservation failed");
 return {personalExpenseMinor:-selfMinor||0,cashMinor,receivableMinor,payableMinor,obligations};
}
export function v3RefundCapacity(origin,prior=[],fxConfirmations=[],asOfDate){
 const fx=verifyV3FxSplitPayload(origin.payload),limits=previewV3Split(origin.payload).allocations.map(a=>({...a}));
 if(fx){
  const confirmations=fxConfirmations.filter(c=>c.payload.splitId===origin.id);
  for(const detail of fx.details.filter(d=>d.status==="estimated")){const c=confirmations.find(c=>c.payload.paymentId===detail.paymentId);if(!c||c.payload.date>asOfDate)throw Error("Confirm every estimated FX payment before refund");for(const a of c.computed.deltaShares){const x=limits.find(x=>x.participantId===a.participantId);if(!x)throw Error("Unknown FX adjustment bearer");x.minor=add(x.minor,a.minor);}}
 }
 return limits.map(a=>({...a,remaining:a.minor-prior.reduce((n,r)=>add(n,r.payload.shares.find(x=>x.participantId===a.participantId)?.minor??0),0),...(fx?{foreignRemaining:(fx.original.allocations.find(x=>x.participantId===a.participantId)?.minor??0)-prior.reduce((n,r)=>add(n,r.payload.fx?.originalShares.find(x=>x.participantId===a.participantId)?.minor??0),0)}:{})}));
}
function verifyAgainstBill(p,origin,prior,asOfDate,fxConfirmations){
 if(!origin||origin.ownerId!==p.ownerId||origin.id!==p.splitId||origin.payload.currency!=="MYR"||Boolean(origin.payload.fx)!==Boolean(p.fx)||p.date<origin.date||p.date>asOfDate||!origin.payload.participantIds.includes(p.recipientId))throw Error("Refund outside original bill or actual date scope");
 if(p.fx&&p.fx.currency!==origin.payload.fx.currency)throw Error("Refund currency must match original bill");
 const limits=new Map(v3RefundCapacity(origin,prior,fxConfirmations,p.date).map(a=>[a.participantId,a]));
 for(const s of p.shares){const cap=limits.get(s.participantId);if(!cap||s.minor>cap.remaining)throw Error("Refund exceeds original participant share");if(p.fx&&p.fx.originalShares.find(a=>a.participantId===s.participantId).minor>cap.foreignRemaining)throw Error("Refund exceeds original foreign participant share");}
 return computeV3Refund(p);
}
export function verifyV3RefundReceipt(p,r,ownerId){
 const cmd=validateV3RefundCommand(p,ownerId);
 if(r?.status!=="committed"||r.ownerId!==ownerId||r.operationId!==cmd.operationId||r.refundId!==cmd.refundId||r.version!==cmd.expectedVersion+1||!same(r.payload,cmd)||!same(r.computed,computeV3Refund(cmd)))throw Error("Unverified refund receipt");
 return {status:"committed",ownerId,operationId:cmd.operationId,refundId:cmd.refundId,version:r.version,payload:cmd,computed:structuredClone(r.computed)};
}
export function decodeV3RefundRow(row,ownerId){
 if(row?.user_id!==ownerId||row.id!==row.payload?.refundId||row.operation_id!==row.payload?.operationId||row.split_id!==row.payload?.splitId||row.refund_date!==row.payload?.date||typeof row.created_at!=="string"||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved refund");
 return verifyV3RefundReceipt(row.payload,{status:"committed",ownerId,operationId:row.operation_id,refundId:row.id,version:Number(row.version),payload:row.payload,computed:row.computed},ownerId);
}
export function verifyV3RefundHistory(refunds,{ownerId,asOfDate,splits,fxConfirmations=[]}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 if(!Array.isArray(refunds)||!Array.isArray(splits))throw Error("Complete refund history required");
 const bySplit=new Map(splits.map(s=>[s.id,s])),used=new Map(),versions=new Map(),ids=new Set(),ops=new Set();
 const ordered=refunds.map(r=>verifyV3RefundReceipt(r.payload,r,ownerId)).sort((a,b)=>cmp(a.payload.splitId,b.payload.splitId)||a.version-b.version);
 for(const r of ordered){
  const p=r.payload;
  if(ids.has(r.refundId)||ops.has(r.operationId)||r.version!==(versions.get(p.splitId)??0)+1)throw Error("Refund history missing or duplicated");
  const prior=used.get(p.splitId)??[];
  verifyAgainstBill(p,bySplit.get(p.splitId),prior,asOfDate,fxConfirmations);
  used.set(p.splitId,[...prior,r]);versions.set(p.splitId,r.version);ids.add(r.refundId);ops.add(r.operationId);
 }
 return ordered;
}
export function buildV3RefundCommand({snapshot,splitId,refundId,operationId,date,recipientId,method,shares,foreignShares,actualMyrAmount,walletReceipt=false,note=""}){
 if(snapshot?.authoritySchema!==1||snapshot.refundAuthority!==1)throw Error("Verified refund authority required");
 const ctx={ownerId:snapshot.ownerId,asOfDate:snapshot.asOfDate,splits:snapshot.splits,fxConfirmations:snapshot.fxConfirmations??[]},prior=verifyV3RefundHistory(snapshot.refunds,ctx).filter(r=>r.payload.splitId===splitId);
 const allocations=shares.map(s=>({participantId:s.participantId,minor:parseV3DraftMinor(s.amount,{allowZero:true})})).filter(s=>s.minor>0).sort((a,b)=>cmp(a.participantId,b.participantId));
 const totalMinor=sum(allocations.map(s=>s.minor));
 const origin=activeV3Splits(snapshot).find(s=>s.id===splitId);if(!origin)throw Error("Unknown original bill");
 const currency=origin.payload.fx?.currency;
 const originalShares=currency?foreignShares?.map(a=>({participantId:a.participantId,minor:parseV3DraftMinor(a.amount,{digits:V3_FX_DIGITS[currency],allowZero:true})})).filter(a=>a.minor>0).sort((a,b)=>cmp(a.participantId,b.participantId)):null;
 if(currency&&(!originalShares?.length||parseV3DraftMinor(actualMyrAmount,{allowZero:false})!==totalMinor))throw Error("Explicit actual converted MYR receipt must equal refund shares");
 let walletFunding=null;
 if(walletReceipt){
  if(!currency||recipientId!=="self"||snapshot.walletAuthority!==1||!Array.isArray(snapshot.walletEvents))throw Error("Complete foreign wallet refund authority required");
  const state=projectV3Wallet(snapshot.walletEvents,{ownerId:ctx.ownerId,asOfDate:ctx.asOfDate,activities:snapshot.legacy.activities}).wallets.find(w=>w.currency===currency);
  if(state?.lastDate>date)throw Error("Foreign wallet operations must follow chronological dates");
  walletFunding={expectedVersion:state?.version??0};
 }
 const command=validateV3RefundCommand({ownerId:ctx.ownerId,operationId,kind:"refund.create",refundId,splitId,expectedVersion:prior.length,date,currency:"MYR",originalMinor:currency?sum(originalShares.map(a=>a.minor)):totalMinor,totalMinor,...(currency?{fx:{currency,originalShares}}:{}),recipientId,method:walletFunding?"WALLET:"+currency:recipientId==="self"?method:null,shares:allocations,note,...(walletFunding?{walletFunding}:{})},ctx.ownerId);
 const r={status:"committed",ownerId:ctx.ownerId,operationId,refundId,version:prior.length+1,payload:command,computed:computeV3Refund(command)};
 verifyV3RefundHistory([...snapshot.refunds,r],ctx);
 return command;
}
export function projectV3Refunds(refunds,{ownerId,asOfDate,splits,activities,associations,fxConfirmations=[]}){
 const rows=verifyV3RefundHistory(refunds,{ownerId,asOfDate,splits,fxConfirmations}),origins=new Map(splits.map(s=>[s.id,s]));
 const transactions=[],personalEntries=[],cashMovements=[],obligations=[];
 for(const r of rows){
  const p=r.payload,c=r.computed,origin=origins.get(p.splitId),activityId=associations?.has(p.splitId)?associations.get(p.splitId).activityId:verifyV3HistoricalSplitActivity(origin.payload,{ownerId,activities});
  const source={sourceType:"refund",sourceId:r.refundId,ownerId,date:p.date,currency:"MYR",activityId,originalSplitId:p.splitId,foreignCurrency:p.fx?.currency??null};
  transactions.push({...source,key:"refund:"+r.refundId,category:origin.payload.category,note:p.note,billMinor:-p.totalMinor,foreignTotalMinor:p.fx?-p.originalMinor:null,personalExpenseMinor:c.personalExpenseMinor,merchantPaidMinor:-c.cashMinor,recipientId:p.recipientId,method:p.method,version:r.version,receivableMinor:c.receivableMinor,payableMinor:c.payableMinor});
  if(c.personalExpenseMinor)personalEntries.push({...source,key:"refund:"+r.refundId+":expense",kind:"expense",minor:c.personalExpenseMinor,category:origin.payload.category,note:p.note});
  if(c.cashMinor&&!p.walletFunding)cashMovements.push({...source,key:"refund:"+r.refundId+":cash",kind:"merchant-refund",minor:c.cashMinor,method:p.method});
  for(const d of c.obligations)obligations.push({...source,key:"refund:"+r.refundId+":debt:"+d.contactId+":"+d.direction,contactId:d.contactId,direction:d.direction,originalMinor:d.minor,outstandingMinor:d.minor,associationVersion:associations?.get(p.splitId)?.version??1,dueDate:null});
 }
 return {transactions,personalEntries,cashMovements,obligations};
}
export async function submitV3RefundTest(client,{target,ownerId,command}){
 const p=validateV3RefundCommand(command,ownerId);
 async function verify(){if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Refunds are TEST only");const {data,error}=await client.auth.getUser();if(error)throw error;if(data?.user?.id!==ownerId)throw Error("Refund owner not authenticated");}
 await verify();const {data,error}=await client.rpc("finance_v3_create_refund",{p_payload:p});if(error)throw error;
 const receipt=verifyV3RefundReceipt(p,data,ownerId);await verify();return receipt;
}

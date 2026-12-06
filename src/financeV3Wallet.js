// Independent foreign cash book-cost authority. MYR account movements and
// foreign nominal balances are distinct. Never apply a reference rate to balances.
import {acquireV3ForeignCash,disposeV3ForeignCash} from "./financeV3FxCost.js";
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {v3Uuid} from "./financeV3Contacts.js";
import {freezeV3SplitActivity,validateV3SplitActivityFields,verifyV3HistoricalSplitActivity} from "./financeV3Activity.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
const MAX=99999999999999;
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const text=(v,max)=>typeof v==="string"&&v.length>0&&v.trim()===v&&[...v].length<=max&&!/[\u0000-\u001f\u007f]/u.test(v);
const money=(n,min=0)=>Number.isSafeInteger(n)&&n>=min&&n<=MAX;
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canonical).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonical(v[k])).join(",")+"}";
const same=(a,b)=>canonical(a)===canonical(b);
const sum=xs=>xs.reduce((n,x)=>{const v=n+x;if(!Number.isSafeInteger(v))throw Error("Wallet total exceeds precision");return v;},0);
export function validateV3WalletCommand(p,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!exact(p,["ownerId","operationId","kind","currency","expectedVersion","date","foreignMinor","myrMinor","method","category","note","activityMode","activityId","activityVersion"])||p.ownerId!==ownerId||!["wallet.acquire","wallet.spend","wallet.exchange-back","wallet.refund","wallet.debt-in","wallet.debt-out"].includes(p.kind)||!Object.hasOwn(V3_FX_DIGITS,p.currency)||!money(p.expectedVersion)||p.expectedVersion>=MAX||!money(p.foreignMinor,1)||typeof p.note!=="string"||[...p.note].length>1000)throw Error("Invalid foreign cash command");
 v3Uuid(p.operationId,"operation ID");requireCalendarDate(p.date);validateV3SplitActivityFields(p);
 if(p.kind!=="wallet.spend"&&(p.activityMode!=="exclude"||p.activityId!==null))throw Error("Exchange cannot be associated as expense");
 if(p.kind==="wallet.spend"){
  if(p.method!==null||p.myrMinor!==null||!text(p.category,120))throw Error("Foreign cash spending needs expense category, not MYR debit");
 }else if(["wallet.debt-in","wallet.debt-out"].includes(p.kind)){if(p.category!==null||p.method!==null||!money(p.myrMinor,1)||!/^Linked debt: [0-9a-f-]{36}$/.test(p.note))throw Error("Invalid linked wallet debt");}
 else if(p.kind==="wallet.refund"){if(p.category!==null||p.method!==null||!money(p.myrMinor,1)||!/^Linked refund: [0-9a-f-]{36}$/.test(p.note))throw Error("Invalid linked foreign wallet refund");}
 else if(p.category!==null||!text(p.method,120)||!money(p.myrMinor,p.kind==="wallet.acquire"?1:0))throw Error("Exchange requires actual MYR account and amount, not expense category");
 return structuredClone(p);
}
const empty=currency=>({currency,foreignMinor:0,costMinor:0,version:0,lastDate:null});
export function computeV3WalletOperation(p,before,{ownerId,asOfDate}){
 const cmd=validateV3WalletCommand(p,ownerId);
 requireCalendarDate(asOfDate);
 if(!exact(before,["currency","foreignMinor","costMinor","version","lastDate"])||before.currency!==p.currency||!money(before.foreignMinor)||!money(before.costMinor)||!money(before.version)||before.version!==p.expectedVersion||before.foreignMinor===0&&before.costMinor!==0||before.version===0&&(before.lastDate!==null||before.foreignMinor!==0||before.costMinor!==0)||before.version>0&&!before.lastDate)throw Error("Foreign cash revision or opening balance conflict");
 if(before.lastDate)requireCalendarDate(before.lastDate);
 if(p.date>asOfDate||before.lastDate&&p.date<before.lastDate)throw Error("Foreign cash operations must follow actual chronological dates");
 const r=p.kind==="wallet.debt-out"?(()=>{if(p.foreignMinor>before.foreignMinor||p.myrMinor>before.costMinor)throw Error("Insufficient foreign cash");const state={currency:p.currency,foreignMinor:before.foreignMinor-p.foreignMinor,costMinor:before.costMinor-p.myrMinor};if(state.foreignMinor===0&&state.costMinor!==0)throw Error("Invalid linked debt book balance");return {state,bookCostReleasedMinor:p.myrMinor};})():["wallet.acquire","wallet.refund","wallet.debt-in"].includes(p.kind)?acquireV3ForeignCash(before,{foreignMinor:p.foreignMinor,myrCostMinor:p.myrMinor}):disposeV3ForeignCash(before,{foreignMinor:p.foreignMinor,myrReceivedMinor:p.myrMinor,kind:p.kind==="wallet.spend"?"spend":"exchange-back"});
 return {before:structuredClone(before),after:{...r.state,version:before.version+1,lastDate:p.date},myrCashDeltaMinor:["wallet.refund","wallet.debt-in","wallet.debt-out"].includes(p.kind)?0:r.myrCashDeltaMinor,bookCostReleasedMinor:r.bookCostReleasedMinor??0,personalExpenseMinor:r.personalExpenseMinor??0,realizedFxDeltaMinor:r.realizedFxDeltaMinor??0};
}
export function verifyV3WalletReceipt(p,r,ownerId){
 const cmd=validateV3WalletCommand(p,ownerId);
 if(r?.status!=="committed"||r.ownerId!==ownerId||r.operationId!==cmd.operationId||r.version!==cmd.expectedVersion+1||!same(r.payload,cmd)||!r.computed)throw Error("Unverified foreign cash receipt");
 const computed=computeV3WalletOperation(cmd,r.computed.before,{ownerId,asOfDate:cmd.date});
 if(!same(r.computed,computed))throw Error("Foreign cash receipt disagrees with weighted book cost");
 return {status:"committed",ownerId,operationId:cmd.operationId,version:r.version,payload:cmd,computed};
}
export function decodeV3WalletRow(row,ownerId){
 if(row?.user_id!==ownerId||row.id!==row.payload?.operationId||row.currency!==row.payload?.currency||row.event_date!==row.payload?.date||!Number.isFinite(Date.parse(row.created_at)))throw Error("Invalid saved foreign cash operation");
 return verifyV3WalletReceipt(row.payload,{status:"committed",ownerId,operationId:row.id,version:Number(row.version),payload:row.payload,computed:row.computed},ownerId);
}
export function projectV3Wallet(rows,{ownerId,asOfDate,activities=[]}){
 v3Uuid(ownerId,"owner ID");requireCalendarDate(asOfDate);
 if(!Array.isArray(rows))throw Error("Complete foreign cash authority required");
 const events=rows.map(r=>verifyV3WalletReceipt(r.payload,r,ownerId)).sort((a,b)=>a.payload.currency.localeCompare(b.payload.currency)||a.version-b.version);
 const states=new Map(),ids=new Set(),cashMovements=[],personalEntries=[];
 for(const e of events){
  const p=e.payload,prior=states.get(p.currency)??empty(p.currency);
  if(ids.has(e.operationId)||p.date>asOfDate||!same(prior,e.computed.before))throw Error("Foreign cash history missing, duplicated or regressed");
  ids.add(e.operationId);states.set(p.currency,e.computed.after);
  const source={sourceType:"wallet",sourceId:e.operationId,ownerId,date:p.date,activityId:verifyV3HistoricalSplitActivity(p,{ownerId,activities}),foreignCurrency:p.currency};
  if(e.computed.myrCashDeltaMinor)cashMovements.push({...source,key:"wallet:"+e.operationId+":cash",kind:p.kind,minor:e.computed.myrCashDeltaMinor,method:p.method});
  if(e.computed.personalExpenseMinor)personalEntries.push({...source,key:"wallet:"+e.operationId+":expense",currency:"MYR",kind:"expense",category:p.category,note:p.note,minor:e.computed.personalExpenseMinor,method:null});
 }
 const wallets=[...states.values()];
 const bookCostMinor=sum(wallets.map(w=>w.costMinor)),myrCashDeltaMinor=sum(cashMovements.map(m=>m.minor)),expenseMinor=sum(personalEntries.map(r=>r.minor)),realizedFxMinor=sum(events.map(e=>e.computed.realizedFxDeltaMinor));
 const linkedRefundBookMinor=sum(events.filter(e=>e.payload.kind==="wallet.refund").map(e=>e.payload.myrMinor));
 const linkedDebtBookMinor=sum(events.filter(e=>["wallet.debt-in","wallet.debt-out"].includes(e.payload.kind)).map(e=>e.payload.myrMinor*(e.payload.kind==="wallet.debt-in"?1:-1)));
 if(bookCostMinor+myrCashDeltaMinor!==realizedFxMinor-expenseMinor+linkedRefundBookMinor+linkedDebtBookMinor)throw Error("Foreign cash conservation failure");
 return {events,wallets,bookCostMinor,myrCashDeltaMinor,expenseMinor,realizedFxMinor,cashMovements,personalEntries,linkedRefundBookMinor,linkedDebtBookMinor};
}
export function buildV3WalletCommand(draft,snapshot){
 if(snapshot?.walletAuthority!==1||snapshot.ownerId!==draft.ownerId)throw Error("Complete confirmed foreign cash snapshot required");
 const projected=projectV3Wallet(snapshot.walletEvents,{ownerId:snapshot.ownerId,asOfDate:snapshot.asOfDate,activities:snapshot.legacy.activities});
 const before=projected.wallets.find(w=>w.currency===draft.currency)??empty(draft.currency);
 const {activitySelection,...input}=draft;
 const association=freezeV3SplitActivity({ownerId:snapshot.ownerId,activities:snapshot.legacy.activities,selection:draft.kind==="wallet.spend"?activitySelection:{mode:"exclude"}});
 const payload=validateV3WalletCommand({...input,...association,expectedVersion:before.version},snapshot.ownerId);
 return {payload,computed:computeV3WalletOperation(payload,before,{ownerId:snapshot.ownerId,asOfDate:snapshot.asOfDate})};
}
export async function submitV3WalletTest(client,{target,ownerId,command}){
 const p=validateV3WalletCommand(command,ownerId);
 async function verify(){if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Foreign cash operations are TEST only");const {data,error}=await client.auth.getUser();if(error)throw error;if(data?.user?.id!==ownerId)throw Error("Foreign cash owner mismatch");}
 await verify();const {data,error}=await client.rpc("finance_v3_apply_wallet",{p_payload:p});if(error)throw error;const receipt=verifyV3WalletReceipt(p,data,ownerId);await verify();return receipt;
}

// Atomic split wallet spend is a physical asset debit, not a second expense.
export function reconcileV3WalletSplitFunding(wallet,splits,refunds=[],debts=[]){
 const linked=new Set();let linkedBookMinor=0;
 const byId=new Map(wallet.events.map(e=>[e.operationId,e]));
 for(const s of splits){
  const p=s.payload,w=p.walletFunding;if(!w)continue;
  const e=byId.get(w.paymentId),pay=p.fx?.payments.find(x=>x.id===w.paymentId),cost=p.payments.find(x=>x.id===w.paymentId);
  if(!e||!pay||!cost||linked.has(e.operationId)||e.operationId===s.operationId||e.ownerId!==s.ownerId||e.payload.kind!=="wallet.spend"||e.payload.expectedVersion!==w.expectedVersion||e.payload.currency!==p.fx.currency||e.payload.foreignMinor!==pay.minor||e.payload.date!==p.date||e.payload.category!==p.category||e.payload.note!=="Linked split: "+s.id||e.payload.activityMode!=="exclude"||e.computed.bookCostReleasedMinor!==cost.minor||e.computed.personalExpenseMinor!==cost.minor)throw Error("Missing or mismatched atomic split wallet funding");
  linked.add(e.operationId);linkedBookMinor+=cost.minor;if(!Number.isSafeInteger(linkedBookMinor))throw Error("Linked wallet total exceeds precision");
 }
 const refundIds=new Set();
 for(const r of refunds){
  const p=r.payload,w=p.walletFunding;if(!w)continue;
  const e=byId.get(r.refundId);
  if(!e||refundIds.has(e.operationId)||linked.has(e.operationId)||e.ownerId!==r.ownerId||e.payload.kind!=="wallet.refund"||e.payload.expectedVersion!==w.expectedVersion||e.payload.currency!==p.fx.currency||e.payload.foreignMinor!==p.originalMinor||e.payload.myrMinor!==p.totalMinor||e.payload.date!==p.date||e.payload.note!=="Linked refund: "+r.refundId||e.payload.activityMode!=="exclude")throw Error("Missing or mismatched atomic wallet refund");
  refundIds.add(e.operationId);
 }
 if(wallet.events.some(e=>e.payload.kind==="wallet.refund"&&!refundIds.has(e.operationId)))throw Error("Missing linked refund authority");
 const debtIds=new Set(),debtMap=new Map(debts.map(e=>[e.id,e]));
 for(const d of debts){
  if(!d.walletFunding)continue;
  const original=d.kind==="reverse"?debtMap.get(d.reversesEventId):d;
  const n=original?.native,e=byId.get(d.id);
  const qty=n?.foreignMinor??n?.allocations?.reduce((s,a)=>s+a.foreignMinor,0);
  if(!e||!n||!original.walletFunding||debtIds.has(e.operationId)||e.ownerId!==d.ownerId||e.payload.kind!==(d.cashMinor>0?"wallet.debt-in":"wallet.debt-out")||e.payload.expectedVersion!==d.walletFunding.expectedVersion||e.payload.currency!==n.currency||e.payload.foreignMinor!==qty||e.payload.myrMinor!==Math.abs(d.cashMinor)||e.payload.date!==d.date||e.payload.note!=="Linked debt: "+d.id)throw Error("Missing or mismatched atomic wallet debt");
  if(d.kind==="reverse"){const prev=byId.get(original.id);if(!prev||e.version!==prev.version+1||e.computed.after.foreignMinor!==prev.computed.before.foreignMinor||e.computed.after.costMinor!==prev.computed.before.costMinor)throw Error("Wallet reversal must restore latest movement");}
  else if(d.cashMinor<0&&disposeV3ForeignCash(e.computed.before,{foreignMinor:qty,kind:"spend"}).bookCostReleasedMinor!==e.payload.myrMinor)throw Error("Wallet debt weighted cost mismatch");
  debtIds.add(e.operationId);
 }
 if(wallet.events.some(e=>["wallet.debt-in","wallet.debt-out"].includes(e.payload.kind)&&!debtIds.has(e.operationId)))throw Error("Missing linked debt authority");
 return {...wallet,linkedDebtIds:[...debtIds],linkedRefundIds:[...refundIds],linkedSplitPaymentIds:[...linked],linkedBookMinor,personalEntries:wallet.personalEntries.filter(e=>!linked.has(e.sourceId)),expenseMinor:wallet.expenseMinor-linkedBookMinor};
}

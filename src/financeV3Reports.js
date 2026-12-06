// Unified, read-only V3 reporting. Source identities never become legacy Record IDs.
import {buildV3ReadModel,summarizeV3PersonalEntries} from "./financeV3ReadModel.js";
import {projectV3Splits} from "./financeV3LedgerProjection.js";
import {previewV3Split} from "./financeV3SplitCore.js";
import {V3_FX_DIGITS,verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {requireCalendarDate} from "./financeCalendar.js";
import {cents} from "./financeStage1Analytics.js";
import {openingTotal} from "./financeOpeningBalance.js";
import {claimCashMovements} from "./financeClaims.js";
import {v3Uuid} from "./financeV3Contacts.js";
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n))throw Error("Report exceeds integer precision");return n===0?0:n;};
const sum=(rows,fn)=>rows.reduce((n,r)=>add(n,fn(r)),0);
const compare=(a,b)=>a<b?-1:a>b?1:0;
export const v3Money=n=>{if(!Number.isSafeInteger(n))throw Error("Invalid report amount");return "RM "+(n/100).toFixed(2);};
export function hasV3FinancialAuthority(snapshot){
 if(snapshot?.authoritySchema!==1||!Array.isArray(snapshot.splits)||!Array.isArray(snapshot.debtEvents)||!Array.isArray(snapshot.legacy?.activities)||!Array.isArray(snapshot.activityOperations))throw Error("Complete V3 authority required");
 // Legacy readers cannot show planned Activity or additional V3 financial data.
 return (snapshot.walletEvents?.length??0)>0||(snapshot.refunds?.length??0)>0||snapshot.splits.length>0||snapshot.debtEvents.length>0||snapshot.activityOperations.length>0||snapshot.legacy.activities.some(a=>a.status==="planned"||a.plannedMonth!==null&&a.plannedMonth!==undefined);
}
const baseMethods=["TNG","CASH","BANK","GRAB PAY"];
// Matches existing App balance aliases. No rewrite of original stored keys.
export function v3AccountMethod(value){
 const raw=String(value??"").trim(),upper=raw.toUpperCase();
 if(["BANK","BANK IN","ONLINE BANK IN","DEBIT CARD"].includes(upper))return "BANK";
 return baseMethods.includes(upper)?upper:raw;
}
export function deriveV3ReportContext(snapshot){
 if(snapshot?.authoritySchema!==1)throw Error("Verified atomic V3 snapshot required");
 const ownerId=v3Uuid(snapshot.ownerId,"owner ID"),asOfDate=requireCalendarDate(snapshot.asOfDate),legacy=snapshot.legacy;
 const settings=legacy.settingsRow??{},options=settings.custom_options??{};
 const methods=[...new Set([...baseMethods,...(options.expenseMethods??[]),...(options.incomeMethods??[])].map(v3AccountMethod).filter(Boolean))];
 const model=buildV3ReadModel({snapshot,ownerId,asOfDate,accountMethods:methods,openingBalances:settings.opening_balances??{},normalizeMethod:v3AccountMethod,readRevisions:{}});
 const projection=projectV3Splits(snapshot.splits,{ownerId,asOfDate,activities:legacy.activities,refunds:snapshot.refunds??[],fxConfirmations:snapshot.fxConfirmations??[],splitMoves:snapshot.splitMoves??[],debtEvents:snapshot.debtEvents,splitChanges:snapshot.splitChanges??[],debtStates:snapshot.debtStates??[],receipts:snapshot.receipts??[]});
 const cash=[];
 for(const r of legacy.records.filter(r=>r.date<=asOfDate)){
  const amount=cents(r.amount);
  cash.push({key:"record:"+r.id+":cash",sourceType:"record",sourceId:String(r.id),date:r.date,method:v3AccountMethod(r.method),minor:r.type==="income"?amount:-amount,kind:r.type});
 }
 for(const r of legacy.transfers.filter(r=>r.date<=asOfDate)){
  const amount=cents(r.amount);
  for(const [leg,method,minor] of [["out",r.fromMethod,-amount],["in",r.toMethod,amount]])cash.push({key:"transfer:"+r.id+":"+leg,sourceType:"transfer",sourceId:String(r.id),date:r.date,method:v3AccountMethod(method),minor,kind:"transfer-"+leg});
 }
 for(const r of claimCashMovements(legacy.claims,legacy.repayments).filter(r=>r.date<=asOfDate))cash.push({key:r.id,sourceType:"claim",sourceId:r.id,date:r.date,method:v3AccountMethod(r.method),minor:r.sen,kind:r.kind});
 for(const r of [...projection.cashMovements,...model.debt.cashMovements,...model.wallet.cashMovements])cash.push({...r,method:v3AccountMethod(r.method)});
 if(new Set(cash.map(x=>x.key)).size!==cash.length||cash.some(x=>!x.method||!Number.isSafeInteger(x.minor)))throw Error("Invalid or duplicate cash movement");
 const openingMinor=cents(openingTotal(settings.opening_balances??{}));
 if(add(openingMinor,sum(cash,x=>x.minor))!==model.totalBalanceMinor)throw Error("Cash history disagrees with accounts");
 const names=new Map((snapshot.contacts??[]).map(c=>[c.id,c.name]));
 return {snapshot,model,projection,cash:cash.sort((a,b)=>compare(a.date,b.date)||compare(a.key,b.key)),openingMinor,names};
}
function range(ctx,{first,last}){
 requireCalendarDate(first);requireCalendarDate(last);
 if(first>last||last>ctx.model.asOfDate)throw Error("Invalid confirmed report range");
 return r=>r.date>=first&&r.date<=last;
}
export function buildV3PeriodReport(ctx,{first,last}){
 const inRange=range(ctx,{first,last}),entries=ctx.model.personalEntries.filter(inRange),movements=ctx.cash.filter(inRange);
 const personal=summarizeV3PersonalEntries(ctx.model.personalEntries,{ownerId:ctx.model.ownerId,first,last});
 const days=new Map();
 function day(d){if(!days.has(d))days.set(d,{date:d,incomeMinor:0,expenseMinor:0,cashMinor:0});return days.get(d);}
 for(const e of entries){const r=day(e.date),k=e.kind==="income"?"incomeMinor":"expenseMinor";r[k]=add(r[k],e.minor);}
 for(const e of movements){const r=day(e.date);r.cashMinor=add(r.cashMinor,e.minor);}
 const before=add(ctx.openingMinor,sum(ctx.cash.filter(r=>r.date<first),r=>r.minor));
 let running=before;
 const daily=[...days.values()].sort((a,b)=>compare(a.date,b.date)).map(r=>({...r,balanceMinor:running=add(running,r.cashMinor)}));
 const end=add(before,sum(movements,r=>r.minor));
 return {first,last,personal,entries,movements,daily,openingMinor:before,closingMinor:end,cashDeltaMinor:end-before,settlementFxGainMinor:sum((ctx.model.debt.fxAdjustments??[]).filter(inRange),r=>r.gainMinor),walletFxGainMinor:sum(ctx.model.wallet.events.filter(e=>inRange(e.payload)),e=>e.computed.realizedFxDeltaMinor)};
}
export function buildV3ActivityReport(ctx,activityId){
 v3Uuid(activityId,"Activity ID");
 const a=ctx.snapshot.legacy.activities.find(x=>x.id===activityId&&x.userId===ctx.model.ownerId);
 if(!a)throw Error("Unknown owner Activity");
 const entries=ctx.model.personalEntries.filter(e=>e.activityId===activityId&&e.kind==="expense");
 const adjustments=entries.filter(e=>e.sourceType==="settlement-adjustment");
 const adjustmentExpenseMinor=sum(adjustments,e=>e.minor);
 const splitTransactions=ctx.model.splitTransactions.filter(r=>r.activityId===activityId);
 const refundTransactions=(ctx.model.refundTransactions??[]).filter(r=>r.activityId===activityId);
 const fxConfirmationTransactions=(ctx.model.fxConfirmationTransactions??[]).filter(r=>r.activityId===activityId);
 const ordinary=entries.filter(r=>r.sourceType==="record"||r.sourceType==="wallet");
 const obligations=ctx.model.debt.obligations.filter(r=>r.activityId===activityId);
 const first=entries.reduce((d,e)=>e.date<d?e.date:d,ctx.model.asOfDate);
 const personal=summarizeV3PersonalEntries(entries,{ownerId:ctx.model.ownerId,first,last:ctx.model.asOfDate});
 const ordinaryMinor=sum(ordinary,r=>r.minor);
 const billMinor=add(ordinaryMinor,sum([...splitTransactions,...refundTransactions,...fxConfirmationTransactions],r=>r.billMinor));
 const merchantPaidMinor=add(ordinaryMinor,sum([...splitTransactions,...refundTransactions,...fxConfirmationTransactions],r=>r.merchantPaidMinor));
 const receivableMinor=sum(obligations.filter(d=>d.direction==="receivable"),d=>d.outstandingMinor);
 const payableMinor=sum(obligations.filter(d=>d.direction==="payable"),d=>d.outstandingMinor);
 const budgetMinor=a.budget===null?null:cents(a.budget);
 const currencies=new Map();
 for(const r of ordinary){const code=r.foreignCurrency??"MYR";currencies.set(code,add(currencies.get(code)??0,r.minor));}
 for(const r of [...splitTransactions,...refundTransactions,...fxConfirmationTransactions]){const code=r.foreignCurrency??"MYR";currencies.set(code,add(currencies.get(code)??0,r.personalExpenseMinor));}
 return {activity:a,personal,entries,splitTransactions,refundTransactions,fxConfirmationTransactions,obligations,billMinor,merchantPaidMinor,otherShareMinor:billMinor-personal.expenseMinor+adjustmentExpenseMinor,adjustmentExpenseMinor,
  receivableMinor,payableMinor,netDebtMinor:receivableMinor-payableMinor,budgetMinor,remainingMinor:budgetMinor===null?null:budgetMinor-personal.expenseMinor,
  currencies:[...currencies].map(([currency,personalMinor])=>({currency,personalMinor}))};
}
// Contact report is intentionally NOT a full split payload: no names/IDs of
// other friends, no private notes/accounts, no salary/opening balance/other debts.
// Date range filters originating obligations; settlement history is through
// snapshot as-of date, even when the actual repayment happens later.
export function buildV3ContactSettlementReport(ctx,{contactId,first,last,activityId}){
 v3Uuid(contactId,"Contact ID");const name=ctx.names.get(contactId);
 if(!name)throw Error("Unknown owner contact");
 if(activityId!==undefined&&activityId!==null){
  v3Uuid(activityId,"Activity ID");
  if(!ctx.snapshot.legacy.activities.some(a=>a.id===activityId&&a.userId===ctx.model.ownerId))throw Error("Unknown owner Activity");
 }
 const inRange=range(ctx,{first,last});
 const selected=ctx.model.debt.obligations.filter(d=>d.contactId===contactId&&inRange(d)&&(activityId===undefined||d.activityId===activityId));
 const selectedKeys=new Set(selected.map(d=>d.key));
 const splitMap=new Map(ctx.snapshot.splits.map(r=>[r.id,r]));
 const rows=selected.map(d=>{
  if(d.sourceType==="overpayment"){
   const event=ctx.model.debt.history.find(e=>e.id===d.sourceId&&e.contactId===contactId);
   if(!event?.excess)throw Error("Missing original excess settlement");
   return {key:d.key,date:d.date,activity:ctx.snapshot.legacy.activities.find(x=>x.id===d.activityId)?.title??"",category:event.excess.disposition==="credit"?"预付款":"待退还超额款",sourceType:d.sourceType,billMinor:0,contactShareMinor:0,direction:d.direction,originalMinor:d.originalMinor,repaidMinor:d.cancelled?0:d.originalMinor-d.outstandingMinor,outstandingMinor:d.outstandingMinor,currency:d.currency,disposition:event.excess.disposition,cancelled:!!d.cancelled};
  }
  if(d.sourceType==="fx-confirmation"){
   const c=ctx.snapshot.fxConfirmations?.find(x=>x.confirmationId===d.sourceId),s=splitMap.get(c?.payload.splitId);
   if(!c||!s)throw Error("Missing FX confirmation authority");
   return {key:d.key,date:d.date,activity:ctx.snapshot.legacy.activities.find(x=>x.id===d.activityId)?.title??"",category:s.payload.category,sourceType:d.sourceType,billMinor:c.computed.merchantCostMinor,contactShareMinor:c.computed.deltaShares.find(x=>x.participantId===contactId)?.minor??0,direction:d.direction,originalMinor:d.originalMinor,repaidMinor:d.originalMinor-d.outstandingMinor,outstandingMinor:d.outstandingMinor,currency:d.currency,...(d.native?{native:d.native}:{}),fxCurrency:s.payload.fx.currency,fxStatus:"actual-adjustment"};
  }
  const refund=d.sourceType==="refund"?ctx.snapshot.refunds?.find(r=>r.refundId===d.sourceId):null;
  const split=splitMap.get(refund?.payload.splitId??d.sourceId);
  if(!split)throw Error("Missing original bill");
  const a=ctx.snapshot.legacy.activities.find(x=>x.id===d.activityId);
  const allocation=(refund?refund.payload.shares:previewV3Split(split.payload).allocations).find(x=>x.participantId===contactId);
  const originalFx=verifyV3FxSplitPayload(split.payload),effective=ctx.model.splitTransactions.find(r=>r.sourceId===split.id);
  const fxFields=originalFx?{fxCurrency:split.payload.fx.currency,fxOriginalBill:(refund?-refund.payload.originalMinor:split.payload.fx.totalMinor)/10**V3_FX_DIGITS[split.payload.fx.currency],fxContactShare:(refund?-(refund.payload.fx.originalShares.find(x=>x.participantId===contactId)?.minor??0):(originalFx.original.allocations.find(x=>x.participantId===contactId)?.minor??0))/10**V3_FX_DIGITS[split.payload.fx.currency],fxRate:refund?"":split.payload.fx.rate,fxRateDate:refund?"":split.payload.fx.rateDate,fxStatus:refund?"actual-refund":effective?.estimated?"estimated":"actual"}:{};
  return {key:d.key,date:d.date,activity:a?.title??"",category:split.payload.category,sourceType:d.sourceType,billMinor:refund?-refund.payload.totalMinor:split.payload.totalMinor,...fxFields,
   contactShareMinor:refund?-(allocation?.minor??0):allocation?.minor??0,direction:d.direction,originalMinor:d.originalMinor,repaidMinor:d.originalMinor-d.outstandingMinor,outstandingMinor:d.outstandingMinor,currency:d.currency,...(d.native?{native:d.native}:{})};
 });
 const settlements=[];
 for(const e of ctx.model.debt.history){
  if(e.contactId!==contactId)continue;
  for(const a of e.allocations.filter(x=>selectedKeys.has(x.debtKey))){
   const origin=selected.find(d=>d.key===a.debtKey);
   settlements.push({date:e.date,kind:e.kind,direction:origin.direction,amountMinor:e.kind==="denominate"?0:e.kind==="reverse"?-a.minor:a.minor,originalDate:origin.date,activity:ctx.snapshot.legacy.activities.find(x=>x.id===origin.activityId)?.title??""});
  }
 }
 const excesses=[];
 // Include only explicitly selected excess scope, never expose payment accounts.
 for(const e of ctx.model.debt.history){
  if(e.contactId!==contactId)continue;
  const origin=e.kind==="reverse"?ctx.model.debt.history.find(x=>x.id===e.reversesEventId):e;
  if(!origin?.excess||!inRange(origin)||(activityId!==undefined&&origin.excess.activityId!==activityId))continue;
  excesses.push({date:e.date,kind:e.kind,direction:origin.direction,disposition:origin.excess.disposition,amountMinor:e.kind==="reverse"?-origin.excess.minor:origin.excess.minor,activity:ctx.snapshot.legacy.activities.find(x=>x.id===origin.excess.activityId)?.title??""});
 }
 const receivableMinor=sum(rows.filter(r=>r.direction==="receivable"),r=>r.outstandingMinor),payableMinor=sum(rows.filter(r=>r.direction==="payable"),r=>r.outstandingMinor);
 const fxScoped=(ctx.model.debt.fxAdjustments??[]).filter(e=>e.contactId===contactId&&e.allocations.some(a=>rows.some(r=>r.key===a.debtKey)));
 const partialFxEvents=fxScoped.filter(e=>!e.allocations.every(a=>rows.some(r=>r.key===a.debtKey))).length;
 const fxSettlements=fxScoped.filter(e=>e.allocations.every(a=>rows.some(r=>r.key===a.debtKey))).map(({date,kind,currency,foreignMinor,rate,principalMinor,actualMyrMinor,gainMinor,direction,receiveBookMinor,payBookMinor,walletBookMinor})=>({date,kind,currency,foreignMinor,rate,principalMinor,actualMyrMinor,gainMinor,direction,...(walletBookMinor!==undefined?{walletBookMinor}:{}),...(receiveBookMinor!==undefined?{receiveBookMinor,payBookMinor}:{})}));
 return {kind:"contact",contactName:name,first,last,asOfDate:ctx.model.asOfDate,rows:rows.sort((a,b)=>compare(a.date,b.date)||compare(a.key,b.key)),settlements,excesses,fxSettlements,partialFxEvents,receivableMinor,payableMinor,netMinor:receivableMinor-payableMinor};
}
export function v3CsvText(rows){
 if(!Array.isArray(rows)||rows.some(r=>!Array.isArray(r)))throw Error("Invalid report table");
 return rows.map(row=>row.map(value=>{
  if(value===null||value===undefined)return '""';
  let s=String(value);
  // Spreadsheet formula injection defense for user-provided strings only.
  if(typeof value==="string"&&/^[\s\uFEFF]*[=+\-@]/u.test(s))s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
 }).join(",")).join("\r\n");
}
export function v3ContactReportTable(report,{zh=false}={}){
 const t=(cn,en)=>zh?cn:en;
 if(report?.kind!=="contact")throw Error("Contact report required");
 return [
  [t("联系人结算报告","Contact settlement report"),report.contactName],
  [t("原始消费范围","Original expense range"),report.first,report.last],
  [t("结算截至","Settlements through"),report.asOfDate],
  [t("应收（MYR账面）","Receivable (MYR book)"),report.receivableMinor/100,t("应付（MYR账面）","Payable (MYR book)"),report.payableMinor/100,t("账面净差（非抵消）","Book difference (not offset)"),report.netMinor/100],[],
  [t("日期","Date"),t("活动","Activity"),t("分类","Category"),t("账单／退款 MYR","Bill / refund MYR"),t("联系人份额 MYR","Contact share MYR"),t("方向","Direction"),t("原债务 MYR","Original MYR"),t("已偿还 MYR","Repaid MYR"),t("剩余 MYR","Outstanding MYR"),t("状态","Status"),t("原币","Original currency"),t("原币账单","Original bill"),t("联系人原币份额","Contact original share"),t("参考汇率","Reference rate"),t("汇率日期","Rate date"),t("外币成本状态","FX status"),t("约定债务币种","Debt denomination"),t("原币本金","Nominal principal"),t("剩余原币本金","Nominal outstanding"),t("约定日期","Agreement date")],
  ...report.rows.map(r=>[r.date,r.activity,r.category,r.billMinor/100,r.contactShareMinor/100,r.direction==="receivable"?t("应收","Receivable"):t("应付","Payable"),r.originalMinor/100,r.repaidMinor/100,r.outstandingMinor/100,r.cancelled?t("已撤销","Reversed"):"",r.fxCurrency??"",r.fxOriginalBill??"",r.fxContactShare??"",r.fxRate??"",r.fxRateDate??"",r.fxStatus??"",r.native?.currency??"",r.native?r.native.originalMinor/10**V3_FX_DIGITS[r.native.currency]:"",r.native?r.native.outstandingMinor/10**V3_FX_DIGITS[r.native.currency]:"",r.native?.agreedOn??""]),[],
  [t("结算日期","Settlement date"),t("操作","Operation"),t("方向","Direction"),t("金额 MYR","Amount MYR"),t("原始消费日期","Original date"),t("活动","Activity")],
  ...report.settlements.map(r=>[r.date,r.kind,r.direction,r.amountMinor/100,r.originalDate,r.activity]),[],
  [t("超额结算日期","Excess settlement date"),t("操作","Operation"),t("方向","Direction"),t("处理方式","Disposition"),t("超额 MYR","Excess MYR"),t("活动","Activity")],
  ...(report.excesses??[]).map(r=>[r.date,r.kind,r.direction,r.disposition,r.amountMinor/100,r.activity]),[],
  [t("跨币种结算日期","FX settlement date"),t("操作","Operation"),t("方向","Direction"),t("原币","Currency"),t("原币金额","Foreign amount"),t("约定汇率","Agreed rate"),t("账面本金释放合计 MYR","Gross book principal released MYR"),t("实际收付款 MYR","Actual MYR"),t("汇兑损益 MYR","FX gain/loss MYR"),t("应收本金释放 MYR","Receivable book released MYR"),t("应付本金释放 MYR","Payable book released MYR"),t("钱包账面变化 MYR","Wallet book change MYR")],
  ...(report.fxSettlements??[]).map(r=>[r.date,r.kind,r.direction,r.currency,r.foreignMinor/10**V3_FX_DIGITS[r.currency],r.rate,r.principalMinor/100,r.actualMyrMinor/100,r.gainMinor/100,r.receiveBookMinor===undefined?"":r.receiveBookMinor/100,r.payBookMinor===undefined?"":r.payBookMinor/100,r.walletBookMinor===undefined?"":r.walletBookMinor/100]),...(report.partialFxEvents?[[t("部分跨范围结算仅列本金分配，不展示范围外原币及现金金额。","Partly out-of-scope FX settlements show principal allocations only; full foreign and cash amounts are withheld."),report.partialFxEvents]]:[])
 ];
}

// Report scope never changes the natural-month or full Activity budget.
export function v3PersonalReportTable(ctx,{first,last,zh=false}){
 const t=(cn,en)=>zh?cn:en,period=buildV3PeriodReport(ctx,{first,last});
 return [[t("个人收支报告","Personal income and expense report")],
  [t("日期范围","Date range"),first,last],[t("数据截至","Data through"),ctx.model.asOfDate],[t("外币成本状态","FX cost status"),ctx.model.hasEstimatedFx?t("含暂估成本","Includes estimated costs"):t("无待确认外币成本","No estimated FX cost")],
  [t("收入 MYR","Income MYR"),period.personal.incomeMinor/100,t("个人消费 MYR","Personal expense MYR"),period.personal.expenseMinor/100],[t("独立结算汇兑损益 MYR","Separate settlement FX gain/loss MYR"),period.settlementFxGainMinor/100],[t("外币现金兑换损益 MYR","Foreign cash exchange gain/loss MYR"),period.walletFxGainMinor/100],[],
  [t("日期","Date"),t("来源","Source"),t("类型","Kind"),t("分类","Category"),t("个人金额 MYR","Personal amount MYR"),t("原币","Original currency"),t("成本状态","Cost status")],
  ...period.entries.map(r=>[r.date,r.sourceType,r.kind,r.category,r.minor/100,r.foreignCurrency??"",r.estimated?"estimated":r.sourceType==="fx-confirmation"?"actual-adjustment":r.sourceType==="wallet"?"book-cost":""]),[],[t("外币现金操作","Foreign cash operations"),t("日期","Date"),t("币种","Currency"),t("原币金额","Original amount"),t("MYR 现金变化","MYR cash change"),t("剩余账面成本 MYR","Remaining book cost MYR"),t("汇兑损益 MYR","FX gain/loss MYR")],...ctx.model.wallet.events.filter(e=>e.payload.date>=first&&e.payload.date<=last).map(e=>[ctx.model.wallet.linkedSplitPaymentIds?.includes(e.operationId)?"wallet.split-payment":e.payload.kind,e.payload.date,e.payload.currency,e.payload.foreignMinor/10**V3_FX_DIGITS[e.payload.currency],e.computed.myrCashDeltaMinor/100,e.computed.after.costMinor/100,e.computed.realizedFxDeltaMinor/100])];
}
export function v3ActivityReportTable(ctx,{activityId,first,last,zh=false}){
 const t=(cn,en)=>zh?cn:en,inRange=range(ctx,{first,last}),all=buildV3ActivityReport(ctx,activityId);
 const entries=all.entries.filter(inRange),splitTransactions=all.splitTransactions.filter(inRange),refundTransactions=all.refundTransactions.filter(inRange),fxConfirmationTransactions=all.fxConfirmationTransactions.filter(r=>inRange({date:r.originalDate})),ordinary=entries.filter(e=>e.sourceType==="record"||e.sourceType==="wallet");
 const obligations=all.obligations.filter(inRange),keys=new Set(obligations.map(d=>d.key)),debtByKey=new Map(obligations.map(d=>[d.key,d]));
 const personalMinor=sum(entries,r=>r.minor),ordinaryMinor=sum(ordinary,r=>r.minor),adjustmentMinor=sum(entries.filter(r=>r.sourceType==="settlement-adjustment"),r=>r.minor);
 const billMinor=add(ordinaryMinor,sum([...splitTransactions,...refundTransactions,...fxConfirmationTransactions],r=>r.billMinor));
 const merchantMinor=add(ordinaryMinor,sum([...splitTransactions,...refundTransactions,...fxConfirmationTransactions],r=>r.merchantPaidMinor));
 const recv=sum(obligations.filter(d=>d.direction==="receivable"),d=>d.outstandingMinor),pay=sum(obligations.filter(d=>d.direction==="payable"),d=>d.outstandingMinor);
 const fxScoped=(ctx.model.debt.fxAdjustments??[]).filter(e=>e.allocations.some(a=>keys.has(a.debtKey)));
 const fxEvents=fxScoped.filter(e=>e.allocations.every(a=>keys.has(a.debtKey)));
 const settlements=[];
 for(const e of ctx.model.debt.history)for(const a of e.allocations.filter(x=>keys.has(x.debtKey))){
  const d=debtByKey.get(a.debtKey);
  settlements.push([e.date,ctx.names.get(d.contactId)??"",e.kind,d.direction,(e.kind==="denominate"?0:e.kind==="reverse"?-a.minor:a.minor)/100,d.date]);
 }
 return [[t("活动结算报告","Activity settlement report"),all.activity.title],
  [t("原始消费范围","Original expense range"),first,last],[t("结算截至","Settlements through"),ctx.model.asOfDate],
  [t("期间个人消费 MYR","Period personal expense MYR"),personalMinor/100,t("相关账单 MYR","Related recorded bills MYR"),billMinor/100],
  [t("本人商家付款 MYR","Owner merchant payments MYR"),merchantMinor/100,t("其他参与者份额 MYR","Other recorded shares MYR"),(billMinor-personalMinor+adjustmentMinor)/100],
  [t("该范围应收 MYR","Receivable MYR"),recv/100,t("该范围应付 MYR","Payable MYR"),pay/100],[],
  [t("全活动个人预算 MYR","Full Activity personal budget MYR"),all.budgetMinor===null?"":all.budgetMinor/100,t("全活动剩余预算 MYR","Full Activity budget remaining MYR"),all.remainingMinor===null?"":all.remainingMinor/100],[],
  [t("日期","Date"),t("分类","Category"),t("来源","Source"),t("账单 MYR","Bill MYR"),t("个人消费 MYR","Personal expense MYR"),t("本人商家付款 MYR","Owner merchant MYR"),t("原币","Original currency"),t("原币账单","Original bill"),t("成本状态","Cost status")],
  ...ordinary.map(r=>{const w=r.sourceType==="wallet"?ctx.model.wallet.events.find(e=>e.operationId===r.sourceId):null;return [r.date,r.category,r.sourceType,r.minor/100,r.minor/100,r.minor/100,r.foreignCurrency??"",w?w.payload.foreignMinor/10**V3_FX_DIGITS[w.payload.currency]:"",w?"book-cost":""]; }),
  ...[...splitTransactions,...refundTransactions,...fxConfirmationTransactions].map(r=>[r.date,r.category,r.sourceType,r.billMinor/100,r.personalExpenseMinor/100,r.merchantPaidMinor/100,r.foreignCurrency??"",r.foreignTotalMinor==null?"":r.foreignTotalMinor/10**V3_FX_DIGITS[r.foreignCurrency],r.estimated?"estimated":r.sourceType==="fx-confirmation"?"actual-adjustment":""]),...entries.filter(e=>e.sourceType==="settlement-adjustment").map(e=>[e.date,e.category,e.sourceType,0,e.minor/100,0]),[],
  [t("联系人","Contact"),t("消费日期","Original date"),t("方向","Direction"),t("原债务 MYR账面","Original MYR book"),t("已偿还 MYR账面","Repaid MYR book"),t("剩余 MYR账面","Outstanding MYR book"),t("约定币种","Denomination"),t("原币本金","Nominal principal"),t("剩余原币本金","Nominal outstanding")],
  ...obligations.map(d=>[ctx.names.get(d.contactId)??"",d.date,d.direction,d.originalMinor/100,(d.cancelled?0:d.originalMinor-d.outstandingMinor)/100,d.outstandingMinor/100,d.native?.currency??"",d.native?d.native.originalMinor/10**V3_FX_DIGITS[d.native.currency]:"",d.native?d.native.outstandingMinor/10**V3_FX_DIGITS[d.native.currency]:""]),[],
  [t("结算日期","Settlement date"),t("联系人","Contact"),t("操作","Operation"),t("方向","Direction"),t("金额 MYR","Amount MYR"),t("原始消费日期","Original date")],...settlements,[],
  [t("跨币种结算日期","FX settlement date"),t("联系人","Contact"),t("操作","Operation"),t("原币","Currency"),t("原币金额","Foreign amount"),t("约定汇率","Agreed rate"),t("账面本金释放合计 MYR","Gross book principal released MYR"),t("实际收付款 MYR","Actual MYR"),t("汇兑损益 MYR","FX gain/loss MYR"),t("应收本金释放 MYR","Receivable book released MYR"),t("应付本金释放 MYR","Payable book released MYR"),t("钱包账面变化 MYR","Wallet book change MYR")],
  ...fxEvents.map(r=>[r.date,ctx.names.get(r.contactId)??"",r.kind,r.currency,r.foreignMinor/10**V3_FX_DIGITS[r.currency],r.rate,r.principalMinor/100,r.actualMyrMinor/100,r.gainMinor/100,r.receiveBookMinor===undefined?"":r.receiveBookMinor/100,r.payBookMinor===undefined?"":r.payBookMinor/100,r.walletBookMinor===undefined?"":r.walletBookMinor/100]),...(fxScoped.length!==fxEvents.length?[[t("部分跨范围结算的完整金额已隐藏。","Full amounts of partly out-of-scope FX settlements withheld."),fxScoped.length-fxEvents.length]]:[])];
}

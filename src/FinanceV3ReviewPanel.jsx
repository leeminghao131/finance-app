import React,{useEffect,useMemo,useRef,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {deriveV3ReportContext,buildV3PeriodReport,buildV3ActivityReport,buildV3ContactSettlementReport,v3ContactReportTable,v3PersonalReportTable,v3ActivityReportTable,v3Money} from "./financeV3Reports.js";
import {searchV3Contacts} from "./financeV3Contacts.js";
import {previewV3Split} from "./financeV3SplitCore.js";
import {V3_FX_DIGITS,verifyV3FxSplitPayload} from "./financeV3FxSplit.js";
import {draftMinorText} from "./financeV3SplitDraft.js";
const FinanceV3ReceiptPanel=React.lazy(()=>import("./FinanceV3ReceiptPanel.jsx"));
const FinanceV3AnalyticsPanel=React.lazy(()=>import("./FinanceV3AnalyticsPanel.jsx"));
const FinanceV3PeriodCharts=React.lazy(()=>import("./FinanceV3AnalyticsPanel.jsx").then(m=>({default:m.FinanceV3PeriodCharts})));
const FinanceV3TransactionSearch=React.lazy(()=>import("./FinanceV3TransactionSearch.jsx"));
const card="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800 disabled:opacity-40";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
function Amount({name,n}){return <div className="min-w-0 rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-600">{name}</p><p className="break-all text-lg font-bold text-slate-900">{n===null?"—":v3Money(n)}</p></div>;}
function Rows({headers,rows}){return <div className="max-w-full overflow-x-auto"><table className="w-full border-collapse text-left text-sm"><thead><tr>{headers.map((h,i)=><th key={i} className="border-b px-2 py-2 text-xs text-slate-500">{h}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j} className="border-b border-slate-100 px-2 py-2 align-top break-words" data-i18n-ignore>{v}</td>)}</tr>)}</tbody></table></div>;}
export default function FinanceV3ReviewPanel({snapshot,onCreateContact,onChangeContact,disabled=false,initialTab="overview",selectedDebtKey=null,debtOpenRequest=0,guarded=false,ownerIsCurrent=()=>false,onChangeDebtState,receiptActions,balanceLimit=1500,onSettingsSubmit,settingsDisabled=true}){
 const {language}=useFinanceLanguage(),zh=language==="zh",t=(cn,en)=>zh?cn:en;
 const [tab,setTab]=useState(initialTab),[from,setFrom]=useState(snapshot.asOfDate.slice(0,7)+"-01"),[to,setTo]=useState(snapshot.asOfDate);
 const [search,setSearch]=useState(""),[showArchived,setShowArchived]=useState(false),[name,setName]=useState(""),[editId,setEditId]=useState(null),[editName,setEditName]=useState("");
 const [activityId,setActivityId]=useState(""),[contactId,setContactId]=useState(""),[debtFilter,setDebtFilter]=useState("open"),[detail,setDetail]=useState(null),[report,setReport]=useState(null),[reportKind,setReportKind]=useState("contact"),[reportActivity,setReportActivity]=useState("");
 const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [dueDrafts,setDueDrafts]=useState({});
 useEffect(()=>{if(debtOpenRequest){setTab("debts");setDebtFilter("open");}},[debtOpenRequest]);
 useEffect(()=>setDueDrafts({}),[snapshot]);
 const snapshotRef=useRef(snapshot);snapshotRef.current=snapshot;
 const reportRows=report?.snapshot===snapshot&&report.zh===zh?report.rows:null;
 const result=useMemo(()=>{try{return {ctx:deriveV3ReportContext(snapshot)};}catch(e){return {error:e.message};}},[snapshot]);
 if(result.error)return <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-900">{t("财务核对失败，已隐藏金额：","Financial verification failed; amounts withheld: ")}{result.error}</p>;
 const ctx=result.ctx,m=ctx.model,activities=snapshot.legacy.activities;
 const label=id=>id==="self"?t("我","Me"):ctx.names.get(id)||t("未知联系人","Unknown contact");
 let period=null,periodError="";
 try{period=buildV3PeriodReport(ctx,{first:from,last:to});}catch(e){periodError=e.message;}
 const selectedActivity=activityId&&activities.some(a=>a.id===activityId)?buildV3ActivityReport(ctx,activityId):null;
 const visibleContacts=searchV3Contacts(snapshot.contacts,snapshot.ownerId,search,{includeArchived:showArchived});
 const notificationByKey=new Map(m.notifications.map(n=>[n.id.slice(5),n]));
 const debts=m.debt.obligations.filter(d=>debtFilter==="all"||(debtFilter==="unread"&&notificationByKey.get(d.key)?.unread)||(debtFilter==="open"&&d.outstandingMinor>0)||(debtFilter==="closed"&&d.outstandingMinor===0)||(debtFilter==="receivable"&&d.outstandingMinor>0&&d.direction==="receivable")||(debtFilter==="payable"&&d.outstandingMinor>0&&d.direction==="payable")||(debtFilter==="overdue"&&d.outstandingMinor>0&&d.dueDate&&d.dueDate<m.asOfDate));
 function changeRange(set,value){set(value);setReport(null);}
 async function contactAction(fn){
  if(disabled||busy||!fn||!ownerIsCurrent())return;
  setBusy(true);setMessage("");
  try{await fn();setMessage(t("已保存并重新核对。","Saved and refreshed."));setName("");setEditId(null);}
  catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 async function changeDebtState(debtKey,patch){
  if(!onChangeDebtState||disabled||busy||!ownerIsCurrent())return;
  setBusy(true);setMessage("");
  try{await onChangeDebtState(debtKey,patch);setMessage(t("提醒已更新，债务金额不变。","Reminder updated; debt amount unchanged."));}catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 function generate(){
  try{const rows=reportKind==="personal"?v3PersonalReportTable(ctx,{first:from,last:to,zh}):reportKind==="activity"?v3ActivityReportTable(ctx,{activityId:reportActivity,first:from,last:to,zh}):v3ContactReportTable(buildV3ContactSettlementReport(ctx,{contactId,first:from,last:to}),{zh});setReport({snapshot,zh,rows,kind:reportKind});setMessage("");}catch(e){setReport(null);setMessage(e.message);}
 }
 async function exportReport(format){
  if(!reportRows||busy||disabled||!ownerIsCurrent())return;
  const guard=()=>ownerIsCurrent()&&snapshotRef.current===snapshot;
  setBusy(true);setMessage("");
  try{const f=await import("./financeV3ReportExport.js"),n="MH_"+report.kind+"_Report_"+m.asOfDate;
   if(!guard())throw Error("Snapshot changed before export");
   await ({csv:f.downloadV3Csv,xlsx:f.downloadV3Excel,png:f.downloadV3Images,pdf:f.downloadV3Pdf}[format])(reportRows,n,guard);
   setMessage(t("已发起本地文件下载。","Local file download initiated."));
  }catch(e){setMessage(e.message);}finally{setBusy(false);}
 }
 return <div className="space-y-4 text-slate-900">
  {guarded&&<div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{t("内部保护模式：已存在 V3 权威资料。旧版统计和写入入口暂时隐藏，以免遗漏分账、债务或 Planned Activity。此界面不是完整验收版。","Internal protection mode: V3 authorities exist. Legacy totals and writers are withheld to prevent omission of splits, debts or Planned Activities. This is not the acceptance build.")}</div>}
  <div className="flex flex-wrap gap-2" role="group" aria-label={t("V3 财务视图","V3 finance views")}>{[
   ["overview",t("总览","Overview")],["analytics",t("预算与分析","Budgets and analytics")],["search",t("交易查询","Search")],["records",t("交易明细","Transactions")],["activities",t("活动","Activities")],["debts",t("债务中心","Debt Center")],["contacts",t("联系人","Contacts")],["reports",t("结算报告","Reports")],...(snapshot.receiptAuthority===1?[["receipts",t("收据","Receipts")]]:[])
  ].map(([k,v])=><button type="button" key={k} className={btn+(tab===k?" ring-2 ring-blue-500":"")} aria-pressed={tab===k} onClick={()=>{setTab(k);setMessage("");}}>{v}</button>)}</div>
  <p className="text-xs text-slate-500">{t("已核对云端快照日期：","Confirmed snapshot date: ")}{m.asOfDate}</p>
  {m.hasEstimatedFx&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><b>{t("含待确认外币成本","Includes estimated FX costs")}</b><p>{t("个人消费、欠款、预算和预测可能因实际扣款确认而改变。以下余额为暂估账面余额，并非银行核实余额。","Personal expense, debts, budgets and forecasts may change after actual debit confirmation. Balances below are provisional ledger balances, not verified bank balances.")}</p><p>{t("本人暂估付款","Estimated owner debits")} {v3Money(m.estimatedOwnerMinor)}</p></div>}
  {["overview","records","reports","search"].includes(tab)&&<div className="grid grid-cols-2 gap-2">
   <label className="text-xs">{t("起始日期","From")}<input type="date" className={input} value={from} max={m.asOfDate} onChange={e=>changeRange(setFrom,e.target.value)}/></label>
   <label className="text-xs">{t("结束日期","To")}<input type="date" className={input} value={to} max={m.asOfDate} onChange={e=>changeRange(setTo,e.target.value)}/></label>
  </div>}
  {periodError&&["overview","records","reports","search"].includes(tab)&&<p role="alert" className="text-sm text-red-700">{periodError}</p>}
  {tab==="overview"&&<>
   <div className={card}><h3 className="font-bold">{t("截至今日 · 全账户","Through today · all accounts")}</h3>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Amount name={m.hasEstimatedFx?t("暂估账户余额","Provisional account balance"):t("MYR 账户余额","MYR account balance")} n={m.totalBalanceMinor}/>{m.wallet.wallets.length>0&&<><Amount name={t("外币现金账面成本","Foreign cash book cost")} n={m.wallet.bookCostMinor}/><Amount name={t("现金资产总额（账面成本）","Total cash assets at book cost")} n={m.totalAssetBookMinor}/><Amount name={t("外币兑换损益","Foreign cash exchange gain/loss")} n={m.wallet.realizedFxMinor}/></>}<Amount name={t("个人收入","Personal income")} n={m.personal.incomeMinor}/><Amount name={t("个人消费","Personal expense")} n={m.personal.expenseMinor}/><Amount name={t("未结应收（MYR账面）","Receivable (MYR book)")} n={m.debtSummary.receivableMinor}/><Amount name={t("未结应付（MYR账面）","Payable (MYR book)")} n={m.debtSummary.payableMinor}/><Amount name={t("分账结算现金净流量","Settlement net cash")} n={m.settlementCashMinor}/><Amount name={t("独立结算汇兑损益","Settlement FX gain/loss")} n={m.settlementFxGainMinor}/></div>
    {m.wallet.wallets.length>0&&<Rows headers={[t("币种","Currency"),t("原币余额","Foreign balance"),t("账面成本 MYR","Book cost MYR")]} rows={m.wallet.wallets.map(w=>[w.currency,draftMinorText(w.foreignMinor,V3_FX_DIGITS[w.currency]),v3Money(w.costMinor)])}/>}
    <Rows headers={[t("账户","Account"),t("余额","Balance"),t("暂估付款","Estimated debit"),t("分账商家付款","Split merchant out"),t("商家退款","Merchant refund"),t("结算收款","Settlement in"),t("结算付款","Settlement out")]} rows={m.accounts.map(a=>[a.method,v3Money(Math.round(a.balance*100)),v3Money(a.estimatedOwnerMinor??0),v3Money(Math.round((a.splitMerchantOut??0)*100)),v3Money(Math.round((a.merchantRefundIn??0)*100)),v3Money(Math.round((a.settlementIn??0)*100)),v3Money(Math.round((a.settlementOut??0)*100))])}/>
   </div>
   {period&&<div className={card}><h3 className="font-bold">{t("指定期间","Selected period")}</h3><div className="grid grid-cols-2 gap-2"><Amount name={t("个人收入","Personal income")} n={period.personal.incomeMinor}/><Amount name={t("个人消费","Personal expense")} n={period.personal.expenseMinor}/><Amount name={m.hasEstimatedFx?t("账面现金变化","Ledger cash change"):t("期间真实现金变化","Actual cash change")} n={period.cashDeltaMinor}/><Amount name={t("期末余额","Closing balance")} n={period.closingMinor}/><Amount name={t("期间结算汇兑损益","Period settlement FX gain/loss")} n={period.settlementFxGainMinor}/></div>
    <h4 className="font-semibold">{t("个人消费分类","Personal spending categories")}</h4><Rows headers={[t("分类","Category"),t("金额","Amount")]} rows={period.personal.categories.map(r=>[r.category,v3Money(r.minor)])}/>
    <h4 className="font-semibold">{t("每日财务变化","Daily financial changes")}</h4><Rows headers={[t("日期","Date"),t("收入","Income"),t("消费","Expense"),t("真实现金变化","Cash change"),t("余额","Balance")]} rows={period.daily.map(r=>[r.date,v3Money(r.incomeMinor),v3Money(r.expenseMinor),v3Money(r.cashMinor),v3Money(r.balanceMinor)])}/></div>}
  </>}
  {tab==="overview"&&period&&<React.Suspense fallback={<p role="status">Loading...</p>}><FinanceV3PeriodCharts ctx={ctx} period={period} balanceLimit={balanceLimit}/></React.Suspense>}
  {tab==="analytics"&&<React.Suspense fallback={<p role="status">Loading...</p>}><FinanceV3AnalyticsPanel ctx={ctx} onSettingsSubmit={onSettingsSubmit} settingsDisabled={settingsDisabled}/></React.Suspense>}
  {tab==="search"&&period&&<React.Suspense fallback={<p role="status">Loading...</p>}><FinanceV3TransactionSearch ctx={ctx} first={from} last={to} onRangeChange={(a,b)=>{setFrom(a);setTo(b);}} onSettingsSubmit={onSettingsSubmit} settingsDisabled={settingsDisabled} onSelect={r=>{setTab("records");setDetail(r.sourceType==="split"?r.sourceId:null);}}/></React.Suspense>}
  {tab==="records"&&period&&<div className={card}>
   {(m.refundTransactions??[]).filter(r=>r.date>=from&&r.date<=to).length>0&&<><h3 className="font-bold">{t("商家退款","Merchant refunds")}</h3><Rows headers={[t("日期","Date"),t("分类","Category"),t("退款账单","Bill refund"),t("个人消费变化","Personal expense change"),t("本人现金退款","Owner cash refund")]} rows={m.refundTransactions.filter(r=>r.date>=from&&r.date<=to).map(r=>[r.date,r.category,v3Money(-r.billMinor),v3Money(r.personalExpenseMinor),v3Money(-r.merchantPaidMinor)])}/></>}
   {(m.fxConfirmationTransactions??[]).filter(r=>r.date>=from&&r.date<=to||r.originalDate>=from&&r.originalDate<=to).length>0&&<><h3 className="font-bold">{t("外币实际成本调整","Actual FX cost adjustments")}</h3><Rows headers={[t("原消费日期","Original date"),t("确认日期","Confirmation date"),t("分类","Category"),t("个人消费变化","Expense correction"),t("本人现金变化","Owner cash change")]} rows={m.fxConfirmationTransactions.filter(r=>r.date>=from&&r.date<=to||r.originalDate>=from&&r.originalDate<=to).map(r=>[r.originalDate,r.date,r.category,v3Money(r.personalExpenseMinor),v3Money(-r.merchantPaidMinor)])}/></>}
   {m.wallet.events.some(e=>e.payload.date>=from&&e.payload.date<=to)&&<><h3 className="font-bold">{t("外币现金历史","Foreign cash history")}</h3><Rows headers={[t("日期","Date"),t("操作","Operation"),t("原币金额","Foreign amount"),t("MYR 变化","MYR change"),t("消费成本","Expense cost")]} rows={m.wallet.events.filter(e=>e.payload.date>=from&&e.payload.date<=to).map(e=>[e.payload.date,m.wallet.linkedSplitPaymentIds?.includes(e.operationId)?t("分账钱包付款","Split wallet payment"):e.payload.kind,e.payload.currency+" "+draftMinorText(e.payload.foreignMinor,V3_FX_DIGITS[e.payload.currency]),v3Money(e.computed.myrCashDeltaMinor),v3Money(m.wallet.linkedSplitPaymentIds?.includes(e.operationId)?0:e.computed.personalExpenseMinor)])}/></>}
   <h3 className="font-bold">{t("普通交易","Ordinary transactions")}</h3><Rows headers={[t("日期","Date"),t("类型","Type"),t("分类","Category"),t("账户","Method"),t("金额","Amount")]} rows={period.entries.filter(r=>r.sourceType==="record").map(r=>[r.date,r.kind,r.category,r.method,v3Money(r.minor)])}/>
   <h3 className="font-bold">{t("分账交易（包括零个人消费）","Split transactions, including zero personal share")}</h3>
   {m.splitTransactions.filter(r=>r.date>=from&&r.date<=to).map(r=><div key={r.key} className="rounded-xl border p-3"><button type="button" className="w-full text-left" onClick={()=>setDetail(detail===r.sourceId?null:r.sourceId)} aria-expanded={detail===r.sourceId}><div className="flex flex-wrap justify-between"><b data-i18n-ignore>{r.category} · {r.date}</b><b>{v3Money(r.personalExpenseMinor+(m.fxConfirmationTransactions??[]).filter(c=>c.originalSplitId===r.sourceId).reduce((n,c)=>n+c.personalExpenseMinor,0))}</b></div><p className="text-xs text-slate-500">{r.foreignCurrency?`${r.foreignCurrency} ${draftMinorText(r.foreignTotalMinor,V3_FX_DIGITS[r.foreignCurrency])} · `:""}{t("原入账 MYR","Initial MYR")} {v3Money(r.billMinor)} · {t("本人原入账付款","Initial owner payment")} {v3Money(r.merchantPaidMinor)} {r.estimated&&<b className="text-amber-800">{t("待确认","Estimated")}</b>}</p></button>
    {detail===r.sourceId&&(()=>{const s=snapshot.splits.find(x=>x.id===r.sourceId),p=s.payload,a=previewV3Split(p);return <div className="mt-3 space-y-2">
     <p data-i18n-ignore className="text-sm">{p.note}</p>{p.fx&&<div className="space-y-2 rounded-xl bg-slate-50 p-2"><p>{p.fx.currency} {draftMinorText(p.fx.totalMinor,V3_FX_DIGITS[p.fx.currency])} · {p.fx.rate} MYR · {p.fx.rateDate} · {p.fx.source}</p><Rows headers={[t("承担者","Cost bearer"),t("原币份额","Original share")]} rows={verifyV3FxSplitPayload(p).original.allocations.map(a=>[label(a.participantId),p.fx.currency+" "+draftMinorText(a.minor,V3_FX_DIGITS[p.fx.currency])])}/><Rows headers={[t("付款人","Payer"),t("原币","Original"),t("参考 MYR","Reference MYR"),t("实际／暂估 MYR","Actual / estimated MYR"),t("手续费","Fee"),t("状态","Status")]} rows={r.fxDetails.map(d=>[label(d.payerId),p.fx.currency+" "+draftMinorText(d.originalMinor,V3_FX_DIGITS[p.fx.currency]),v3Money(d.referenceMinor),v3Money(d.recognizedMinor),v3Money(d.feeMinor),d.status==="estimated"?t("暂估","Estimated"):t("实际","Actual")])}/></div>}<Rows headers={[t("承担者","Cost bearer"),t("金额","Share")]} rows={a.allocations.map(x=>[label(x.participantId),v3Money(x.minor)])}/>
     <Rows headers={[t("付款人","Payer"),t("账户","Account"),t("原入账付款","Initial booked payment")]} rows={p.payments.map(x=>[label(x.payerId),x.methodId??"—",v3Money(x.minor)])}/>
     <Rows headers={[t("付款人","Payer"),t("承担者","Cost bearer"),t("归属金额","Funding")]} rows={p.funding.map(x=>[label(p.payments.find(pay=>pay.id===x.paymentId).payerId),label(x.participantId),v3Money(x.minor)])}/>
     <Rows headers={[t("联系人","Contact"),t("方向","Direction"),t("剩余","Outstanding")]} rows={m.debt.obligations.filter(d=>d.sourceId===r.sourceId).map(d=>[label(d.contactId),d.direction,v3Money(d.outstandingMinor)])}/>
    </div>;})()}
   </div>)}
  </div>}
  {tab==="activities"&&<div className={card}><h3 className="font-bold">{t("Activity 统计","Activity reports")}</h3>
   <select className={input} value={activityId} onChange={e=>setActivityId(e.target.value)}><option value="">{t("选择活动","Choose Activity")}</option>{activities.map(a=><option key={a.id} value={a.id}>{a.title} · {a.status}</option>)}</select>
   {selectedActivity&&<><p data-i18n-ignore className="font-bold">{selectedActivity.activity.title} · {selectedActivity.activity.status} · {selectedActivity.activity.plannedMonth??selectedActivity.activity.startedOn}</p>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{[
     [t("本人消费","Personal expense"),selectedActivity.personal.expenseMinor],[t("个人预算","Personal budget"),selectedActivity.budgetMinor],[t("剩余预算","Remaining"),selectedActivity.remainingMinor],
     [t("已记录相关账单","Related recorded bills"),selectedActivity.billMinor],[t("本人实际商家付款","Owner merchant payments"),selectedActivity.merchantPaidMinor],[t("其他参与者份额","Other recorded shares"),selectedActivity.otherShareMinor],
     [t("应收","Receivable"),selectedActivity.receivableMinor],[t("应付","Payable"),selectedActivity.payableMinor],[t("净应收","Net receivable"),selectedActivity.netDebtMinor]
    ].map(([name,n])=><Amount key={name} name={name} n={n}/>)}</div>
    <Rows headers={[t("日期","Date"),t("个人消费","Personal expense")]} rows={selectedActivity.personal.daily.map(r=>[r.date,v3Money(r.expenseMinor)])}/>
    <Rows headers={[t("分类","Category"),t("个人消费","Personal expense")]} rows={selectedActivity.personal.categories.map(r=>[r.category,v3Money(r.minor)])}/>
    <Rows headers={[t("原币","Original currency"),t("个人消费折合 MYR","Personal expense MYR")]} rows={selectedActivity.currencies.map(r=>[r.currency,v3Money(r.personalMinor)])}/>
   </>}
  </div>}
  {tab==="debts"&&<div className={card}><h3 className="font-bold">{t("债务中心","Debt Center")}</h3><p className="text-xs text-slate-600">{t("MYR 汇总是账面价值，不代表外币债务的当前兑换价值。净额只在同联系人、活动和债务币种范围展示，不代表实际抵消。","MYR totals are book values, not current conversion values. Net display is scoped to contact, Activity and denomination; it is not a settlement.")}</p>
   <div className="grid grid-cols-2 gap-2"><Amount name={t("应收（MYR账面）","Receivable (MYR book)")} n={m.debtSummary.receivableMinor}/><Amount name={t("应付（MYR账面）","Payable (MYR book)")} n={m.debtSummary.payableMinor}/></div>
   <Rows headers={[t("联系人","Contact"),t("活动","Activity"),t("债务币种","Denomination"),t("应收","Receivable"),t("应付","Payable"),t("净应收","Net receivable")]} rows={m.debtSummary.groups.map(g=>{const value=n=>g.currency+" "+(n<0?"−":"")+draftMinorText(Math.abs(n),V3_FX_DIGITS[g.currency]);return [label(g.contactId),activities.find(a=>a.id===g.activityId)?.title??"—",g.currency,g.currency==="MYR"?v3Money(g.receivableMinor):value(g.nativeReceivableMinor),g.currency==="MYR"?v3Money(g.payableMinor):value(g.nativePayableMinor),g.currency==="MYR"?v3Money(g.netMinor):value(g.nativeReceivableMinor-g.nativePayableMinor)];})}/>
   <select className={input} value={debtFilter} onChange={e=>setDebtFilter(e.target.value)}>{[["open",t("未结清","Open")],["all",t("全部","All")],["closed",t("已结清","Closed")],["receivable",t("应收","Receivable")],["payable",t("应付","Payable")],["overdue",t("逾期","Overdue")],["unread",t("未读","Unread")]].map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
   {debts.map(d=>{const notification=notificationByKey.get(d.key);const due=dueDrafts[d.key]??d.dueDate??"";return <div key={d.key} className={"rounded-xl border p-3 "+(selectedDebtKey===d.key?"ring-2 ring-blue-500":"")}>
    <b data-i18n-ignore>{label(d.contactId)} · {activities.find(a=>a.id===d.activityId)?.title??"—"}</b><p className="text-sm">{d.date} · {d.direction==="receivable"?t("应收","Receivable"):t("应付","Payable")} · {d.native?d.native.currency+" "+draftMinorText(d.native.outstandingMinor,V3_FX_DIGITS[d.native.currency])+" ("+v3Money(d.outstandingMinor)+" book)":v3Money(d.outstandingMinor)}</p>
    {d.native&&<p className="text-xs">{t("约定原币本金","Agreed nominal principal")} {d.native.currency} {draftMinorText(d.native.originalMinor,V3_FX_DIGITS[d.native.currency])} · {t("约定日期","Agreement date")} {d.native.agreedOn}</p>}<p className="text-xs">{t("原金额（MYR账面）","Original (MYR book)")} {v3Money(d.originalMinor)} · {t("已偿还","Repaid")} {v3Money(d.cancelled?0:d.originalMinor-d.outstandingMinor)} {d.cancelled&&<b>{t("已撤销","Reversed")}</b>} · {t("到期","Due")} {d.dueDate??t("未设置","Not set")}</p>
    {notification&&<p className="text-xs text-slate-600">{notification.daysOpen} {t("天未结清","days open")} · {notification.overdue?t("已逾期","Overdue"):t("未逾期","Not overdue")} · {notification.unread?t("未读","Unread"):t("已读","Read")} · {t("已同步","Confirmed")}</p>}
    {onChangeDebtState&&d.outstandingMinor>0&&<div className="mt-2 flex flex-wrap items-center gap-2"><label className="text-xs">{t("还款日期（可空）","Due date (optional)")}<input aria-label={t("还款日期","Due date")} type="date" min={d.date} className={input} value={due} onChange={e=>setDueDrafts(v=>({...v,[d.key]:e.target.value}))}/></label><button type="button" className={btn} disabled={disabled||busy||due===(d.dueDate??"")} onClick={()=>changeDebtState(d.key,{dueDate:due||null})}>{t("保存日期","Save due date")}</button>{notification?.unread&&<button type="button" className={btn} disabled={disabled||busy} onClick={()=>changeDebtState(d.key,{readRevision:notification.revision})}>{t("标为已读","Mark read")}</button>}</div>}
   </div>;})}
  </div>}
  {tab==="contacts"&&<div className={card}><h3 className="font-bold">{t("全局联系人","Global contacts")}</h3>
   <div className="flex gap-2"><input className={input} placeholder={t("新联系人姓名","New contact name")} value={name} maxLength={100} onChange={e=>setName(e.target.value)}/><button type="button" className={btn} disabled={disabled||busy||!onCreateContact||!name.trim()} onClick={()=>contactAction(()=>onCreateContact(name))}>{t("添加","Add")}</button></div>
   <input className={input} placeholder={t("搜索联系人","Search contacts")} value={search} onChange={e=>setSearch(e.target.value)}/>
   <label className="flex gap-2 text-sm"><input type="checkbox" checked={showArchived} onChange={e=>setShowArchived(e.target.checked)}/>{t("显示归档联系人","Include archived")}</label>
   {visibleContacts.map(c=><div key={c.id} className="flex flex-wrap items-center gap-2 rounded-xl border p-2"><div className="min-w-0 flex-1"><b data-i18n-ignore>{c.name}</b>{c.archivedAt&&<p className="text-xs">{t("已归档","Archived")}</p>}</div>
    {editId===c.id?<><input className={input} value={editName} onChange={e=>setEditName(e.target.value)}/><button className={btn} type="button" disabled={disabled||busy||!editName.trim()} onClick={()=>contactAction(()=>onChangeContact(c,"rename",editName))}>{t("保存名称","Save name")}</button><button type="button" className={btn} onClick={()=>setEditId(null)}>{t("取消","Cancel")}</button></>:<button type="button" className={btn} disabled={disabled||busy||!onChangeContact} onClick={()=>{setEditId(c.id);setEditName(c.name);}}>{t("改名","Rename")}</button>}
    <button type="button" className={btn} disabled={disabled||busy||!onChangeContact} onClick={()=>contactAction(()=>onChangeContact(c,c.archivedAt?"restore":"archive"))}>{c.archivedAt?t("恢复","Restore"):t("归档","Archive")}</button>
   </div>)}
  </div>}
  {snapshot.receiptAuthority===1&&<div hidden={tab!=="receipts"}><React.Suspense fallback={<p role="status">Loading...</p>}><FinanceV3ReceiptPanel snapshot={snapshot} actions={receiptActions} disabled={disabled||tab!=="receipts"} ownerIsCurrent={ownerIsCurrent}/></React.Suspense></div>}
  {tab==="reports"&&<div className={card}><h3 className="font-bold">{t("财务报告","Finance reports")}</h3><p className="text-xs text-slate-600">{t("仅包含指定联系人的相关债务和结算，不导出工资、账户余额或其他联系人的资料。","Includes only the selected contact's related debts and settlements. Excludes salary, account balances and other contacts.")}</p>
   <select className={input} value={reportKind} onChange={e=>{setReportKind(e.target.value);setReport(null);}}>{[["contact",t("联系人结算","Contact settlement")],["activity",t("活动结算","Activity settlement")],["personal",t("个人收支","Personal finances")]].map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
   {reportKind==="contact"&&<select className={input} value={contactId} onChange={e=>{setContactId(e.target.value);setReport(null);}}><option value="">{t("选择联系人","Choose contact")}</option>{snapshot.contacts.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>}
   {reportKind==="activity"&&<select className={input} value={reportActivity} onChange={e=>{setReportActivity(e.target.value);setReport(null);}}><option value="">{t("选择活动","Choose Activity")}</option>{activities.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select>}
   <button type="button" className={btn} disabled={(reportKind==="contact"&&!contactId)||(reportKind==="activity"&&!reportActivity)||!!periodError||disabled} onClick={generate}>{t("预览报告","Preview report")}</button>
   {reportRows&&<><Rows headers={[]} rows={reportRows}/><div className="flex flex-wrap gap-2">{["png","pdf","xlsx","csv"].map(f=><button key={f} type="button" className={btn} disabled={busy||disabled} onClick={()=>exportReport(f)}>{f.toUpperCase()}</button>)}</div></>}
  </div>}
  {message&&<p role="status" className="rounded-xl bg-slate-50 p-3 text-sm">{message}</p>}
 </div>;
}

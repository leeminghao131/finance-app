import React,{useMemo,useRef,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {builtInFinanceCategory} from "./financeLanguage.js";
import {v3Money} from "./financeV3Reports.js";
import {v3BudgetForMonth,v3MerchantMethodRatio,v3CalendarMonth,v3CashForecast,v3SavingsAndChecks} from "./financeV3Analytics.js";
import {financeCalendarDayGrid} from "./financeCalendarEvents.js";
import FinanceNativeChart from "./FinanceNativeChart.jsx";
import FinanceCategoryBubbleChart from "./FinanceCategoryBubbleChart.jsx";
import FinanceMethodDonutChart from "./FinanceMethodDonutChart.jsx";
import FinanceOverlay from "./FinanceOverlay.jsx";
const SettingsEditor=React.lazy(()=>import("./FinanceV3SettingsEditor.jsx"));
const card="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold";
function Value({label,n}){return <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-600">{label}</p><b className="break-all">{n===null?"—":v3Money(n)}</b></div>;}
function Table({headers,rows}){return <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{headers.map((x,i)=><th className="border-b p-2" key={i}>{x}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((x,j)=><td key={j} className="border-b border-slate-100 p-2 break-words">{x}</td>)}</tr>)}</tbody></table></div>;}
function ErrorBox({error}){return <p role="alert" className="rounded-xl bg-red-50 p-3 text-red-900">{error}</p>;}
export function FinanceV3PeriodCharts({ctx,period,balanceLimit=1500}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [selected,setSelected]=useState(null);
 const ratio=useMemo(()=>v3MerchantMethodRatio(ctx,{first:period.first,last:period.last}),[ctx,period.first,period.last]);
 const bars=useMemo(()=>period.daily.map(r=>({date:r.date,dateKey:r.date,day:r.date.slice(5),income:r.incomeMinor/100,expense:r.expenseMinor/100,balanceGreen:r.balanceMinor/100>balanceLimit?r.balanceMinor/100:null,balanceRed:r.balanceMinor/100<=balanceLimit?r.balanceMinor/100:null})),[period,balanceLimit]);
 const day=period.daily.find(r=>r.date===selected);
 return <div className="grid gap-3 lg:grid-cols-2">
 <div className={card}><h3 className="font-bold">{t("个人消费分类比例","Personal expense categories")}</h3><FinanceCategoryBubbleChart data={period.personal.categories.filter(r=>r.minor>0).map(r=>({name:r.category,value:r.minor/100}))}/>{period.personal.categories.some(r=>r.minor<0)&&<div className="text-sm"><p>{t("退款净额（负数不绘入比例图）","Net refund categories (negative values excluded from ratio chart)")}</p>{period.personal.categories.filter(r=>r.minor<0).map(r=><p key={r.category}>{r.category} · {v3Money(r.minor)}</p>)}</div>}</div>
 <div className={card}><h3 className="font-bold">{t("实际商家付款方式比例","Actual merchant payment methods")}</h3><p className="text-xs text-slate-600">{t("统计本人商家付款（包含代垫及外币现金账面消费成本），不计换汇、朋友代付、债务还款或账户转账。","Owner merchant payments including advances and foreign cash spending at book cost. Excludes currency exchange, friend payments, debt settlement and transfers.")}</p><FinanceMethodDonutChart data={ratio.rows.map(r=>({name:r.method,value:r.minor/100}))}/><Value label={t("本人商家付款总额","Owner merchant payments")} n={ratio.totalMinor}/></div>
 <div className={card}><h3 className="font-bold">{t("收支趋势","Income / expense trend")}</h3><div className="h-64"><FinanceNativeChart kind="bars" rows={bars} selectedDate={selected??""} onSelectDate={r=>setSelected(r.date)}/></div></div>
 <div className={card}><h3 className="font-bold">{t("MYR 账户余额趋势","MYR account balance trend")}</h3><div className="h-64"><FinanceNativeChart kind="balance" alertLimit={balanceLimit} rows={bars} selectedDate={selected??""} onSelectDate={r=>setSelected(r.date)}/></div></div>
 {day&&<div className={card+" lg:col-span-2"}><h3 className="font-bold">{day.date}</h3><div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><Value label={t("收入","Income")} n={day.incomeMinor}/><Value label={t("个人消费","Personal expense")} n={day.expenseMinor}/><Value label={t("实际现金变化","Cash change")} n={day.cashMinor}/><Value label={t("实际余额","Actual balance")} n={day.balanceMinor}/></div></div>}
 </div>;
}
export default function FinanceV3AnalyticsPanel({ctx,onSettingsSubmit,settingsDisabled=true}){
 const {language}=useFinanceLanguage(),zh=language==="zh",t=(cn,en)=>zh?cn:en;
 const [tab,setTab]=useState("budget"),[month,setMonth]=useState(ctx.model.asOfDate.slice(0,7)),[day,setDay]=useState(ctx.model.asOfDate);
 const [editor,setEditor]=useState(null),editorTrigger=useRef(null);
 const canEdit=ctx.snapshot.settingsAuthority===1&&!!onSettingsSubmit&&!settingsDisabled;
 const [horizon,setHorizon]=useState("monthEnd"),[trailing,setTrailing]=useState(30);
 const outcome=useMemo(()=>{
  try{return {data:tab==="budget"?v3BudgetForMonth(ctx,month):tab==="calendar"?v3CalendarMonth(ctx,month):tab==="forecast"?v3CashForecast(ctx,{month,horizon,trailingDays:trailing}):v3SavingsAndChecks(ctx)};}
  catch(e){return {error:e.message};}
 },[ctx,tab,month,horizon,trailing]);
 const d=outcome.data,cat=x=>builtInFinanceCategory(x,language);
 const dayInfo=tab==="calendar"&&d?.daily.find(r=>r.date===day);
 return <div className="space-y-3">
 <div className="flex flex-wrap gap-2">{[["budget",t("月度预算","Monthly budget")],["calendar",t("日历／热力图","Calendar / heatmap")],["forecast",t("现金流预测","Cash flow forecast")],["savings",t("储蓄与账户核对","Savings and checks")]].map(([k,v])=><button type="button" key={k} className={btn+(tab===k?" ring-2 ring-blue-500":"")} onClick={()=>setTab(k)}>{v}</button>)}</div>
 <p className="text-xs text-slate-500">{t("统一账本统计。月度预算与预计收入可通过加密队列保存；储蓄目标及账户核对暂仅供查看。","Unified ledger analytics. Budget and expected income use the encrypted queue; savings goals and account checks remain read-only.")}</p>
 {tab!=="savings"&&<label className="block text-sm">{t("月份（独立于交易筛选）","Month (independent of transaction filters)")}<input type="month" className={input} value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);setDay(e.target.value+"-01");}}}/></label>}
 {outcome.error&&<ErrorBox error={outcome.error}/>}
 {tab==="budget"&&d&&<div className={card}><button ref={editorTrigger} type="button" className={btn+" disabled:opacity-40"} disabled={!canEdit} aria-haspopup="dialog" onClick={()=>setEditor({mode:"budget",month,budget:d,snapshot:ctx.snapshot})}>{t("编辑月度预算","Edit monthly budget")}</button>
 <p className="text-sm">{d.source==="saved"?t("已保存月度预算","Saved monthly budget"):d.source==="missing"?t("没有历史预算记录，不自动重建","No saved historical budget; not reconstructed"):t("未保存的建议模板","Unsaved proposed template")}</p>
 <div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><Value label={t("总预算","Total budget")} n={d.budgetTotalMinor}/><Value label={t("个人消费","Personal expense")} n={d.expenseMinor}/><Value label={t("预算内剩余","Budget remaining")} n={d.remainingMinor}/><Value label={t("未设预算消费","Unbudgeted expense")} n={d.unbudgetedMinor}/></div>
 {d.items.map(r=><div key={r.category} className="space-y-1 rounded-xl border p-3"><div className="flex flex-wrap justify-between gap-2"><b data-i18n-ignore>{cat(r.category)}</b><span className={r.status==="exceeded"?"text-red-700":r.status==="near"?"text-amber-800":"text-slate-700"}>{r.usage===null?t("未设预算","No budget"):r.usage.toFixed(1)+"% · "+(r.status==="exceeded"?t("已达／超支","Limit reached / exceeded"):r.status==="near"?t("接近预算","Near budget"):t("正常","Within budget"))}</span></div><p className="text-xs">{v3Money(r.spentMinor)} / {r.limitMinor?v3Money(r.limitMinor):"—"}</p>{r.usage!==null&&<div role="progressbar" aria-label={cat(r.category)} aria-valuenow={Math.max(0,Math.min(100,Math.round(r.usage)))} className="h-2 overflow-hidden rounded bg-slate-100"><div className={"h-full "+(r.status==="exceeded"?"bg-red-500":r.status==="near"?"bg-amber-500":"bg-emerald-500")} style={{width:Math.max(0,Math.min(100,r.usage))+"%"}}/></div>}</div>)}
 </div>}
 {tab==="calendar"&&d&&<div className={card}><h3 className="font-bold">{t("个人消费热力图","Personal expense heatmap")}</h3><p className="text-xs text-slate-500">{t("点击日期查看原始记录、分账、转账、结算、报销和预计项目；预计项目不计入实际金额。","Select a day for records, splits, transfers, settlements, claims and planned items. Planned items never count as actual money.")}</p>
 <div className="grid grid-cols-7 gap-1">{(zh?["日","一","二","三","四","五","六"]:["Su","Mo","Tu","We","Th","Fr","Sa"]).map(x=><div key={x} className="text-center text-xs">{x}</div>)}{financeCalendarDayGrid(d.daily).map((r,i)=>r?<button key={r.date} type="button" aria-label={r.date+" "+v3Money(r.expenseSen)} aria-pressed={day===r.date} onClick={()=>setDay(r.date)} className={"min-h-12 rounded-md border px-1 py-1 text-center text-xs "+(day===r.date?"ring-2 ring-blue-600 ":"")+(r.date>ctx.model.asOfDate?"bg-slate-50 text-slate-400":r.expenseSen>=20000?"bg-red-200":r.expenseSen>=10000?"bg-orange-200":r.expenseSen>0?"bg-amber-100":"bg-slate-50")}><b>{Number(r.date.slice(8))}</b>{r.expenseSen>0&&<p className="truncate">{(r.expenseSen/100).toFixed(0)}</p>}{r.events.length>0&&<p>· {r.events.length}</p>}</button>:<div key={"blank-"+i}/>)}</div>
 {dayInfo&&<><h4 className="font-bold">{dayInfo.date}</h4><div className="grid grid-cols-3 gap-2"><Value label={t("收入","Income")} n={dayInfo.incomeSen}/><Value label={t("个人消费","Expense")} n={dayInfo.expenseSen}/><Value label={t("现金变化","Cash change")} n={dayInfo.cashSen}/></div><Table headers={[t("项目","Item"),t("类型","Kind"),t("金额","Amount"),t("实际现金变化","Cash change")]} rows={dayInfo.events.map(e=>[e.title+(e.planned?" · "+t("预计","Planned"):""),e.kind,v3Money(e.amountSen),v3Money(e.cashSen)])}/></>}
 </div>}
 {tab==="forecast"&&<div className={card}><div className="grid grid-cols-2 gap-2"><label>{t("预测期间","Horizon")}<select className={input} value={horizon} onChange={e=>setHorizon(e.target.value)}><option value="monthEnd">{t("月末","Month end")}</option><option value="30days">{t("未来30天","Next 30 days")}</option><option value="90days">{t("未来90天","Next 90 days")}</option></select></label><label>{t("消费样本天数","Trailing expense days")}<select className={input} value={trailing} onChange={e=>setTrailing(Number(e.target.value))}>{[7,30,60].map(n=><option key={n}>{n}</option>)}</select></label></div>
 {d&&<><p>{d.target} · {d.historical?t("历史实际","Actual historical"):t("预测（非实际）","Forecast (not real)")}</p><div className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Value label={t("MYR 起始余额","MYR starting balance")} n={d.currentMinor}/><Value label={t("平均个人日消费","Average daily personal expense")} n={d.averageDailyMinor}/><div className="relative"><Value label={t("预计收入（非实际）","Expected income (not real)")} n={d.expectedIncomeMinor}/><button ref={editorTrigger} type="button" aria-haspopup="dialog" aria-label={t("管理预计收入","Manage expected income")} className="absolute right-1 top-1 rounded-lg border bg-white px-2 py-1 text-sm font-bold disabled:opacity-40" disabled={!canEdit} onClick={()=>setEditor({mode:"forecast",month,snapshot:ctx.snapshot})}>＋</button></div><Value label={t("预计剩余消费","Projected remaining spending")} n={d.expectedExpenseMinor}/><Value label={t("预测余额","Predicted balance")} n={d.predictedMinor}/></div><div className="h-64"><FinanceNativeChart kind="forecast" rows={d.timeline} showPoints={false}/></div><p className="text-xs text-slate-600">{t("以 MYR 账面现金为起点，按历史个人消费估算未来支出；未自动假设换汇、使用外币余额或偿还欠款。实际结果可能不同。","Starts from MYR ledger cash and estimates future personal spending. Does not assume future currency exchange, spending from foreign cash balances or debt repayments.")}</p></>}
 </div>}
 {tab==="savings"&&d&&<div className={card}><h3 className="font-bold">{t("当前自然月储蓄估算","Current natural-month savings estimate")} · {d.month}</h3><div className="grid grid-cols-2 gap-2"><Value label={t("未使用预算预留","Unspent budget reserve")} n={d.budget.reserveMinor}/><Value label={t("可用储蓄估算","Estimated available savings")} n={d.availableMinor}/></div><Table headers={[t("目标","Goal"),t("目标金额","Target"),t("进度金额","Saved"),t("剩余","Remaining")]} rows={d.goals.map(g=>[g.title+(g.mode==="auto"?" · "+t("自动估算","Auto estimate"):""),v3Money(Math.round(g.target*100)),v3Money(Math.round(g.saved*100)),v3Money(Math.round(g.remaining*100))])}/>
 <h3 className="font-bold">{t("账户核对历史","Account check history")}</h3><p className="text-xs text-slate-500">{t("历史核对值保持原样，不因 V3 重算覆盖。当前余额来自统一账本。","Historical check values are preserved. Current balances come from the unified ledger.")}</p><Table headers={[t("日期","Date"),t("账户","Account"),t("当时实点","Counted"),t("当时账本","Recorded ledger"),t("当时差异","Difference")]} rows={d.checks.map(r=>[r.date,r.method,v3Money(Math.round(r.actual*100)),v3Money(Math.round(r.ledger*100)),v3Money(Math.round(r.difference*100))])}/></div>}
 <FinanceOverlay open={!!editor} title={editor?.mode==="budget"?t("月度预算","Monthly budget"):t("预计收入","Expected income")} triggerRef={editorTrigger} widthClass="max-w-2xl" onClose={()=>setEditor(null)}>
 {editor&&<React.Suspense fallback={<p role="status">Loading...</p>}><SettingsEditor snapshot={editor.snapshot} mode={editor.mode} month={editor.month} budget={editor.budget} onSubmit={onSettingsSubmit} disabled={settingsDisabled} onClose={()=>setEditor(null)}/></React.Suspense>}
 </FinanceOverlay>
 </div>;
}

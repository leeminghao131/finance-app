import React, { useEffect, useMemo, useRef, useState } from "react";
import FinanceCosmicLoadingScreen from "./FinanceCosmicLoadingScreen.jsx";
import { supabase, hasSupabaseEnv, isTestEnvironment, isProductionEnvironment, isActivityProtocolEnvironment } from "./supabaseClient";
import { parseEditedAmount } from "./financeData";
import { localDateMY, localMonthMY, localYearMY, shiftCalendarDay, calendarDaysRange, previousCalendarDays, calendarMonthDays, requireCalendarDate } from "./financeCalendar";
import { normalizeBudgetsInput } from "./financeInsights.js";
import FinanceTransferPanel from "./FinanceTransferPanel.jsx";
import FinanceCurrencyInput from "./FinanceCurrencyInput.jsx";
import FinanceCalculatorKeypad from "./FinanceCalculatorKeypad.jsx";
import { nextCalculatorText } from "./financeCalculatorKeypad.js";
import FinanceFxRecordEditor from "./FinanceFxRecordEditor.jsx";
import FinanceRuleAssistant from "./FinanceRuleAssistant.jsx";
import {makeFxSnapshot} from "./financeFx.js";
import FinanceBudgetPanel from "./FinanceBudgetPanel.jsx";
import FinanceForecastPanel from "./FinanceForecastPanel.jsx";
import FinanceOpeningBalancePanel from "./FinanceOpeningBalancePanel.jsx";
import FinanceQuickNotes from "./FinanceQuickNotes.jsx";
import FinanceAdvancedFilters from "./FinanceAdvancedFilters.jsx";
import FinanceAdvancedResults from "./FinanceAdvancedResults.jsx";
import FinanceInsightsDock from "./FinanceInsightsDock.jsx";
import {claimCashMovements,claimCashSenUntil,claimSummary,withClaimMethodBalances} from "./financeClaims.js";
import {createFinanceClaim,createFinanceClaimRepayment,submitFinanceClaim,cancelFinanceClaim,voidFinanceClaimRepayment} from "./financeClaimService.js";
import FinanceActivitySplitFields,{newActivitySplitDraft,previewActivitySplitForm} from "./FinanceActivitySplitFields.jsx";
import {activityAnalysisScope,effectiveActivitySplitEntries,activeActivitySplitEntries,projectActivitySplitReadOnly,withActivitySplitMethodBalances,activitySplitPersonalRecords,activitySplitPersonalLinks,saveActivitySplitEntryTest,prepareActivitySplitRequest,confirmActivitySplitRequest,readPendingActivitySplit,durableActivitySplitStorage,activitySplitPendingMatches,matchingActivitySplitEntries,fetchActivitySplitEntriesTest,activitySplitReviewRows,activitySplitAccountHistory,projectEffectiveActivitySplitReadOnly,checkActivitySplitSafetyCapability,activitySplitDuplicateConflict,cancelActivitySplitRequestTest,activitySplitRequestHash,withActivitySplitRequestLock,probeActivitySplitSafetyCapability} from "./financeActivitySplitService.js";
import {activeActivity,activityOfRecord,visibleActivities} from "./financeActivity.js";
import {setFinanceActivityDeletedTest,createFinanceActivity,updateFinanceActivity,linkFinanceExpense,unlinkFinanceExpense,currentActiveActivity} from "./financeActivityService.js";
import FinanceStage2Hub from "./FinanceStage2Hub.jsx";
import {validateBills,validateReviewState,validateAccountChecks,withBillOccurrence} from "./financeStage2.js";
import {checkBillPaymentEligibility,createBillPaymentExpense} from "./financeBillPayment.js";
import {canonicalFinanceMethod} from "./financeMethodKeys.js";
import {planReconciliationTransfers,writeReconciliationTransfer} from "./financeReconciliationTransfers.js";
import {validateSavedFilters,filterFinanceRecordsAdvanced,cents as financeCents} from "./financeStage1Analytics.js";
import {validateSavingsGoals,calculateSavingsAvailable} from "./financePlanning.js";
import {readFxCurrencyPreference,writeFxCurrencyPreference} from "./financeFxCurrencyPreference.js";
import { openingTotal, calculateMethodBalances } from "./financeOpeningBalance.js";
import FinanceOverlay,{FinanceOverlaySuspensionContext} from "./FinanceOverlay.jsx";
import FinanceHeatmapDayDetails from "./FinanceHeatmapDayDetails.jsx";
import {financeCalendarDayGrid,financeCalendarEventsForRange,financeCalendarAllScope} from "./financeCalendarEvents.js";
import FinanceMobileRecords from "./FinanceMobileRecords.jsx";
import FinanceTrendSummaryTooltip from "./FinanceTrendSummaryTooltip.jsx";
import FinanceExpandedTrendOverlay from "./FinanceExpandedTrendOverlay.jsx";
import FinanceCategoryBubbleChart from "./FinanceCategoryBubbleChart.jsx";
import FinanceMethodDonutChart from "./FinanceMethodDonutChart.jsx";
import FinanceCategoryFilterPicker from "./FinanceCategoryFilterPicker.jsx";
import { makeDashboardCategoryChoices, selectedDashboardCategory, categoryOnlyRows, categoryComparisonRows } from "./financeDashboardCategoryFilter.js";
import "./financeUi.css";
import "./financeCosmicPilot.css";
import "./financeCosmicPremium.css";
import "./financeCosmicWholeApp.css";
import "./financeCosmicModules.css";
import "./financeCosmicDialogs.css";
import "./financeCosmicCharts.css";
import "./financeNativeCharts.css";
import "./financeClaimTracker.css";
import "./financeHeatmapDetails.css";
import "./financeLegibilitySweep.css";
import "./financeHeatmapCalendar.css";
import "./financeDesktopPerformance.css";
import "./financeDesktopMaterialBudget.css";
import FinanceNativeChart from "./FinanceNativeChart.jsx";
// Load import/export tools only when opened; keep spreadsheet parsing out of the dashboard bundle.
const FinanceCsvImportPanel = React.lazy(() => import("./FinanceCsvImportPanel.jsx"));
const FinanceExcelExportPanel = React.lazy(() => import("./FinanceExcelExportPanel.jsx"));
import { normalizeRecord, normalizeTransfer, toRecordPayload } from "./financeRecords.js";
import { fetchFinanceSnapshot } from "./financeCloudService.js";
import {loadSnapshotAfterWriteStability} from "./financeSnapshotReadGuard.js";
import { getRecordRequestId, confirmRecordRequest, getTransferRequestId, confirmTransferRequest, assertRecoveredRecordMatchesPayload, assertRecoveredTransferMatchesPayload } from "./financeSaveIdempotency.js";
import {readAtomicActivityExpense,prepareAtomicActivityExpense,confirmAtomicActivityExpense,checkAtomicActivityExpenseCapability,saveAtomicActivityExpense,resolveAtomicActivityExpense,probeAtomicActivityExpenseCapability} from "./financeActivityAtomicExpense.js";
import {isCurrentFinanceOwner,matchesOpenedVersion,removeRowById,upsertUniqueVersionedRow,replaceExistingVersionedRow,hasNewerVersion} from "./financeMutationSafety.js";
import {DEFAULT_FINANCE_BALANCE_ALERT,readFinanceBalanceAlert,saveFinanceBalanceAlert,normalizedFinanceBalanceAlert} from "./financeBalanceAlertPreference.js";
import {heatmapScopeMonths,heatmapPageMonth,heatmapShiftMonth,heatmapMonthCalendarDays,heatmapMonthIndex} from "./financeHeatmapScope.js";
import { CoinRainEffect, IncomeCoinSpinEffect } from "./FinanceVisualEffects.jsx";
import { FinanceLanguageProvider, FinanceLanguageButton, useFinanceLanguage, localizedFinanceAlert, localizedFinanceConfirm } from "./FinanceLanguageLayer.jsx";
// Chart data remains unchanged; drawing now uses bounded native SVG components.

const RECORDS_KEY = "finance-records-v3";
const BUDGET_KEY = "finance-category-budget-v3";
const SOUND_KEY = "finance-sound-v3";
// Legacy shared finance-balance-limit-v3 remains in localStorage, never read, deleted or reassigned.
const CUSTOM_CARD_TEXT_KEY = "finance-custom-card-text-v3";
const CUSTOM_CARD_IMAGE_KEY = "finance-custom-card-image-v3";

const EXPENSE_CATEGORIES = ["饮食", "教育", "住房", "日用", "交通", "娱乐", "运动", "医疗", "美容"];
const INCOME_CATEGORIES = ["Salary", "Allowance", "Part-time", "Gift", "Others"];
const BASE_METHODS = ["TNG", "CASH", "BANK", "GRAB PAY"];
const EXPENSE_METHODS = BASE_METHODS;
const INCOME_METHODS = BASE_METHODS;
const DEFAULT_BUDGETS = { 饮食: "600", 教育: "", 住房: "", 日用: "", 交通: "300", 娱乐: "200", 运动: "", 医疗: "", 美容: "150" };
const DEFAULT_CUSTOM_OPTIONS = {
  expenseCategories: [],
  incomeCategories: [],
  expenseMethods: [],
  incomeMethods: [],
};

const ADD_CATEGORY_VALUE = "__add_category__";
const ADD_METHOD_VALUE = "__add_method__";
const DELETE_CATEGORY_VALUE = "__delete_category__";
const DELETE_METHOD_VALUE = "__delete_method__";

const today = localDateMY;
const monthNow = localMonthMY;
const yearNow = localYearMY;
const makeId = () => (crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const pad = (n) => String(n).padStart(2, "0");
// Display-only formatter: reuse one identical MYR formatter across cards and rerenders.
const myrCurrencyFormatter = new Intl.NumberFormat("en-MY", { style: "currency", currency: "MYR" });
const money = (v) => myrCurrencyFormatter.format(Number(v || 0));
const categoriesFor = (t) => (t === "expense" ? EXPENSE_CATEGORIES : INCOME_CATEGORIES);
const methodsFor = (t) => (t === "expense" ? EXPENSE_METHODS : INCOME_METHODS);
const recordMethod = (r) => r.method || methodsFor(r.type)[0];
function normalizeMethodForBalance(method) {
  const raw = String(method || "").trim();
  const upper = raw.toUpperCase();

  if (upper === "BANK IN") return "BANK";
  if (upper === "ONLINE BANK IN") return "BANK";
  if (upper === "DEBIT CARD") return "BANK";

  if (upper === "BANK") return "BANK";
  if (upper === "TNG") return "TNG";
  if (upper === "CASH") return "CASH";
  if (upper === "GRAB PAY") return "GRAB PAY";

  return raw;
}
function uniqueOptions(baseOptions, customOptions = []) {
  return Array.from(new Set([...(baseOptions || []), ...(customOptions || [])].filter(Boolean)));
}
const CATEGORY_ICONS = {
  饮食: "🍜",
  教育: "📚",
  住房: "🏠",
  日用: "🧴",
  交通: "🚗",
  娱乐: "🎮",
  运动: "🏃",
  医疗: "💊",
  美容: "💄",
  Salary: "💼",
  Allowance: "🎁",
  "Part-time": "🧰",
  Gift: "🎉",
  Others: "✨",
};

const formatCategoryLabel = (category) => `${CATEGORY_ICONS[category] || "🏷️"} ${category}`;

const recordTypeStyle = (type) =>
  type === "income"
    ? {
        badge: "bg-green-100 text-green-700 ring-green-200",
        row: "hover:bg-green-50/60",
        amount: "text-green-700",
        sign: "+",
        label: "💚 Income",
      }
    : {
        badge: "bg-red-100 text-red-700 ring-red-200",
        row: "hover:bg-red-50/60",
        amount: "text-red-700",
        sign: "-",
        label: "🔥 Expense",
      };

const daysInMonth = calendarMonthDays;
const addDays = shiftCalendarDay;
const dateRange = calendarDaysRange;
const recentStart = previousCalendarDays;

function sumType(records,type) {
  let totalSen=0;
  for(const row of records)if(row.type===type){
    totalSen+=financeCents(row.amount);
    if(!Number.isSafeInteger(totalSen))throw Error("Finance sum exceeded exact sen precision. Totals withheld.");
  }
  return totalSen/100;
}

function group(records, keyFn) {
  // Map handles arbitrary user-provided category/method keys safely.
  const totals=new Map();
  records.forEach(r=>{
    const key=keyFn(r);
    totals.set(key,(totals.get(key)||0)+Number(r.amount||0));
  });
  return [...totals].map(([name,value])=>({name,value}));
}
function parseMoneyInput(value) {
  const raw = String(value ?? "").trim();

  if (!raw) return 0;

  if (raw.includes(".")) {
    return Number(raw);
  }

  if (/^\d+$/.test(raw)) {
    return Number(raw) / 100;
  }

  return Number(raw);
}

function formatMoneyTyping(value) {
  const digits = String(value ?? "").replace(/\D/g, "");

  if (!digits) return "0.00";

  return (Number(digits) / 100).toFixed(2);
}

function formatCalculatorTyping(value) {
  // The calculator uses normal RM arithmetic; cents conversion belongs only to Amount keypad.
  return String(value ?? "").replaceAll("×", "*").replaceAll("x", "*")
    .replaceAll("X", "*").replaceAll("÷", "/").replaceAll("，", "+")
    .replaceAll("、", "+").replaceAll(",", "+");
}
function calculate(text) {
  const expression = String(text || "")
    .replaceAll("×", "*").replaceAll("x", "*").replaceAll("X", "*")
    .replaceAll("÷", "/").replaceAll("，", "+").replaceAll("、", "+")
    .replaceAll(",", "+").replaceAll(" ", "").replace(/[\t\n\r]/g, "");

  if (!expression || !Array.from(expression).every((c) => "0123456789+-*/().".includes(c))) {
    throw new Error("Invalid");
  }

  const value = Function(`"use strict"; return (${expression});`)();
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value * 100))) throw new Error("Invalid");
  return Math.round(value * 100) / 100;
}

function filterRecords(records, mode, month, year, keyword, asOfDate = today()) {
  const q = String(keyword || "").toLowerCase();
  const now = asOfDate;
  const starts = { recent30: recentStart(30,now), recent7: recentStart(7,now), recent3: recentStart(3,now) };
  return records
    .filter((r) => {
      if (!r?.date) return false;
      if (mode === "all") return true;
      if (mode === "month") return r.date.startsWith(month);
      if (mode === "year") return r.date.startsWith(year);
      if (mode in starts) return r.date >= starts[mode] && r.date <= now;
      return true;
    })
    .filter((r) => `${r.category || ""} ${r.note || ""} ${r.type || ""} ${recordMethod(r)}`.toLowerCase().includes(q))
    .sort((a, b) => new Date(b.date) - new Date(a.date));
}

function Card({ children, className = "" }) {
  return <div className={`rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200 ${className}`}>{children}</div>;
}
function StatCard({ title, value, icon, desc, action }) {
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-slate-500">{title}</p>
          <p className="mt-2 text-2xl font-bold text-slate-900">{value}</p>
          {desc && desc !== "Overall records" && <p className="mt-1 text-sm text-slate-500">{desc}</p>}
        </div>
        {action || <div className="rounded-2xl bg-slate-100 px-3 py-2 text-xl">{icon}</div>}
      </div>
    </Card>
  );
}

function BalanceCard({ title, value, desc, limit, methodBalances = [], openingBalanceControl = null }) {
  const alertEnabled=limit!=null&&String(limit).trim()!==""&&Number.isFinite(Number(limit));
  const safeLimit=alertEnabled?Number(limit):0;
  const low=alertEnabled&&value<safeLimit;
  const [open, setOpen] = useState(false);
  const methodTriggerRef = useRef(null);

  const showMethodBreakdown = title === "Balance" && methodBalances.length > 0;

  return (
    <Card className={low ? "bg-red-50 ring-red-300" : ""}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={`text-sm font-medium ${low ? "text-red-700" : "text-slate-500"}`}>
            {title}
          </p>

          <p className={`mt-2 text-2xl font-bold ${low ? "text-red-700" : "text-slate-900"}`}>
            {money(value)}
          </p>

          <p className={`mt-1 text-sm ${low ? "text-red-700" : "text-slate-500"}`}>
            {low ? `⚠ Balance below ${money(safeLimit)}` : desc}
          </p>
        </div>

        {(showMethodBreakdown || openingBalanceControl) && (
          <div className="flex w-[112px] shrink-0 flex-col items-stretch gap-2">
            {showMethodBreakdown && (
                      <button
                        type="button"
                        ref={methodTriggerRef}
                        onClick={() => setOpen(true)}
                         aria-label="Open Method Balance" aria-haspopup="dialog" aria-expanded={open}
                        className="mh-modal-trigger min-h-9 w-full rounded-xl bg-slate-100 px-2 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-200"
                      >
                        Methods
                      </button>
                    )}
            {openingBalanceControl}
          </div>
        )}
      </div>

      {showMethodBreakdown && (
        <FinanceOverlay open={open} title="Method Balance" onClose={() => setOpen(false)} widthClass="max-w-xl" triggerRef={methodTriggerRef}>
        <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-slate-900">Method Balance</p>
              
            </div>
            <div className="rounded-xl bg-emerald-50 px-2 py-1 text-base">🏦</div>
          </div>

          <div className="space-y-2">
            {methodBalances.map((item) => (
              <div
                key={item.method}
                className="rounded-xl bg-white p-3 text-sm ring-1 ring-slate-100"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-bold text-slate-900">{item.method}</p>

                    <p className="mt-1 text-xs text-slate-500">Opening {money(item.openingBalance)}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Income {money(item.income)} · Expense {money(item.expense)}
                    </p>

                    <p className="mt-1 text-xs text-slate-500">
                      In {money(item.transferIn)} · Out {money(item.transferOut)} {(item.claimOut>0||item.claimIn>0)?` · Claim −${money(item.claimOut)} / +${money(item.claimIn)}`:""} {(item.splitOut||item.splitIn)?` · Split −${money(item.splitOut)} / +${money(item.splitIn)}`:""}
                    </p>
                  </div>

                  <p
                    className={`whitespace-nowrap font-bold ${
                      item.balance < 0 ? "text-red-600" : "text-emerald-700"
                    }`}
                  >
                    {money(item.balance)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
        </FinanceOverlay>
      )}
    </Card>
  );
}

function DateInput({ value, onChange }) {
  return <input type="date" value={value} onChange={(e) => onChange(e.target.value)} className="w-full cursor-pointer rounded-2xl border border-slate-200 bg-white px-4 py-3 outline-none" />;
}

function HeatmapCard({
  days,label,records=[],allRecords=[],transfers=[],claims=[],claimRepayments=[],
  recurringBills=[],forecastPlans=[],filterMode="month",selectedMonth="",selectedYear="",
  asOfDate="",ownerKey=null,splitEntries=[],detailRecords=records,
}) {
  const [selectedDate,setSelectedDate]=useState(null);
  const [selectedOwner,setSelectedOwner]=useState(null);
  const [requestedPage,setRequestedPage]=useState("");
  const heatmapTriggerRef=useRef(null);
  const paged=filterMode==="year"||filterMode==="all";
  const scopeResult=useMemo(()=>{
    try{
      return {scope:!paged?null:filterMode==="all"?financeCalendarAllScope({
        records:allRecords,transfers,claims,repayments:claimRepayments,bills:recurringBills,
        plannedIncomes:forecastPlans,splitEntries,asOfDate
      }):heatmapScopeMonths(filterMode,records,selectedYear),error:null};
    }catch(error){return {scope:null,error:String(error?.message||error)};}
  },[paged,filterMode,records,allRecords,transfers,claims,claimRepayments,forecastPlans,recurringBills,asOfDate,selectedYear,splitEntries]);
  const scope=scopeResult.scope;
  const page=paged?heatmapPageMonth(scope,requestedPage,asOfDate):null;
  const visibleDays=useMemo(()=>paged
    ?page?heatmapMonthCalendarDays(page,days):[]
    :days,[paged,page,days]);
  const {language}=useFinanceLanguage(),zh=language==="zh";
  const calendarResult=useMemo(()=>{
    try{
      if(scopeResult.error)throw Error(scopeResult.error);
      return {cells:financeCalendarDayGrid(visibleDays),events:visibleDays.length?financeCalendarEventsForRange({
        records:allRecords,transfers,claims,repayments:claimRepayments,
        bills:recurringBills,plannedIncomes:forecastPlans,splitEntries,
        first:visibleDays[0].date,last:visibleDays[visibleDays.length-1].date,asOfDate
      }):[],error:null};
    }catch(error){
      // Keep ordinary heatmap cells usable for display, but never invent
      // missing financial events or a verified cash total.
      let cells=[];try{cells=financeCalendarDayGrid(visibleDays);}catch{/* malformed dates */}
      return {cells,events:[],error:String(error?.message||error)};
    }
  },[allRecords,transfers,claims,claimRepayments,recurringBills,forecastPlans,visibleDays,asOfDate,scopeResult.error,splitEntries]);
  const calendarCells=calendarResult.cells;
  const calendarEvents=calendarResult.events;
  const eventByDay=useMemo(()=>{
    const map=new Map();
    calendarEvents.forEach(e=>{const day=map.get(e.date)||[];day.push(e);map.set(e.date,day);});
    return map;
  },[calendarEvents]);
  const max=visibleDays.reduce((largest,day)=>Math.max(largest,day.amount||0),1);
  const selectedDay=selectedOwner===ownerKey
    ?visibleDays.find(day=>day.date===selectedDate)||null:null;
  useEffect(()=>{
    // A new filter/account never keeps the previous account's open day popup.
    setSelectedDate(null);
    setSelectedOwner(null);
    setRequestedPage("");
  },[filterMode,selectedMonth,selectedYear,ownerKey]);
  const changePage=next=>{
    if(!scope||!next||next<scope.first||next>scope.last)return;
    setSelectedDate(null);
    setRequestedPage(next);
  };
  const currentPageNumber=page&&scope
    ?heatmapMonthIndex(page)-heatmapMonthIndex(scope.first)+1:0;
  const pageCount=scope
    ?heatmapMonthIndex(scope.last)-heatmapMonthIndex(scope.first)+1:0;
  return (
    <Card className="mh-cosmic-panel mh-cosmic-heatmap">
      <h2 className="text-xl font-bold">{zh?"财务热力日历":"Finance Heatmap Calendar"}</h2>
       <p className="mh-finance-calendar__hint">{zh?"底色代表当前筛选的消费；彩色圆点代表当日财务事件。点击日期查看详情。":"Heat color follows expense filters; colored dots represent financial events. Tap a day for details."}</p>
      {calendarResult.error&&<p role="alert" className="mt-3 text-sm">{zh?"财务事件暂时无法核实，日期详情已暂停；其他记账功能不受影响。":"Calendar events could not be verified. Day details are paused; other finance tools remain available."}</p>}
      {paged&&scope&&<div className="mt-3 flex flex-wrap items-center gap-2"
        aria-label="Complete spending heatmap month navigation">
        <button type="button" onClick={()=>changePage(heatmapShiftMonth(page,-1,scope))}
          disabled={page===scope.first} aria-label="Previous heatmap month"
          className="min-h-10 rounded-lg border border-slate-500 px-3 py-2 text-sm font-semibold disabled:opacity-40">
          <span aria-hidden="true">‹</span>
        </button>
        <label className="text-sm font-semibold">
          <span className="sr-only">Heatmap month</span>
          <input type="month" value={page} min={scope.first} max={scope.last}
            onChange={event=>changePage(event.target.value)}
            className="min-h-10 max-w-[170px] rounded-lg border border-slate-400 bg-white px-2 text-slate-900"/>
        </label>
        <button type="button" onClick={()=>changePage(heatmapShiftMonth(page,1,scope))}
          disabled={page===scope.last} aria-label="Next heatmap month"
          className="min-h-10 rounded-lg border border-slate-500 px-3 py-2 text-sm font-semibold disabled:opacity-40">
          <span aria-hidden="true">›</span>
        </button>
        <span className="text-xs font-medium opacity-80" role="status">
          {currentPageNumber} / {pageCount} months · {scope.first} — {scope.last}
        </span>
      </div>}
      {paged&&!scope?<p role="status" className="mt-4 text-sm opacity-75">
        {zh?"所选范围内没有有效日期记录。":"No dated records in the selected range."}
      </p>:<div className="mh-finance-calendar__grid" role="group"
        aria-label={zh?"财务热力日历":"Integrated finance heatmap calendar"}>
        {["sun","mon","tue","wed","thu","fri","sat"].map((day,index)=>
          <div key={day} className="mh-finance-calendar__weekday" aria-hidden="true">
            {(zh?["日","一","二","三","四","五","六"]:["S","M","T","W","T","F","S"])[index]}
          </div>)}
        {calendarCells.map((d,index)=>{
          if(!d)return <div key={"blank-"+index} aria-hidden="true" className="mh-finance-calendar__blank"/>;
          const intensity=d.amount>0?0.18+(d.amount/max)*0.72:0.06;
          const events=eventByDay.get(d.date)||[];
          const types=[...new Set(events.map(e=>e.kind))].slice(0,4);
          return <button key={d.date} type="button" disabled={Boolean(calendarResult.error)}
            title={d.date+": "+money(d.amount)+(calendarResult.error?" · events unavailable":" · "+events.length+" events")}
            aria-label={d.date+" · Spending "+money(d.amount)+(calendarResult.error?" · events unavailable":" · "+events.length+" financial events · Open daily details")}
            aria-haspopup="dialog" aria-expanded={selectedDate===d.date}
            onClick={event=>{heatmapTriggerRef.current=event.currentTarget;
              setSelectedOwner(ownerKey);setSelectedDate(d.date);}}
            className={"mh-cosmic-heat__day mh-finance-calendar__day text-center text-xs font-bold "+(d.amount>0?"is-active":"is-empty")}
            style={{"--mh-day-intensity":intensity}}>
            <span className="mh-finance-calendar__date">{d.date.slice(8)}</span>
            <span className="mh-finance-calendar__markers" aria-hidden="true">
              {types.map(type=><i key={type} className={"mh-finance-calendar__dot is-"+type}/>)}
            </span>
            <span className="mh-finance-calendar__amount">{d.amount>0?money(d.amount).replace("MYR","RM"):"–"}</span>
          </button>;
        })}
      </div>}
      <div className="mh-finance-calendar__legend" aria-label={zh?"日历标记说明":"Calendar event legend"}>
        {[["income",zh?"收入":"Income"],["claim-in",zh?"报销":"Claim received"],["claim-out",zh?"垫付":"Advance"],["transfer",zh?"转账":"Transfer"],["bill",zh?"待付账单":"Bill"],["expected",zh?"预计收入":"Expected"]].map(([type,caption])=>
          <span key={type}><i className={"mh-finance-calendar__dot is-"+type} aria-hidden="true"/>{caption}</span>)}
      </div>
      <FinanceHeatmapDayDetails
        open={Boolean(selectedDay)&&!calendarResult.error}
        date={selectedDate}
        records={detailRecords}
        events={calendarEvents}
        asOfDate={asOfDate}
        heatmapSpending={selectedDay?.amount??0}
        scopeLabel={label}
        triggerRef={heatmapTriggerRef}
        onClose={()=>setSelectedDate(null)}
      />
    </Card>
  );
}

function TopExpensesCard({ records, label, category, setCategory, expenseCategoryOptions, lockedCategory = false }) {
  return (
    <Card className="mh-cosmic-panel mh-cosmic-top5">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <h2 className="text-xl font-bold">Top 5 Highest Expenses</h2>
          <p className="mh-cosmic-top5__detail mt-1 text-sm text-slate-500">
            {label}{category !== "all" ? ` · ${category}` : ""}
          </p>
        </div>

        <select
          value={category}
          disabled={lockedCategory}
          onChange={(event) => setCategory(event.target.value)}
          className="mh-cosmic-top5__select rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold outline-none"
        >
          <option value="all">全部分类</option>
          {expenseCategoryOptions.map((item) => (
            <option key={item} value={item}>{formatCategoryLabel(item)}</option>
          ))}
        </select>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
        {records.length ? records.map((record, index) => (
          <div key={record.id} className="mh-cosmic-top5__record flex min-w-0 flex-col justify-between gap-2 rounded-xl bg-slate-50 p-3 text-sm ring-1 ring-slate-100">
            <div className="flex min-w-0 items-start gap-2">
              <span className="mh-cosmic-top5__rank flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white">
                {index + 1}
              </span>
              <div>
                <p className="mh-cosmic-top5__name break-words font-bold text-slate-900">{formatCategoryLabel(record.category)} · {recordMethod(record)}</p>
                <p className="mh-cosmic-top5__meta break-words text-xs text-slate-500">{record.date} · {record.note ? <span data-i18n-ignore>{record.note}</span> : "No note"}</p>
              </div>
            </div>
            <p className="mh-cosmic-top5__amount break-words text-right font-bold tabular-nums text-red-600">{money(record.amount)}</p>
          </div>
        )) : (
          <div className="mh-cosmic-top5__empty rounded-2xl bg-slate-50 p-6 text-center text-sm text-slate-500">
            No expense data for this category.
          </div>
        )}
      </div>
    </Card>
  );
}

function TodaySummaryCard({ stats }) {
  const balance = stats.income - stats.expense;

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Today Summary</h2>
          <p className="mt-1 text-sm text-slate-500">今日摘要 · {today()}</p>
        </div>
        <div className="rounded-2xl bg-slate-100 px-3 py-2 text-xl">📅</div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div className="rounded-2xl bg-green-50 p-3 ring-1 ring-green-100">
          <p className="text-xs font-semibold text-green-700">Today Income</p>
          <p className="mt-1 font-bold text-green-700">{money(stats.income)}</p>
        </div>

        <div className="rounded-2xl bg-red-50 p-3 ring-1 ring-red-100">
          <p className="text-xs font-semibold text-red-700">Today Expense</p>
          <p className="mt-1 font-bold text-red-700">{money(stats.expense)}</p>
        </div>

        <div className={`rounded-2xl p-3 ring-1 ${balance >= 0 ? "bg-slate-50 text-slate-800 ring-slate-100" : "bg-red-50 text-red-700 ring-red-100"}`}>
          <p className="text-xs font-semibold">Today Balance</p>
          <p className="mt-1 font-bold">{money(balance)}</p>
        </div>

        <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-100">
          <p className="text-xs font-semibold text-slate-500">Records</p>
          <p className="mt-1 font-bold text-slate-900">{stats.count}</p>
        </div>
      </div>

      <div className="mt-3 rounded-2xl bg-slate-50 p-3 text-sm ring-1 ring-slate-100">
        <p className="text-xs font-semibold text-slate-500">Top Category</p>
        <p className="mt-1 font-bold text-slate-900">{stats.topCategory || "No expense today"}</p>
      </div>
    </Card>
  );
}
function EditableCell({ value, field, recordType, recordVersion, onSave, categoryOptionsFor, methodOptionsFor }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [editSaveError,setEditSaveError]=useState("");

  useEffect(() => {
    // A cloud refresh must never erase a value that the user is actively typing.
    if (!editing) setDraft(value ?? "");
  }, [value, editing]);

  const savingRef = useRef(false);
  const openedRef = useRef(null);
  async function commit() {
    if(savingRef.current)return;
    const opened=openedRef.current;
    if(!opened||String(draft)===String(opened.value??"")){
      setEditSaveError("");setEditing(false);return;
    }
    savingRef.current=true;setEditSaveError("");
    try{
      const saved=await onSave(draft,opened.version);
      if(!saved)throw Error("Edit was not confirmed by the cloud. Review the latest record and retry.");
      setEditing(false);
    }catch(error){
      const msg=error?.message||"Finance edit not confirmed.";
      setEditSaveError(msg);
      localizedFinanceAlert(msg);
    }finally{savingRef.current=false;}
  }

  if (!editing) {
    return (
      <span
        data-i18n-ignore={field === "note" ? "" : undefined}
        className="cursor-pointer rounded px-1 py-0.5 hover:bg-slate-100"
        onClick={() => { savingRef.current = false; setEditSaveError(""); openedRef.current={value:value??"",version:recordVersion}; setDraft(value??""); setEditing(true); }}
      >
      {value ? (
  field === "category"
    ? formatCategoryLabel(value)
    : field === "amount"
      ? Number(value).toFixed(2)
      : value
) : (
  <span className="italic text-slate-400">—</span>
)}
      </span>
    );
  }

if (field === "category" || field === "method") {
  const baseList = field === "category" ? categoryOptionsFor(recordType) : methodOptionsFor(recordType);
  const list = value ? uniqueOptions(baseList, [value]) : baseList;

    return (
      <select
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        className="rounded border border-slate-300 px-1 py-0.5 text-xs outline-none"
      >
{list.map((x) => (
  <option key={x} value={x}>
    {field === "category" ? formatCategoryLabel(x) : x}
  </option>
))}
      </select>
    );
  }

  return (
    <input
      autoFocus
      type={field === "date" ? "date" : "text"}
      inputMode={field === "amount" ? "decimal" : "text"}
      value={draft}
      onFocus={(event) => { if (field === "amount") event.target.select(); }}
      title={field === "amount" ? "Enter normal RM amount: 100 means RM100.00" : undefined}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {if(e.key==="Enter"){e.preventDefault();commit();}}}
      className="rounded border border-slate-300 px-1 py-0.5 text-xs outline-none"
    />
  );
}
function TrendTooltip({ active, payload, records, category }) {
  if (!active || !payload || !payload.length) return null;
  const date = payload[0].payload.dateKey;
  const rows = records.filter((r) => r.type === "expense" && r.date === date).filter((r) => category === "all" || r.category === category);
  const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
  return (
    <div className="w-64 rounded-2xl bg-white p-3 text-sm shadow-xl ring-1 ring-slate-200">
      <p className="font-bold text-slate-800">{date}</p>
      <p className="text-xs font-bold text-blue-600">Expense: {money(total)}</p>
      <div className="mt-2 max-h-44 space-y-2 overflow-y-auto">
        {rows.length ? rows.map((r) => <div key={r.id} className="rounded-xl bg-slate-50 p-2 ring-1 ring-slate-100"><div className="flex justify-between gap-2"><div><p className="font-semibold text-slate-800">{r.category}</p><p className="text-xs text-slate-500">{recordMethod(r)} · {r.note ? <span data-i18n-ignore>{r.note}</span> : "No note"}</p></div><p className="font-bold text-blue-600">{money(r.amount)}</p></div></div>) : <p className="text-xs text-slate-500">No records.</p>}
      </div>
    </div>
  );
}

function AuthScreen() {
  const [mode, setMode] = useState("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const { error } = mode === "signUp"
      ? await supabase.auth.signUp({ email, password })
      : await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage(mode === "signUp" ? "Account created. You can sign in now." : "Signed in successfully.");
  }

  if (!hasSupabaseEnv) {
    return (
      <div className="mh-cosmic-auth min-h-screen bg-slate-50 p-6 text-slate-900">
        <div className="mx-auto mt-16 max-w-xl rounded-3xl bg-white p-8 shadow-sm ring-1 ring-red-200">
          <div className="mb-3 flex justify-end"><FinanceLanguageButton /></div>
          <h1 className="text-2xl font-bold text-red-700">Supabase is not configured</h1>
          <p className="mt-3 text-sm text-slate-600">This unapproved development build only allows the isolated MH Finance Test database. The live Finance App database is blocked. Please check the Preview environment variables.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mh-cosmic-auth min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mx-auto mt-16 max-w-md rounded-3xl bg-white p-8 shadow-sm ring-1 ring-slate-200">
        <div className="mb-3 flex justify-end"><FinanceLanguageButton /></div>
        <p className="text-sm font-medium text-slate-500">Personal Finance Dashboard</p>
        <h1 className="mt-2 text-3xl font-bold">记账可视化软件</h1>
        <p className="mt-2 text-sm text-slate-500">Sign in to sync your data across computer and phone.</p>
        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <label className="block">
            <span className="text-sm font-semibold text-slate-600">Email</span>
            <input value={email} onChange={(event) => setEmail(event.target.value)} type="email" required className="mt-1 w-full rounded-2xl border border-slate-200 px-4 py-3 outline-none" />
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-600">Password</span>
            <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" minLength={6} required className="mt-1 w-full rounded-2xl border border-slate-200 px-4 py-3 outline-none" />
          </label>
          <button disabled={busy} className="w-full rounded-2xl bg-slate-900 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">
            {busy ? "Please wait..." : mode === "signUp" ? "Create account" : "Sign in"}
          </button>
        </form>
        {message && <p className="mt-4 rounded-2xl bg-slate-50 p-3 text-sm text-slate-600 ring-1 ring-slate-100">{message}</p>}
        <button onClick={() => setMode(mode === "signUp" ? "signIn" : "signUp")} className="mt-4 w-full text-sm font-semibold text-slate-600 hover:text-slate-900">
          {mode === "signUp" ? "Already have an account? Sign in" : "No account yet? Create one"}
        </button>
      </div>
    </div>
  );
}

function FinanceVisualizerAppContent() {
  const { language } = useFinanceLanguage();
  const isChinese = language === "zh";
  const [session, setSession] = useState(null);
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [localToday, setLocalToday] = useState(today());
  const [dataLoading, setDataLoading] = useState(false);
  const [syncStatus, setSyncStatus] = useState("");
  const [records, setRecords] = useState([]);
  const [deletedRecords, setDeletedRecords] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [deletedTransfers, setDeletedTransfers] = useState([]);
  // Latest committed React view, for rejecting older responses arriving after
  // a newer Realtime refresh. This ref never writes to the database.
  const latestLedgerRef=useRef({records,deletedRecords,transfers,deletedTransfers});
  useEffect(()=>{
    latestLedgerRef.current={records,deletedRecords,transfers,deletedTransfers};
  },[records,deletedRecords,transfers,deletedTransfers]);
  const [undoTransfer, setUndoTransfer] = useState(null);
  const [monthRows, setMonthRows] = useState([]);
  const [budgetMonth, setBudgetMonth] = useState(monthNow());
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordsOpenSource, setRecordsOpenSource] = useState("card");
  // The Activity status banner opens the existing Activity Mode floating panel.
  const [activityOpenRequest, setActivityOpenRequest] = useState(0);
  const [openSplitRequest,setOpenSplitRequest]=useState(null);
  const [activityFilterId,setActivityFilterId]=useState("");
  function openSplitRecord(row){if(dataLoading||!initialDataReady){localizedFinanceAlert(isChinese?"正在核对云端数据，请刷新完成后重试。":"Cloud verification in progress. Retry after refresh.");return;}if(activities.find(a=>a.id===row.activityId)?.deletedAt){localizedFinanceAlert(isChinese?"此活动已删除。请先在活动回收站恢复。":"This Activity is deleted. Restore it from the Activity recycle bin first.");return;}setRecordsOpen(false);setOpenSplitRequest({activityId:row.activityId,splitId:row.splitId});setActivityOpenRequest(n=>n+1);}
  const activityStatusTriggerRef = useRef(null);
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const calculatorTriggerRef = useRef(null);
  const recordsTriggerRef = useRef(null);
  const recordsNavTriggerRef = useRef(null);
  const budgetTriggerRef = useRef(null);
  const spendingTrendTriggerRef = useRef(null);
  const balanceTrendTriggerRef = useRef(null);
  const [budgetDraftDirty, setBudgetDraftDirty] = useState(false);
  const [forecastPlans, setForecastPlans] = useState([]);
  const [openingBalances, setOpeningBalances] = useState({});
  const [savingsGoals, setSavingsGoals] = useState([]);
  const [savedFilters, setSavedFilters] = useState([]);
  const [activities,setActivities]=useState([]);
  const [activityLinks,setActivityLinks]=useState([]);
  const [splitEntries,setSplitEntries]=useState([]);
  const [splitForActivity,setSplitForActivity]=useState(null);
  const [splitDraft,setSplitDraft]=useState(newActivitySplitDraft);
  const [splitBusy,setSplitBusy]=useState(false);
  const [splitSafetyOwner,setSplitSafetyOwner]=useState(null);
  const [atomicExpenseOwner,setAtomicExpenseOwner]=useState(null);
  const atomicExpenseEnabled=isActivityProtocolEnvironment&&!!user?.id&&atomicExpenseOwner===user.id;
  const splitSafetyEnabled=isActivityProtocolEnvironment&&!!user?.id&&splitSafetyOwner===user.id;
  // Refresh on reconnect/focus as well as login. A transient probe failure
  // cannot revoke an already observed capability and silently downgrade writes.
  useEffect(()=>{
    const owner=user?.id;let active=true,sequence=0;
    setAtomicExpenseOwner(null);setSplitSafetyOwner(null);
    if(!isActivityProtocolEnvironment||!owner||!supabase)return;
    const refresh=async()=>{const n=++sequence;const [atomic,split]=await Promise.all([probeAtomicActivityExpenseCapability(supabase,owner),probeActivitySplitSafetyCapability(supabase,owner)]);
      if(!active||n!==sequence||liveUserIdRef.current!==owner)return;
      if(atomic==="ready")setAtomicExpenseOwner(owner);
      if(split==="ready")setSplitSafetyOwner(owner);
    };
    const visible=()=>{if(!document.hidden)void refresh();};
    void refresh();window.addEventListener("online",refresh);window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",visible);
    const timer=window.setInterval(visible,60000);
    return()=>{active=false;window.clearInterval(timer);window.removeEventListener("online",refresh);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",visible);};
  },[isActivityProtocolEnvironment,user?.id]);
  const splitPendingRef=useRef(false);
  const [claims,setClaims]=useState([]);
  const [claimRepayments,setClaimRepayments]=useState([]);
  const [claimOpenRequest,setClaimOpenRequest]=useState(null);
  // Stage 2 separate, per-account planning/review/check data; no transaction table writes.
  const [recurringBills, setRecurringBills] = useState([]);
  const [reviewState, setReviewState] = useState({threshold:500,decisions:[]});
  const [accountChecks, setAccountChecks] = useState([]);
  const [stage2ToolRequest,setStage2ToolRequest] = useState(null);
  const [advancedFilter, setAdvancedFilter] = useState(null);
  const [undoDeleted, setUndoDeleted] = useState(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [syncProgress, setSyncProgress] = useState("");
  const [settingsVersion, setSettingsVersion] = useState(null);
  const [initialDataReady, setInitialDataReady] = useState(false);
  const [verifiedDataOwnerId,setVerifiedDataOwnerId]=useState(null);
  const [mountedDataOwnerId,setMountedDataOwnerId]=useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const dataToolTriggerRef=useRef(null);
  const budgetsRef = useRef(DEFAULT_BUDGETS);
  const settingsVersionRef = useRef(null);
  const settingsQueueRef = useRef(Promise.resolve());
  const budgetSaveTimerRef = useRef(null);
  const pendingBudgetTemplateRef = useRef(null);
  const pendingBudgetBaselineRef = useRef(null);
  const recordsLoadCounterRef = useRef(0);
  const activeCloudReadRef=useRef(null);
  const ledgerMutationEpochRef=useRef(0);
  const markLedgerWriteConfirmed=()=>{ledgerMutationEpochRef.current+=1;};
  const liveUserIdRef = useRef(null);
  const undoTimeoutRef = useRef(null);
  const undoTransferTimeoutRef = useRef(null);
  const pendingTransfersRef = useRef(new Set());
  const transferCreationPendingRef = useRef(false);
  const recordCreationPendingRef = useRef(false);
  const [recordSaving,setRecordSaving]=useState(false);
  const pendingBillPaymentsRef = useRef(new Set());
  const reconciliationPendingRef = useRef(false);
  const activityPendingRef=useRef(false);
  const activityLinkPendingRef=useRef(new Set());
  const confirmedCustomOptionsRef = useRef(DEFAULT_CUSTOM_OPTIONS);
  const pendingRecordsRef = useRef(new Set());
  const reloadDebounceRef = useRef(null);
  const [budgets, setBudgets] = useState(DEFAULT_BUDGETS);
  const [budgetTemplateSaveStatus, setBudgetTemplateSaveStatus] = useState("saved");
  const [customOptions, setCustomOptions] = useState(DEFAULT_CUSTOM_OPTIONS);
  const [form, setForm] = useState({ type: "expense", amount: "", category: "饮食", method: "TNG", note: "", date: today() });
  const [fxCurrency,setFxCurrency]=useState("MYR");
  const [fxForeignAmount,setFxForeignAmount]=useState("");
  const [fxQuote,setFxQuote]=useState(null);
  const [fxEditingId,setFxEditingId]=useState(null);
  // Clear all unsaved FX input on account switch; restore ONLY the currency
  // code preferred by this account on this browser. Do not reuse a prior
  // account's amount, exchange rate or editing draft.
  useEffect(()=>{
    setFxCurrency(readFxCurrencyPreference(user?.id,localStorage));
    setFxForeignAmount("");setFxQuote(null);setFxEditingId(null);
  },[user?.id]);
  const fxEditTriggerRef=useRef(null);
  const openFxEdit=(record,trigger)=>{fxEditTriggerRef.current=trigger||null;setFxEditingId(record.id);};
  const [transferForm, setTransferForm] = useState({
  fromMethod: "BANK",
  toMethod: "TNG",
  amount: "0.00",
  note: "",
  date: today(),
});
  const [deleteOptionPanel, setDeleteOptionPanel] = useState({ kind: "", type: "" });
  const [calculationText, setCalculationText] = useState("");
  const [amountEntryMode, setAmountEntryMode] = useState("rm");
  const [calculationResult, setCalculationResult] = useState(null);
  const [filterMode, setFilterMode] = useState("month");
  const [selectedMonth, setSelectedMonth] = useState(monthNow());
  const [selectedYear, setSelectedYear] = useState(yearNow());
  const [keyword, setKeyword] = useState("");
  const [categoryFilterKey, setCategoryFilterKey] = useState("all");
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false);
  const [textSearchOpen, setTextSearchOpen] = useState(false);
  const categoryPickerTriggerRef = useRef(null);
  const [selectedPieCategory, setSelectedPieCategory] = useState(null);
  const [trendCategory, setTrendCategory] = useState("all");
  const [expandedTrend, setExpandedTrend] = useState(null);
  const [topExpenseCategory, setTopExpenseCategory] = useState("all");
  const [soundEnabled, setSoundEnabled] = useState(() => localStorage.getItem(SOUND_KEY) !== "false");
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [coinRainTrigger, setCoinRainTrigger] = useState(0);
  const [incomeCoinTrigger, setIncomeCoinTrigger] = useState(0);
  const [openDates, setOpenDates] = useState({});
  // Custom card content is private to the signed-in account on this browser.
  // Preserve legacy global keys without reading, deleting or assigning them
  // to another account; never leak user A's card to user B.
  const [personalCard, setPersonalCard] = useState({ owner: null, text: "", image: "" });
  const customCardText = personalCard.owner === user?.id ? personalCard.text : "";
  const customCardImage = personalCard.owner === user?.id ? personalCard.image : "";
  const setCustomCardText = value => setPersonalCard(previous => ({
    owner: user?.id || null,
    text: typeof value === "function" ? value(previous.owner === user?.id ? previous.text : "") : value,
    image: previous.owner === user?.id ? previous.image : "",
  }));
  const setCustomCardImage = value => setPersonalCard(previous => ({
    owner: user?.id || null,
    text: previous.owner === user?.id ? previous.text : "",
    image: typeof value === "function" ? value(previous.owner === user?.id ? previous.image : "") : value,
  }));
  const [balanceLimitPreference,setBalanceLimitPreference]=useState({
    owner:null,value:DEFAULT_FINANCE_BALANCE_ALERT,
  });
  const balanceLimit=balanceLimitPreference.owner===user?.id
    ?balanceLimitPreference.value:DEFAULT_FINANCE_BALANCE_ALERT;
  const setBalanceLimit=value=>setBalanceLimitPreference({
    owner:user?.id||null,value:typeof value==="function"?value(balanceLimit):value,
  });
  useEffect(()=>{
    const owner=user?.id||null;
    setBalanceLimitPreference({owner,
      value:readFinanceBalanceAlert(owner,typeof localStorage==="undefined"?null:localStorage)});
  },[user?.id]);

  useEffect(() => {
    // Refresh date-sensitive views at local midnight even if the tab stays open.
    let lastDay = today();
    const checkDate = () => {
      const next = today();
      if (next === lastDay) return;
      const prior = lastDay;
      lastDay = next;
      setLocalToday(next);
      setForm((v) => v.date === prior ? { ...v, date: next } : v);
      setTransferForm((v) => v.date === prior ? { ...v, date: next } : v);
      setSelectedMonth((v) => v === prior.slice(0,7) ? next.slice(0,7) : v);
      setBudgetMonth((v) => v === prior.slice(0,7) ? next.slice(0,7) : v);
      setSelectedYear((v) => v === prior.slice(0,4) ? next.slice(0,4) : v);
    };
    const id = window.setInterval(checkDate, 30000);
    window.addEventListener("focus", checkDate);
    document.addEventListener("visibilitychange", checkDate);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", checkDate);
      document.removeEventListener("visibilitychange", checkDate);
    };
  }, []);

  useEffect(() => {
    if (!hasSupabaseEnv) {
      setAuthLoading(false);
      return;
    }
    let mounted = true;
    let authEventSeen = false;
    supabase.auth.getSession().then(({ data, error }) => {
      // getSession can resolve AFTER an auth event; never roll the UI back
      // to a former account because an earlier request returned late.
      if (!mounted || authEventSeen) return;
      if (error) setSyncStatus(error.message);
      liveUserIdRef.current = data.session?.user?.id || null;
      setSession(data.session || null);
      setUser(data.session?.user || null);
      setAuthLoading(false);
    }).catch((error) => {
      if (mounted && !authEventSeen) { setSyncStatus(error.message); setAuthLoading(false); }
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      authEventSeen = true;
      liveUserIdRef.current = nextSession?.user?.id || null;
      setSession(nextSession || null);
      setUser(nextSession?.user || null);
      setAuthLoading(false);
    });
    return () => { mounted = false; listener.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (user) {
      liveUserIdRef.current = user.id;
      setVerifiedDataOwnerId(null);
      setInitialDataReady(false);
      loadCloudData();
    } else {
      setVerifiedDataOwnerId(null);setMountedDataOwnerId(null);
      recordsLoadCounterRef.current += 1;
      liveUserIdRef.current = null;
      settingsVersionRef.current = null;
      budgetsRef.current = DEFAULT_BUDGETS;
      setInitialDataReady(false);
      setRecords([]);
      setDeletedRecords([]);
      setTransfers([]);
      setDeletedTransfers([]);
      setMonthRows([]);
      setForecastPlans([]);
      setOpeningBalances({});
      setSavingsGoals([]);
      setSavedFilters([]);
      setActivities([]);setActivityLinks([]);setSplitEntries([]);setActivityFilterId("");setOpenSplitRequest(null);setSplitForActivity(null);setSplitDraft(newActivitySplitDraft());
      setClaims([]);setClaimRepayments([]);setClaimOpenRequest(null);
      setRecurringBills([]);
      setStage2ToolRequest(null);
      setReviewState({threshold:500,decisions:[]});
      setAccountChecks([]);
      setAdvancedFilter(null);
      setUndoTransfer(null);
      pendingBudgetTemplateRef.current = null;
      pendingBudgetBaselineRef.current = null;
      setBudgetTemplateSaveStatus("saved");
      setBudgets(DEFAULT_BUDGETS);
      confirmedCustomOptionsRef.current = DEFAULT_CUSTOM_OPTIONS;
      setCustomOptions(DEFAULT_CUSTOM_OPTIONS);
      setUndoDeleted(null);
      setSettingsVersion(null);
    }
    return () => {
      recordsLoadCounterRef.current += 1;
      clearTimeout(reloadDebounceRef.current);
      clearTimeout(budgetSaveTimerRef.current);
      clearTimeout(undoTimeoutRef.current);
      clearTimeout(undoTransferTimeoutRef.current);
    };
  }, [user?.id]);

  // Realtime is a change notification; always refetch verified pages after a change.
  // Reconnect/focus reconciliation covers missed events during sleep or network loss.
  useEffect(() => {
    if (!user || !supabase) return;
    const accountId = user.id;
    const scheduleRefresh = () => {
      if (liveUserIdRef.current !== accountId) return;
      clearTimeout(reloadDebounceRef.current);
      const refreshWhenIdle=()=>{
        if(liveUserIdRef.current!==accountId)return;
        if(isActivityProtocolEnvironment&&activeCloudReadRef.current!==null){reloadDebounceRef.current=setTimeout(refreshWhenIdle,350);return;}
        loadCloudData({ background: true });
      };
      reloadDebounceRef.current=setTimeout(refreshWhenIdle,350);
    };
    const channel = supabase.channel("finance-updates-" + accountId);
    for (const table of ["records", "transfers", "user_settings", "monthly_budgets", "finance_activities", "finance_activity_links", "finance_claims", "finance_claim_repayments"]) {
      channel.on("postgres_changes", {
        event: "*", schema: "public", table, filter: "user_id=eq." + accountId,
      }, scheduleRefresh);
    }
    if(isActivityProtocolEnvironment)channel.on("postgres_changes",{event:"*",schema:"public",table:"finance_activity_split_entries",filter:"user_id=eq."+accountId},scheduleRefresh);
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") scheduleRefresh();
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        setSyncStatus("Live sync interrupted — reconnecting; refresh when online.");
      }
    });
    const onFocus = () => scheduleRefresh();
    const onOnline = () => scheduleRefresh();
    const onVisibility = () => { if (!document.hidden) scheduleRefresh(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    const interval = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) scheduleRefresh();
    }, 120000);
    return () => {
      clearTimeout(reloadDebounceRef.current);
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
      supabase.removeChannel(channel);
    };
  }, [user?.id]);

  useEffect(() => localStorage.setItem(SOUND_KEY, String(soundEnabled)), [soundEnabled]);
  // Save only current signed-in account. An old user's stale state cannot
  // overwrite a new user's alert level during auth transitions.
  useEffect(()=>{
    if(!user?.id||balanceLimitPreference.owner!==user.id)return;
    saveFinanceBalanceAlert(user.id,balanceLimitPreference.value,localStorage);
  },[user?.id,balanceLimitPreference]);
  useEffect(() => {
    if (!user?.id) {
      setPersonalCard({owner:null,text:"",image:""});
      return;
    }
    const id = user.id;
    try {
      setPersonalCard({
        owner:id,
        text:localStorage.getItem(CUSTOM_CARD_TEXT_KEY + ":" + id) || "",
        image:localStorage.getItem(CUSTOM_CARD_IMAGE_KEY + ":" + id) || "",
      });
    } catch {
      setPersonalCard({owner:id,text:"",image:""});
    }
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || personalCard.owner !== user.id) return;
    try {
      localStorage.setItem(CUSTOM_CARD_TEXT_KEY + ":" + user.id, personalCard.text);
      if (personalCard.image)
        localStorage.setItem(CUSTOM_CARD_IMAGE_KEY + ":" + user.id, personalCard.image);
      else
        localStorage.removeItem(CUSTOM_CARD_IMAGE_KEY + ":" + user.id);
    } catch {
      // Never remove a previously persisted card on a quota failure.
      localizedFinanceAlert("Card content could not be stored on this device. Please use a smaller image.");
    }
  }, [user?.id, personalCard]);

useEffect(() => {
  setForm((previous) => {
    const categoryList = categoryOptionsFor(previous.type);
    const methodList = methodOptionsFor(previous.type);

    return {
      ...previous,
      category: categoryList.includes(previous.category) ? previous.category : categoryList[0],
      method: methodList.includes(previous.method) ? previous.method : methodList[0],
    };
  });
}, [form.type, customOptions]);

  async function loadCloudData({ background = false } = {}) {
    const accountId=user?.id;
    if(!accountId||!supabase)return;
    const requestId=++recordsLoadCounterRef.current;
    activeCloudReadRef.current=requestId;
    const isCurrent=()=>requestId===recordsLoadCounterRef.current&&liveUserIdRef.current===accountId;
    if(!background)setInitialDataReady(false);
    setDataLoading(true);setSyncProgress("");
    setSyncStatus(background?"Refreshing finance data...":"Loading complete cloud data...");
    try {
      const snapshot=await loadSnapshotAfterWriteStability(
        ()=>fetchFinanceSnapshot(supabase,accountId,(loaded,total,table)=>{
          if(isCurrent())setSyncProgress(table+": "+loaded+" / "+total);
        },{atomicTest:isActivityProtocolEnvironment}),
        ()=>ledgerMutationEpochRef.current,isCurrent
      );
      if(!snapshot||!isCurrent())return;
      setRecords(snapshot.records);
      setDeletedRecords(snapshot.deletedRecords);
      setTransfers(snapshot.transfers);
      setDeletedTransfers(snapshot.deletedTransfers);
      setMonthRows(snapshot.monthRows);
      const settingsRow=snapshot.settingsRow;
      const nextBudgets=settingsRow?.category_budgets
        ? {...DEFAULT_BUDGETS,...settingsRow.category_budgets}
        : DEFAULT_BUDGETS;
      budgetsRef.current=nextBudgets;setBudgets(nextBudgets);
      const loadedOptions = settingsRow?.custom_options
        ? {...DEFAULT_CUSTOM_OPTIONS,...settingsRow.custom_options}
        : DEFAULT_CUSTOM_OPTIONS;
      confirmedCustomOptionsRef.current = loadedOptions;
      setCustomOptions(loadedOptions);
      setForecastPlans(Array.isArray(settingsRow?.forecast_plans)?settingsRow.forecast_plans:[]);
      setOpeningBalances(settingsRow?.opening_balances || {});
      setSavingsGoals(validateSavingsGoals(settingsRow?.savings_goals || []));
      setSavedFilters(validateSavedFilters(settingsRow?.saved_filters || []));
      setActivities(snapshot.activities);setActivityLinks(snapshot.activityLinks);
      setSplitEntries(snapshot.splitEntries??[]);
      setClaims(snapshot.claims);setClaimRepayments(snapshot.repayments);
      setRecurringBills(validateBills(settingsRow?.recurring_bills || []));
      setReviewState(validateReviewState(settingsRow?.review_state || {threshold:500,decisions:[]}));
      setAccountChecks(validateAccountChecks(settingsRow?.account_checks || []));
      const version=settingsRow?Number(settingsRow.version||1):null;
      settingsVersionRef.current=version;setSettingsVersion(version);
      setSyncStatus("Cloud synced — all records loaded");
      setVerifiedDataOwnerId(accountId);setMountedDataOwnerId(accountId);
      setSyncProgress("");setInitialDataReady(true);setDataLoading(false);
      // Apply the entire verified snapshot synchronously. Receipt hashing is
      // post-commit and cannot delay or overwrite the verified ledger.
      if(isActivityProtocolEnvironment&&!splitPendingRef.current){try{
        // Read only here: marker migration/release belongs inside the write lock.
        const pendingSplit=readPendingActivitySplit(accountId,localStorage)??readPendingActivitySplit(accountId,sessionStorage);
        const entry=pendingSplit&&snapshot.splitEntries?.find(x=>x.id===pendingSplit.id);
        if(entry)void activitySplitPendingMatches(accountId,entry,pendingSplit,crypto).then(ok=>{
          if(ok&&isCurrent()&&!splitPendingRef.current)setSyncStatus("Prior split save confirmed — retry the same draft to acknowledge, or review history before a different save.");
        }).catch(()=>{});
      }catch{/* verified snapshot remains usable */}}
      return snapshot;
    }catch(error){
      if(!isCurrent())return;
      // A failed background refresh means the cached figures may be stale.
      // Hide the dashboard rather than presenting previous totals as verified.
      setVerifiedDataOwnerId(null);setInitialDataReady(false);
      setSyncStatus("Cloud sync failed: "+(error.message||"unknown error")+". Totals hidden until cloud data is verified.");
      setSyncProgress("");setDataLoading(false);
    }finally{if(activeCloudReadRef.current===requestId)activeCloudReadRef.current=null;}
  }

  // Settings writes are serialized, version-checked, and patch only one field.
  // This prevents a budget update from overwriting someone else's custom-options edits.
  function queueSettingsField(column, value) {
    const accountId = user?.id;
    if (!accountId) return Promise.resolve(false);
    settingsQueueRef.current = settingsQueueRef.current.catch(() => false).then(async () => {
      if (liveUserIdRef.current !== accountId) return false;
      const currentVersion = settingsVersionRef.current;
      let request;
      if (currentVersion === null) {
        request = supabase.from("user_settings").insert({ user_id: accountId, [column]: value });
      } else {
        request = supabase.from("user_settings")
          .update({ [column]: value })
          .eq("user_id", accountId)
          .eq("version", currentVersion);
      }
      try {
        const { data, error } = await request.select("version").maybeSingle();
        if (liveUserIdRef.current !== accountId) return false;
        if (error) throw error;
        if (!data) {
          setSyncStatus("Settings conflict — another device updated settings; reloading.");
          await loadCloudData({ background: true });
          localizedFinanceAlert("Settings were changed on another device. Your change was not saved. Latest settings have been loaded.");
          return false;
        }
        const nextVersion = Number(data.version);
        markLedgerWriteConfirmed();
        settingsVersionRef.current = nextVersion;
        setSettingsVersion(nextVersion);
        setSyncStatus("Settings synced");
        return true;
      } catch (error) {
        setSyncStatus("Settings not saved: " + error.message + ". Please retry.");
        return false;
      }
    });
    return settingsQueueRef.current;
  }

  async function saveOpeningBalances(next) {
    const ok = await queueSettingsField("opening_balances", next);
    if (ok && liveUserIdRef.current === user?.id) setOpeningBalances(next);
    return ok;
  }

  async function saveSavingsGoals(next, expectedSnapshot) {
    if (JSON.stringify(savingsGoals) !== expectedSnapshot) return false;
    const verified = validateSavingsGoals(next);
    const accountId = user?.id;
    const ok = await queueSettingsField("savings_goals", verified);
    if (ok && liveUserIdRef.current === accountId) setSavingsGoals(verified);
    return ok;
  }

  async function saveSavedFilters(next, expectedSnapshot) {
    if (JSON.stringify(savedFilters) !== expectedSnapshot) return false;
    const verified = validateSavedFilters(next);
    const accountId = user?.id;
    const ok = await queueSettingsField("saved_filters", verified);
    if (ok && liveUserIdRef.current === accountId) setSavedFilters(verified);
    return ok;
  }

  // Stage 3 metadata writes never mutate a historical Income/Expense row.
  const activityReady=()=>!!user?.id&&!!supabase&&initialDataReady&&!dataLoading&&liveUserIdRef.current===user.id;
  async function startActivity(draft){
    if(!activityReady()||activityPendingRef.current)throw Error("Activity data not ready.");
    activityPendingRef.current=true;const owner=user.id;
    try{
      const created=await createFinanceActivity(supabase,owner,draft,today());
      if(liveUserIdRef.current!==owner)throw Error("Account changed.");
      if(isActivityProtocolEnvironment)markLedgerWriteConfirmed();
      setActivities(rows=>rows.some(a=>a.id===created.id)?rows:[created,...rows]);return created;
    }catch(e){if(liveUserIdRef.current===owner)await loadCloudData({background:true});throw e;}
    finally{activityPendingRef.current=false;}
  }
  async function trashActivity(activity,remove){
    if(!isActivityProtocolEnvironment||!activityReady()||activityPendingRef.current||splitPendingRef.current||recordCreationPendingRef.current)throw Error("Wait for verified Activity data before changing Activity");
    activityPendingRef.current=true;const owner=user.id;
    try{
      const saved=await setFinanceActivityDeletedTest(supabase,owner,activity,remove);
      if(liveUserIdRef.current!==owner)throw Error("Account changed");
      markLedgerWriteConfirmed();
      const refreshed=await loadCloudData({background:true});
      if(liveUserIdRef.current!==owner)throw Error("Account changed");
      if(!refreshed?.activities?.some(a=>a.id===saved.id&&a.version===saved.version))throw Error("Activity saved, but cloud refresh not confirmed. Refresh before retrying.");
      if(remove&&activityFilterId===activity.id){setActivityFilterId("");setFilterMode("month");}
      return saved;
    }catch(e){if(liveUserIdRef.current===owner)await loadCloudData({background:true});throw e;}
    finally{activityPendingRef.current=false;}
  }
  async function changeActivity(activity,changes){
    if(!activityReady()||activityPendingRef.current)throw Error("Activity data not ready.");
    activityPendingRef.current=true;const owner=user.id;
    try{
      const saved=await updateFinanceActivity(supabase,owner,activity,changes);
      if(liveUserIdRef.current!==owner)throw Error("Account changed.");
      if(isActivityProtocolEnvironment)markLedgerWriteConfirmed();
      setActivities(rows=>rows.map(a=>a.id===saved.id?saved:a));return saved;
    }catch(e){if(liveUserIdRef.current===owner)await loadCloudData({background:true});throw e;}
    finally{activityPendingRef.current=false;}
  }
  async function associateActivityExpense(recordId,activityId){
    const owner=user?.id,key=String(recordId);
    if(!activityReady()||activityLinkPendingRef.current.has(key))throw Error("Activity link busy.");
    const row=records.find(r=>String(r.id)===key);
    if(!row||row.type!=="expense"||row.deleted_at)throw Error("Only saved Expenses may be tagged.");
    activityLinkPendingRef.current.add(key);
    try{
      const saved=await linkFinanceExpense(supabase,owner,key,activityId);
      if(liveUserIdRef.current!==owner)throw Error("Account changed.");
      if(isActivityProtocolEnvironment)markLedgerWriteConfirmed();
      setActivityLinks(rows=>[...rows.filter(r=>r.recordId!==key),saved]);return saved;
    }catch(e){if(liveUserIdRef.current===owner)await loadCloudData({background:true});throw e;}
    finally{activityLinkPendingRef.current.delete(key);}
  }
  async function detachActivityExpense(link){
    if(!activityReady()||activityLinkPendingRef.current.has(link.recordId))throw Error("Activity link busy.");
    const owner=user.id;activityLinkPendingRef.current.add(link.recordId);
    try{
      const saved=await unlinkFinanceExpense(supabase,owner,link);
      if(liveUserIdRef.current!==owner)throw Error("Account changed.");
      if(isActivityProtocolEnvironment)markLedgerWriteConfirmed();
      setActivityLinks(rows=>rows.map(r=>r.id===saved.id?saved:r));return saved;
    }catch(e){if(liveUserIdRef.current===owner)await loadCloudData({background:true});throw e;}
    finally{activityLinkPendingRef.current.delete(link.recordId);}
  }

  async function saveStage2Field(column, next, baseline) {
    const accountId = user?.id;
    const verify = column === "recurring_bills" ? validateBills
      : column === "review_state" ? validateReviewState
      : column === "account_checks" ? validateAccountChecks : null;
    if (!verify || !accountId) return false;
    const current = column === "recurring_bills" ? recurringBills
      : column === "review_state" ? reviewState : accountChecks;
    if (JSON.stringify(current) !== baseline) return false;
    const normalized = verify(next);
    const ok = await queueSettingsField(column, normalized);
    if (!ok || liveUserIdRef.current !== accountId) return false;
    if (column === "recurring_bills") setRecurringBills(normalized);
    else if (column === "review_state") setReviewState(normalized);
    else setAccountChecks(normalized);
    return true;
  }

  async function confirmStage2BillPayment({billId,due}) {
    const accountId=user?.id;
    if(!accountId||!supabase||!initialDataReady||dataLoading||
      liveUserIdRef.current!==accountId) return {completed:false,error:"Verified cloud data is not ready."};
    const operationKey=accountId+":"+billId+":"+due;
    if(pendingBillPaymentsRef.current.size>0)
      return {completed:false,error:"Another bill payment is already being processed. Finish it before confirming the next bill."};
    pendingBillPaymentsRef.current.add(operationKey);
    let recordSaved=false;
    try{
      // Validate against the complete owner-scoped snapshot first.
      const bill=checkBillPaymentEligibility(recurringBills,billId,due,records,today());
      if(!expenseCategoryOptions.includes(bill.category) ||
        !expenseMethodOptions.includes(canonicalFinanceMethod(bill.method))) {
        throw Error("This bill's Category or Method is no longer available. Edit the bill plan before paying.");
      }
      const baseline=JSON.stringify(recurringBills);
      const {record}=await createBillPaymentExpense(supabase,accountId,bill,due,today(),crypto);
      markLedgerWriteConfirmed();
      recordSaved=true; // only after DB acknowledges a real, matching, non-deleted Expense
      if(liveUserIdRef.current!==accountId) return {completed:false,recordSaved:true};
      setRecords(rows=>rows.some(r=>String(r.id)===String(record.id))?rows:[record,...rows]);
      const paid=withBillOccurrence(recurringBills,billId,due,{status:"paid",recordId:String(record.id)});
      // A settings conflict may occur between INSERT and this independent field update.
      // Fail closed: show partial success and let user RETRY using the SAME stable request ID.
      const linked=await saveStage2Field("recurring_bills",paid,baseline);
      if(!linked||liveUserIdRef.current!==accountId){
        setSyncStatus("Bill Expense saved; bill status not confirmed. Refresh before retry.");
        return {completed:false,recordSaved:true,recordId:String(record.id)};
      }
      // A fixed bill is also a real Expense. During an active trip, attach
      // its existing record ID; never create an additional Expense.
      const billActivity=activeActivity(activities);
      if(billActivity){
        try{
          const stillActive=await currentActiveActivity(supabase,accountId,billActivity.id);
          if(stillActive&&liveUserIdRef.current===accountId){
            const tag=await linkFinanceExpense(supabase,accountId,String(record.id),billActivity.id);
            if(liveUserIdRef.current===accountId)
              setActivityLinks(rows=>[...rows.filter(r=>r.recordId!==tag.recordId),tag]);
          }
        }catch(tagError){
          if(liveUserIdRef.current===accountId)
            localizedFinanceAlert("Bill Expense was saved, but Activity tag failed. Attach that saved Expense manually in Activity Mode; do not confirm the payment again.");
        }
      }
      setSyncStatus("Recurring bill paid and Expense saved to cloud");
      return {completed:true,recordSaved:true,recordId:String(record.id)};
    }catch(error){
      if(liveUserIdRef.current===accountId) {
        setSyncStatus("Bill confirmation needs review: "+(error?.message||"unknown error"));
      }
      return {completed:false,recordSaved,error:error?.message||String(error)};
    }finally{pendingBillPaymentsRef.current.delete(operationKey);}
  }

  async function executeStage2Reconciliation(plan) {
    const accountId=user?.id;
    if(reconciliationPendingRef.current||transferCreationPendingRef.current||
       !accountId||!initialDataReady||dataLoading||liveUserIdRef.current!==accountId){
      return {completed:false,error:"Cloud data is not verified, or a Transfer is already being saved."};
    }
    reconciliationPendingRef.current=true;
    let count=0;
    try{
      // Recreate the exact same plan from the current verified dashboard.
      // Never trust an arbitrary plan from UI as permission to write Transfers.
      const actual=Object.fromEntries(plan.rows.map(row=>[row.method,row.actual]));
      const validated=planReconciliationTransfers(methodBalances,actual);
      if(JSON.stringify(validated)!==JSON.stringify(plan)||!validated.transfers.length){
        throw Error("The reconciliation plan changed. Recheck actual account balances.");
      }
      for(let i=0;i<validated.transfers.length;i++){
        if(liveUserIdRef.current!==accountId)throw Error("Account changed during reconciliation.");
        // Full count-verified read, including soft-deleted rows, before each INSERT.
        // Compare all accounts with the ledger expected after our preceding steps.
        const latest=await fetchFinanceSnapshot(supabase,accountId,undefined,{atomicTest:isActivityProtocolEnvironment});
        // Compare the SAME as-of-date cash ledger used by Dashboard preview.
        // Future-dated records/transfers exist in cloud history but are not yet cash.
        const remote=withActivitySplitMethodBalances(withClaimMethodBalances(calculateMethodBalances(
          latest.records.filter(r=>r.date<=localToday).map(r=>({...r,method:recordMethod(r)})),
          latest.transfers.filter(t=>t.date<=localToday),
          accountMethodOptions,latest.settingsRow?.opening_balances||{},normalizeMethodForBalance
        ),claimCashMovements(latest.claims,latest.repayments),localToday,normalizeMethodForBalance),projectActivitySplitReadOnly(latest.splitEntries??[],localToday),normalizeMethodForBalance);
        const expected=new Map(validated.rows.map(r=>[r.method,Math.round(r.ledger*100)]));
        for(const prior of validated.transfers.slice(0,i)){
          const sen=Math.round(prior.amount*100);
          expected.set(prior.fromMethod,(expected.get(prior.fromMethod)||0)-sen);
          expected.set(prior.toMethod,(expected.get(prior.toMethod)||0)+sen);
        }
        const remoteMap=new Map(remote.map(r=>[r.method,Math.round(r.balance*100)]));
        if(remote.length!==expected.size||
          [...expected].some(([method,sen])=>remoteMap.get(method)!==sen)){
          throw Error("Cloud balances changed since the preview. Review current Transfers and recompute; no further Transfers were inserted.");
        }
        const answer=await writeReconciliationTransfer(supabase,accountId,validated,today(),i,crypto);
        if(liveUserIdRef.current!==accountId)throw Error("Account changed during saving.");
        setTransfers(rows=>rows.some(r=>String(r.id)===String(answer.transfer.id))
          ?rows:[answer.transfer,...rows]);
        markLedgerWriteConfirmed();
        count++;
      }
      setSyncStatus("Reconciliation Transfers saved: "+count);
      await loadCloudData({background:true});
      return {completed:true,count};
    }catch(error){
      setSyncStatus("Reconciliation stopped after "+count+" confirmed Transfers: "+(error?.message||"unknown"));
      // Partial batches must never be silently rolled back or repeated with
      // fresh request keys. Refresh shows the real confirmed transfers.
      await loadCloudData({background:true});
      return {completed:false,count,error:
        "Stopped after "+count+" confirmed Transfers. Check Transfer History; "+(error?.message||"refresh required")};
    }finally{reconciliationPendingRef.current=false;}
  }

  // Stage 2.4: both sources open one shared floating reconciliation popup.
  // All existing settings, planned Transfers and record-writing callbacks stay in App.
  function openStage2AccountCheck(method=null,source=null) {
    if(!initialDataReady||dataLoading)return;
    setStage2ToolRequest({type:"accounts",method,source});
  }
  function openStage2DockTool(type,source) {
    if(!initialDataReady||dataLoading)return;
    if(type==="accounts"){openStage2AccountCheck(null,source);return;}
    if(type!=="bill"&&type!=="review")return;
    setStage2ToolRequest({type,source});
  }

  function prefillStage2Record(next) {
    const type = next?.type;
    if (!["income","expense"].includes(type)) return false;
    const categories = categoryOptionsFor(type), methods = methodOptionsFor(type);
    const category = next.category || categories[0];
    if (!categories.includes(category) || !methods.includes(next.method)) {
      localizedFinanceAlert("The selected Category or Method no longer exists. Reopen the plan or select a valid value.");
      return false;
    }
    const amount = Number(next.amount);
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(Math.round(amount*100))) {
      localizedFinanceAlert("Enter a valid positive RM amount before prefilling a record.");
      return false;
    }
    // This touches only an UNSAVED form. User must manually press Add Expense/Income.
    if(splitPendingRef.current||recordCreationPendingRef.current)return false;
    if(splitForActivity&&!window.confirm(isChinese?"替换尚未保存的分账草稿？":"Replace the unsaved split draft?"))return false;
    setSplitForActivity(null);setSplitDraft(newActivitySplitDraft());
    setAmountEntryMode("rm");
    setForm(previous => ({
      ...previous,type,category,method:next.method,amount:amount.toFixed(2),
      note:String(next.note || ""),date:next.date || today(),
    }));
    window.setTimeout(()=>{
      document.getElementById("mh-stage2-add-record-form")?.scrollIntoView({behavior:"smooth",block:"center"});
    },420);
    setSyncStatus("Unsaved record form filled — review and press Add to save.");
    return true;
  }

  function saveBudgets(nextBudgets) {
    const owner = user?.id;
    return queueSettingsField("category_budgets", nextBudgets).then(ok => {
      if (liveUserIdRef.current !== owner) return false;
      if (pendingBudgetTemplateRef.current !== nextBudgets) return ok;
      if (ok) {
        budgetsRef.current = nextBudgets;
        setBudgets(nextBudgets);
        pendingBudgetTemplateRef.current = null;
        pendingBudgetBaselineRef.current = null;
        setBudgetTemplateSaveStatus("saved");
      } else {
        // Keep the confirmed budget on the dashboard; preserve only a retryable draft.
        setBudgetTemplateSaveStatus("failed");
      }
      return ok;
    });
  }

  async function saveCustomOptions(nextOptions) {
    const accountId = user?.id;
    const ok = await queueSettingsField("custom_options", nextOptions);
    if (liveUserIdRef.current !== accountId) return false;
    if (ok) {
      confirmedCustomOptionsRef.current = nextOptions;
      return true;
    }
    setCustomOptions(current => current === nextOptions ? confirmedCustomOptionsRef.current : current);
    localizedFinanceAlert("Custom categories/methods were not saved. Please retry after synchronization.");
    return false;
  }


  async function saveMonthlyBudget(month, nextBudgets, expectedVersion) {
    if (!user) return false;
    const accountId = user.id;
    let budgetsToSave;
    try {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Choose a valid budget month.");
      budgetsToSave = normalizeBudgetsInput(nextBudgets);
      const query = expectedVersion == null
        ? supabase.from("monthly_budgets").insert({
            user_id: accountId, month, category_budgets: budgetsToSave,
          })
        : supabase.from("monthly_budgets").update({
            category_budgets: budgetsToSave,
          }).eq("user_id", accountId).eq("month", month).eq("version", expectedVersion);
      const {data,error} = await query.select("user_id,month,category_budgets,version,updated_at").maybeSingle();
      if (error) throw error;
      if (liveUserIdRef.current !== accountId) return false;
      if (!data) {
        setSyncStatus("Monthly budget conflict; no other device's budget was overwritten.");
        localizedFinanceAlert("This month budget was changed on another device. Reopen this month after refreshing.");
        await loadCloudData({background:true});
        return false;
      }
      markLedgerWriteConfirmed();
      setMonthRows(current => [data, ...current.filter(row=>row.month!==month)]);
      setSyncStatus("Saved monthly budget " + month);
      return true;
    } catch(e) {
      setSyncStatus("Budget not saved: " + e.message);
      localizedFinanceAlert("Budget not saved. It may have been changed on another device: " + e.message);
      await loadCloudData({background:true});
      return false;
    }
  }

  async function saveTemplateBudget(nextBudgets) {
    const clean = normalizeBudgetsInput(nextBudgets);
    const ok = await queueSettingsField("category_budgets",clean);
    if(ok) {
      clearTimeout(budgetSaveTimerRef.current);
      pendingBudgetTemplateRef.current = null;
      pendingBudgetBaselineRef.current = null;
      setBudgetTemplateSaveStatus("saved");
      budgetsRef.current = clean;setBudgets(clean);
    } else localizedFinanceAlert("Default budget template was not saved. Please refresh and try again.");
    return ok;
  }

  async function saveExpectedIncomePlans(nextPlans) {
    try {
      if (!Array.isArray(nextPlans) || nextPlans.length>200) throw new Error("Too many planned income entries.");
      const normalized = nextPlans.map(plan => ({
        id:String(plan.id),
        date:requireCalendarDate(plan.date),
        amount:parseEditedAmount(plan.amount),
        note:String(plan.note||"").trim().slice(0,300),
      }));
      // Existing past-dated plans may remain visible/removable; they are excluded from future forecasts.
      const ok=await queueSettingsField("forecast_plans",normalized);
      if (ok) setForecastPlans(normalized);
      else localizedFinanceAlert("Expected income was not saved. Refresh and try again.");
      return ok;
    } catch(e) {localizedFinanceAlert(e.message);return false;}
  }

  function addCustomOption(kind, type) {
  const isCategory = kind === "category";
  const label = isCategory ? "category" : "method";
  const input = window.prompt(`Enter new ${type} ${label}:`);
  const newValue = String(input || "").trim();

  if (!newValue) return null;

  if ([ADD_CATEGORY_VALUE, ADD_METHOD_VALUE, DELETE_CATEGORY_VALUE, DELETE_METHOD_VALUE].includes(newValue)) {
    localizedFinanceAlert("This name is not allowed.");
    return null;
  }

  if (!isCategory) {
    const currentMethods = uniqueOptions(customOptions.expenseMethods, customOptions.incomeMethods);
    const allMethods = uniqueOptions(BASE_METHODS, currentMethods);

    if (allMethods.includes(newValue)) {
      return newValue;
    }

    const nextOptions = {
      ...customOptions,
      expenseMethods: uniqueOptions(customOptions.expenseMethods, [newValue]),
      incomeMethods: uniqueOptions(customOptions.incomeMethods, [newValue]),
    };

    setCustomOptions(nextOptions);
    saveCustomOptions(nextOptions);

    return newValue;
  }

  const key = type === "expense" ? "expenseCategories" : "incomeCategories";
  const baseList = categoriesFor(type);
  const currentList = customOptions[key] || [];
  const allList = uniqueOptions(baseList, currentList);

  if (allList.includes(newValue)) {
    return newValue;
  }

  const nextOptions = {
    ...customOptions,
    [key]: [...currentList, newValue],
  };

  setCustomOptions(nextOptions);
  saveCustomOptions(nextOptions);

  if (type === "expense") {
    updateBudgets((previous) => ({
      ...previous,
      [newValue]: previous[newValue] || "",
    }));
  }

  return newValue;
}
  function customOptionKey(kind, type) {
  const isCategory = kind === "category";

  if (type === "expense") {
    return isCategory ? "expenseCategories" : "expenseMethods";
  }

  return isCategory ? "incomeCategories" : "incomeMethods";
}

function deleteCustomOption(kind, type, value) {
  if (kind === "method") {
    const nextOptions = {
      ...customOptions,
      expenseMethods: (customOptions.expenseMethods || []).filter((item) => item !== value),
      incomeMethods: (customOptions.incomeMethods || []).filter((item) => item !== value),
    };

    setCustomOptions(nextOptions);
    saveCustomOptions(nextOptions);

    setForm((previous) => {
      if (previous.method !== value) return previous;

      const nextMethods = uniqueOptions(
        BASE_METHODS,
        uniqueOptions(nextOptions.expenseMethods, nextOptions.incomeMethods)
      );

      return { ...previous, method: nextMethods[0] || "TNG" };
    });

    setSyncStatus("Method deleted");
    return;
  }

  const key = customOptionKey(kind, type);
  const currentList = customOptions[key] || [];

  const nextOptions = {
    ...customOptions,
    [key]: currentList.filter((item) => item !== value),
  };

  setCustomOptions(nextOptions);
  saveCustomOptions(nextOptions);

  // Removing a custom category never removes its budget template or historical data.

  setForm((previous) => {
    if (previous.type !== type) return previous;

    const baseList = categoriesFor(type);
    const nextList = uniqueOptions(baseList, nextOptions[key]);

    if (previous.category === value) {
      return { ...previous, category: nextList[0] || "" };
    }

    return previous;
  });

  setSyncStatus("Category deleted");
}

function renderDeleteCustomOptionPanel(kind, type) {
  if (deleteOptionPanel.kind !== kind || deleteOptionPanel.type !== type) {
    return null;
  }

  const key = kind === "category" ? customOptionKey(kind, type) : null;
  const list = kind === "category"
    ? customOptions[key] || []
    : uniqueOptions(customOptions.expenseMethods, customOptions.incomeMethods);
  const label = kind === "category" ? "category" : "method";

  return (
    <div className="mt-2 rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-slate-600">
          Delete custom {type} {label}
        </p>
        <button
          type="button"
          onClick={() => setDeleteOptionPanel({ kind: "", type: "" })}
          className="rounded-lg bg-white px-2 py-1 text-xs font-bold text-slate-500 ring-1 ring-slate-200"
        >
          Close
        </button>
      </div>

      {list.length ? (
        <div className="flex flex-wrap gap-2">
          {list.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => {
                const confirmed = localizedFinanceConfirm(`Delete "${item}" from custom ${label} list? Existing records will not be deleted.`);
                if (confirmed) deleteCustomOption(kind, type, item);
              }}
              className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-red-50 hover:text-red-700 hover:ring-red-200"
            >
              <span>{kind === "category" ? formatCategoryLabel(item) : item}</span>
              <span className="text-red-600">×</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-500 ring-1 ring-slate-100">
          No custom {label} to delete.
        </p>
      )}
    </div>
  );
}
  function updateBudgets(updater) {
    const baseline = pendingBudgetTemplateRef.current || budgetsRef.current;
    if (!pendingBudgetTemplateRef.current) pendingBudgetBaselineRef.current = budgetsRef.current;
    const next = typeof updater === "function" ? updater(baseline) : updater;
    pendingBudgetTemplateRef.current = next;
    setBudgetTemplateSaveStatus("pending");
    clearTimeout(budgetSaveTimerRef.current);
    budgetSaveTimerRef.current = setTimeout(() => {
      budgetSaveTimerRef.current = null;
      saveBudgets(next);
    }, 500);
  }
const expenseCategoryOptions = useMemo(
  () => uniqueOptions(EXPENSE_CATEGORIES, customOptions.expenseCategories),
  [customOptions.expenseCategories]
);

const incomeCategoryOptions = useMemo(
  () => uniqueOptions(INCOME_CATEGORIES, customOptions.incomeCategories),
  [customOptions.incomeCategories]
);

const customMethodOptions = useMemo(
  () => uniqueOptions(customOptions.expenseMethods, customOptions.incomeMethods),
  [customOptions.expenseMethods, customOptions.incomeMethods]
);

const expenseMethodOptions = useMemo(
  () => uniqueOptions(EXPENSE_METHODS, customMethodOptions),
  [customMethodOptions]
);

const incomeMethodOptions = useMemo(
  () => uniqueOptions(INCOME_METHODS, customMethodOptions),
  [customMethodOptions]
);

const categoryOptionsFor = (type) => (type === "expense" ? expenseCategoryOptions : incomeCategoryOptions);
const methodOptionsFor = () => expenseMethodOptions;
  const splitActivity=activeActivity(activities);
  const splitMode=Boolean(isActivityProtocolEnvironment&&splitForActivity);
  const splitActivityChanged=splitMode&&(splitActivity?.id!==splitForActivity||form.type!=="expense");
  useEffect(()=>{if(splitForActivity){setForm(p=>({...p,amount:"",note:""}));setFxForeignAmount("");}setSplitForActivity(null);setSplitDraft(newActivitySplitDraft());},[user?.id]);
  const effectiveSplits=useMemo(()=>effectiveActivitySplitEntries(splitEntries),[splitEntries]);
  const activeSplits=useMemo(()=>effectiveSplits.filter(e=>!e.voided),[effectiveSplits]);
  const splitProjection=useMemo(()=>projectEffectiveActivitySplitReadOnly(activeSplits,localToday),[activeSplits,localToday]);
  const personalRecords=useMemo(()=>activitySplitPersonalRecords(records,splitProjection),[records,splitProjection]);
  const splitReviewRecords=useMemo(()=>{const rows=activitySplitReviewRows(effectiveSplits);return rows.length?[...records,...rows]:records;},[records,effectiveSplits]);
  const splitAccountHistory=useMemo(()=>activitySplitAccountHistory(effectiveSplits,localToday),[effectiveSplits,localToday]);
  const cashOnlySplits=useMemo(()=>activeSplits.filter(e=>e.kind==="expense"&&e.personalMinor===0&&e.cashMinor>0),[activeSplits]);
  const removedSplitBills=useMemo(()=>effectiveSplits.filter(e=>e.kind==="expense"&&e.voided),[effectiveSplits]);
  const personalActivityLinks=useMemo(()=>activitySplitPersonalLinks(activityLinks,splitProjection),[activityLinks,splitProjection]);
  const selectableActivities=useMemo(()=>visibleActivities(activities),[activities]);
  const scopedActivity=filterMode==="activity"?(selectableActivities.find(a=>a.id===activityFilterId)||null):null;
  const activityView=filterMode==="activity";
  useEffect(()=>{if(isActivityProtocolEnvironment&&activityView&&activityFilterId&&!scopedActivity){setActivityFilterId("");setFilterMode("month");}},[isActivityProtocolEnvironment,activityView,activityFilterId,scopedActivity?.id]);
  const activityScope=useMemo(()=>activityView?activityAnalysisScope(scopedActivity?.id??"",records,activityLinks,activeSplits,localToday):null,[activityView,scopedActivity?.id,records,activityLinks,activeSplits,localToday]);
  // The time period is the immutable baseline for real period net movement.
  // Category and text search are read-only analysis filters, not account balances.
  const periodRecords = useMemo(() => activityView?filterRecords(activityScope.records,"all",selectedMonth,selectedYear,"",localToday):filterRecords(personalRecords, filterMode, selectedMonth, selectedYear, "", localToday),
    [personalRecords, filterMode, selectedMonth, selectedYear, localToday,activityScope,activityView]);
  const searchPeriodRecords = useMemo(() => activityView?filterRecords(activityScope.records,"all",selectedMonth,selectedYear,keyword,localToday):filterRecords(personalRecords, filterMode, selectedMonth, selectedYear, keyword, localToday),
    [personalRecords, filterMode, selectedMonth, selectedYear, keyword, localToday,activityScope,activityView]);
  const categoryChoices=useMemo(()=>makeDashboardCategoryChoices(
    uniqueOptions(expenseCategoryOptions,personalRecords.filter(r=>r.type==="expense").map(r=>r.category)),
    uniqueOptions(incomeCategoryOptions,personalRecords.filter(r=>r.type==="income").map(r=>r.category))
  ),[expenseCategoryOptions,incomeCategoryOptions,personalRecords]);
  const selectedCategoryFilter = useMemo(() => selectedDashboardCategory(categoryChoices, categoryFilterKey),
    [categoryChoices, categoryFilterKey]);
  const filteredRecords = useMemo(() => categoryOnlyRows(searchPeriodRecords, selectedCategoryFilter),
    [searchPeriodRecords, selectedCategoryFilter]);
  const chartRecords = useMemo(() => categoryComparisonRows(searchPeriodRecords, selectedCategoryFilter, periodRecords),
    [searchPeriodRecords, selectedCategoryFilter, periodRecords]);
  const periodIncome = useMemo(()=>sumType(periodRecords, "income"),[periodRecords]);
  const periodExpense = useMemo(()=>sumType(periodRecords, "expense"),[periodRecords]);
  const transactionFilteredIncome = useMemo(()=>sumType(filteredRecords, "income"),[filteredRecords]);
  const transactionFilteredExpense = useMemo(()=>sumType(filteredRecords, "expense"),[filteredRecords]);
  const advancedResults = useMemo(() => {
    if (!advancedFilter) return {rows:null,error:""};
    try { return {rows:filterFinanceRecordsAdvanced((activityView?activityScope.records:personalRecords).map(row=>({...row,method:recordMethod(row)})),advancedFilter),error:""}; }
    catch (error) { return {rows:[],error:error.message}; }
  },[personalRecords,advancedFilter,activityView,activityScope]);
  const expenseRecords = useMemo(() => chartRecords.filter((r) => r.type === "expense"), [chartRecords]);
  const income = useMemo(()=>sumType(records.filter(row => row.date <= localToday), "income"),[records,localToday]);
  const expense = useMemo(()=>sumType(personalRecords.filter(row => row.date <= localToday), "expense"),[personalRecords,localToday]);
  const filteredIncome = useMemo(()=>sumType(chartRecords, "income"),[chartRecords]);
  const filteredExpense = useMemo(()=>sumType(chartRecords, "expense"),[chartRecords]);
  const filterLabel = activityView?(scopedActivity?.title||(isChinese?"选择活动":"Choose Activity")):filterMode === "all" ? "全部" : filterMode === "month" ? selectedMonth : filterMode === "year" ? selectedYear : filterMode === "recent30" ? "最近 30 天" : filterMode === "recent7" ? "最近 7 天" : "最近 3 天";
  const chartLabel = (d) => filterMode === "month" ? d.slice(8) : filterMode === "all" ? d : d.slice(5);
  const categoryData = useMemo(() => group(expenseRecords, (r) => r.category), [expenseRecords]);
  const methodData = useMemo(() => group(expenseRecords, (r) => recordMethod(r)), [expenseRecords]);
const accountMethodOptions = useMemo(() => {
  const defaultMethods = ["TNG", "CASH", "BANK", "GRAB PAY"];
  const normalizedCustomMethods = (customMethodOptions || [])
    .map(normalizeMethodForBalance)
    .filter(Boolean);

  return uniqueOptions(defaultMethods, normalizedCustomMethods);
}, [customMethodOptions]);

// Claims are separate actual cash flows, not personal Income/Expense.
const claimMovements=useMemo(()=>claimCashMovements(claims,claimRepayments),[claims,claimRepayments]);
const claimOverview=useMemo(()=>claimSummary(claims,claimRepayments,localToday),[claims,claimRepayments,localToday]);
const currentLedgerRecords = useMemo(() => records.filter(row => row.date <= localToday), [records, localToday]);
const currentTransfers = useMemo(() => transfers.filter(row => row.date <= localToday), [transfers, localToday]);
const methodBalances = useMemo(() => withActivitySplitMethodBalances(withClaimMethodBalances(calculateMethodBalances(
  currentLedgerRecords.map(row => ({...row, method: recordMethod(row)})),
  currentTransfers, accountMethodOptions, openingBalances, normalizeMethodForBalance
),claimMovements,localToday,normalizeMethodForBalance),splitProjection,normalizeMethodForBalance),
[accountMethodOptions, openingBalances, currentLedgerRecords, currentTransfers,claimMovements,localToday,splitProjection]);
  const cashAdjustments=useMemo(()=>splitProjection.adjustments.length?[...claimMovements,...splitProjection.adjustments]:claimMovements,[claimMovements,splitProjection]);
  const analysisCashAdjustments=activityView?activityScope.adjustments:cashAdjustments;
  const openingBalanceTotal = useMemo(() => openingTotal(openingBalances), [openingBalances]);
  // One verified cents ledger for assets; Transfers cancel and Claims remain
  // cash movements, not fake personal Income/Expense.
  const totalBalanceSen=Math.round(openingBalanceTotal*100)+
    Math.round(income*100)-Math.round(expense*100)+claimCashSenUntil(claimMovements,localToday)+claimCashSenUntil(splitProjection.adjustments,localToday);
  if(!Number.isSafeInteger(totalBalanceSen))throw Error("Balance exceeds exact sen precision; figures withheld.");
  const totalBalance=totalBalanceSen/100;
  // Savings Goals reserve the current natural month's budget, not the Dashboard filter.
  // Saved month snapshot wins; only months without one use the default template.
  const savingsBudgetMonth = localMonthMY();
  const savingsBudgetCategories = monthRows.find(row => row.month === savingsBudgetMonth)?.category_budgets ?? budgets;
  const currentMonthExpenses = useMemo(() => personalRecords.filter(row => row.date<=localToday &&
    row.type === "expense" && row.date.startsWith(savingsBudgetMonth)), [personalRecords, localToday, savingsBudgetMonth]);
  const savingsCalculation = useMemo(() => {
    try { return { data: calculateSavingsAvailable(totalBalance, savingsBudgetCategories, currentMonthExpenses) }; }
    catch (error) { return { error: error.message || "Savings calculation unavailable." }; }
  }, [totalBalance, savingsBudgetCategories, currentMonthExpenses]);
  const spentMap = useMemo(() => {
  const totals=new Map(expenseCategoryOptions.map(c=>[c,0]));
  expenseRecords.forEach(r=>{
    totals.set(r.category,(totals.get(r.category)||0)+Number(r.amount||0));
  });
  return Object.fromEntries(totals);
}, [expenseRecords, expenseCategoryOptions]);
  const activeExpenseCategory = selectedCategoryFilter?.type === "expense" ? selectedCategoryFilter.category : null;
  const selectedCategoryRecords = useMemo(() => selectedPieCategory ? expenseRecords.filter((r) => r.category === selectedPieCategory).sort((a, b) => new Date(a.date) - new Date(b.date)) : [], [expenseRecords, selectedPieCategory]);
  useEffect(() => {
    if (!categoryData.length) setSelectedPieCategory(null);
    else if (!categoryData.some((x) => x.name === selectedPieCategory)) setSelectedPieCategory(categoryData[0].name);
  }, [categoryData, selectedPieCategory]);

  const dailyData = useMemo(() => {
    const out = {};
    chartRecords.forEach((r) => {
      if (!out[r.date]) out[r.date] = { dateKey: r.date, day: chartLabel(r.date), income: 0, expense: 0 };
      out[r.date][r.type] += Number(r.amount || 0);
    });
    return Object.values(out).sort((a, b) => new Date(a.dateKey) - new Date(b.dateKey));
  }, [chartRecords, filterMode]);
  // Daily details in the balance overlay must describe the full period.
  const periodDailyData = useMemo(() => {
    const out = {};
    periodRecords.forEach((r) => {
      if (!out[r.date]) out[r.date] = { dateKey: r.date, day: chartLabel(r.date), income: 0, expense: 0 };
      out[r.date][r.type] += Number(r.amount || 0);
    });
    for(const event of analysisCashAdjustments){
      if(event.date>localToday)continue;
      if(!out[event.date])out[event.date]={dateKey:event.date,day:chartLabel(event.date),income:0,expense:0};
      const field=event.kind==="split-adjustment"||event.kind==="split-settlement"?"splitDelta":"claimDelta";
      out[event.date][field]=(out[event.date][field]||0)+event.sen/100;
    }
    return Object.values(out).sort((a, b) => new Date(a.dateKey) - new Date(b.dateKey));
  }, [periodRecords, filterMode,analysisCashAdjustments,localToday]);

  const trendData = useMemo(() => {
    const out = {};
    periodRecords.forEach((r) => {
      if (!out[r.date]) out[r.date] = { dateKey: r.date, day: chartLabel(r.date), expense: 0, dailyBalance: 0 };
      out[r.date].dailyBalance += r.type === "income" ? Number(r.amount || 0) : -Number(r.amount || 0);
    });
    expenseRecords.filter((r) => selectedCategoryFilter?.type === "expense" || trendCategory === "all" || r.category === trendCategory).forEach((r) => {
      if (!out[r.date]) out[r.date] = { dateKey: r.date, day: chartLabel(r.date), expense: 0, dailyBalance: 0 };
      out[r.date].expense += Number(r.amount || 0);
    });
    const withinPeriod = date => filterMode === "all" ? true
      : filterMode === "month" ? date.startsWith(selectedMonth)
      : filterMode === "year" ? date.startsWith(String(selectedYear))
      : ["recent30","recent7","recent3"].includes(filterMode)
        ? date >= recentStart(Number(filterMode.slice(6)),localToday) && date <= localToday : true;
    for (const event of analysisCashAdjustments) {
      if(!withinPeriod(event.date) || event.date>localToday)continue;
      if(!out[event.date])out[event.date]={dateKey:event.date,day:chartLabel(event.date),expense:0,dailyBalance:0};
      // Claim and split cash adjustments change the actual balance line only.
      // Spending Trend, expense ratio and personal Income/Expense do not change.
      out[event.date].dailyBalance += event.sen/100;
    }
    const dates = Object.keys(out).sort();
    const firstDate = dates[0];
    const earlier = firstDate ? personalRecords.filter(row => row.date < firstDate) : [];
    const priorRows=activityView?[]:earlier;
    const priorClaimCents = firstDate ? analysisCashAdjustments.filter(event=>event.date<firstDate)
      .reduce((sum,event)=>sum+event.sen,0) : 0;
    let balance = (activityView?0:openingBalanceTotal) + sumType(priorRows,"income") - sumType(priorRows,"expense") + priorClaimCents/100;
    return dates.map(date => {
      const row = out[date];
      if(date>localToday)return {...row,balanceGreen:null,balanceRed:null};
      balance = Math.round((balance + row.dailyBalance)*100)/100;
      const limit = activityView?0:Number(balanceLimit||1500);
      return {...row,balanceGreen:balance>limit?balance:null,balanceRed:balance<=limit?balance:null};
    });
  },[periodRecords,expenseRecords,personalRecords,openingBalanceTotal,localToday,trendCategory,
     selectedCategoryFilter,filterMode,selectedMonth,selectedYear,balanceLimit,analysisCashAdjustments,activityView]);

  const forecastMonth = filterMode === "month" ? selectedMonth : monthNow();
  const heatmapDays = useMemo(() => {
    const amounts = {};
    expenseRecords.forEach((r) => { if(r.date<=localToday)amounts[r.date] = (amounts[r.date] || 0) + Number(r.amount || 0); });
    let dates = [];
    if (filterMode === "month") dates = dateRange(`${selectedMonth}-01`, daysInMonth(selectedMonth));
    else if (filterMode === "recent30") dates = dateRange(recentStart(30,localToday), 30);
    else if (filterMode === "recent7") dates = dateRange(recentStart(7,localToday), 7);
    else if (filterMode === "recent3") dates = dateRange(recentStart(3,localToday), 3);
    else dates = Array.from(new Set([...periodRecords.map((r) => r.date),...(activityView?activityScope.events.map(e=>e.date):[])])).sort((a, b) => a.localeCompare(b));
    return dates.map((date) => ({ date, amount: Number(amounts[date] || 0) }));
  }, [expenseRecords, periodRecords, filterMode, selectedMonth, localToday,activityView,activityScope]);

  const topExpenses = useMemo(() => {
  const source = selectedCategoryFilter?.type === "expense" || topExpenseCategory === "all"
    ? expenseRecords
    : expenseRecords.filter((record) => record.category === topExpenseCategory);

  return source
    .slice()
    .sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0))
    .slice(0, 5);
}, [expenseRecords, topExpenseCategory, selectedCategoryFilter]);
  const todaySummaryStats = useMemo(() => {
  const todayRecords = personalRecords.filter((record) => record.date === localToday);
  const todayExpenseRecords = todayRecords.filter((record) => record.type === "expense");

  const categoryTotals=new Map();
  todayExpenseRecords.forEach(record=>{
    categoryTotals.set(record.category,(categoryTotals.get(record.category)||0)+Number(record.amount||0));
  });
  const topCategory=[...categoryTotals]
    .sort((a,b)=>b[1]-a[1])[0]?.[0] || "";

  return {
    income: sumType(todayRecords, "income"),
    expense: sumType(todayRecords, "expense"),
    count: todayRecords.length,
    topCategory,
  };
}, [personalRecords, localToday]);
  const groupedTransactionRecords = useMemo(() => {
  const grouped = {};

  filteredRecords.forEach((record) => {
    if (!grouped[record.date]) {
      grouped[record.date] = {
        date: record.date,
        records: [],
        income: 0,
        expense: 0,
      };
    }

    grouped[record.date].records.push(record);

    if (record.type === "income") {
      grouped[record.date].income += Number(record.amount || 0);
    } else {
      grouped[record.date].expense += Number(record.amount || 0);
    }
  });

  return Object.values(grouped).sort((a, b) => new Date(b.date) - new Date(a.date));
}, [filteredRecords]);

function toggleDateGroup(date) {
  setOpenDates((previous) => ({
    ...previous,
    [date]: !previous[date],
  }));
}

  function playSound() {
    if (!soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const a = new Ctx();
      const o = a.createOscillator();
      const g = a.createGain();
      o.frequency.setValueAtTime(520, a.currentTime);
      g.gain.setValueAtTime(0.04, a.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.08);
      o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + 0.08); o.onended = () => a.close();
    } catch {}
  }
 function playAudioEffect(src, volume = 0.75) {
  if (!soundEnabled) return;

  try {
    const audio = new Audio(src);
    audio.volume = volume;
    audio.currentTime = 0;
    audio.play().catch(() => {});
  } catch {}
}

function playCoinRainSound() {
  playAudioEffect("/coin-rain.mp3", 0.75);
}

function playIncomeCoinSound() {
  playAudioEffect("/coin-spin.mp3", 0.85);
}

async function resolvePendingSplit(){
    const owner=user?.id;
    try{return await withActivitySplitRequestLock(owner,navigator.locks,()=>resolvePendingSplitLocked(owner));}catch(e){localizedFinanceAlert(e.message||String(e));}
  }
async function resolvePendingSplitLocked(owner){
    if(!splitSafetyEnabled||!activityReady()||splitPendingRef.current||recordCreationPendingRef.current)return;
    if(!window.confirm(isChinese?"检查未确认请求。如果尚未保存，将永久取消这次请求；如果已保存，保留原交易。继续？":"Check the unconfirmed request. If not committed, cancel that request permanently; if committed, retain the original transaction. Continue?"))return;
    splitPendingRef.current=true;setSplitBusy(true);
    try{
      const storage=durableActivitySplitStorage(owner,localStorage,sessionStorage);
      const pending=readPendingActivitySplit(owner,storage);
      if(!pending){setSyncStatus("No pending split request.");return;}
      const result=await cancelActivitySplitRequestTest(supabase,{ownerId:owner,activities,pending,cryptoProvider:crypto});
      if(liveUserIdRef.current!==owner)return;
      if(result.status==="committed")markLedgerWriteConfirmed();
      const refreshed=await loadCloudData({background:true});
      if(liveUserIdRef.current!==owner)return;
      // Never clear a marker based on an unverified response or a changed account.
      if(result.status==="cancelled"||refreshed?.splitEntries?.some(x=>x.id===pending.id)&&await activitySplitPendingMatches(owner,result.receipt,pending,crypto)){
        if(result.status==="cancelled")confirmActivitySplitRequest(owner,pending.id,storage);
        setSyncStatus(result.status==="cancelled"?"Pending request cancelled. Review the retained draft before a new save.":"Original split was saved. Same draft retry acknowledges it without another write; review history before a different save.");
      }else setSyncStatus("Prior split committed; cloud verification still required.");
    }catch(e){if(liveUserIdRef.current===owner)localizedFinanceAlert(e.message||String(e));}
    finally{splitPendingRef.current=false;setSplitBusy(false);}
  }
async function saveSplitCommand(kind,payload){
    const owner=user?.id;
    return withActivitySplitRequestLock(owner,navigator.locks,()=>saveSplitCommandLocked(owner,kind,payload));
  }
async function saveSplitCommandLocked(owner,kind,payload){
    if(!isActivityProtocolEnvironment||!activityReady()||splitPendingRef.current||recordCreationPendingRef.current||reconciliationPendingRef.current)throw Error("Wait for verified Activity data before saving");
    splitPendingRef.current=true;setSplitBusy(true);
    let id,storage;
    try{
      storage=durableActivitySplitStorage(owner,localStorage,sessionStorage);
      const pending=readPendingActivitySplit(owner,storage);
      if(pending&&pending.hash!==await activitySplitRequestHash(owner,kind,payload,crypto)){
        const latest=await fetchActivitySplitEntriesTest(supabase,owner,activities);
        const receipt=latest.find(x=>x.id===pending.id);
        if(liveUserIdRef.current!==owner)throw Error("Account changed");
        if(receipt&&await activitySplitPendingMatches(owner,receipt,pending,crypto)&&window.confirm(isChinese?"上一笔已保存。确认已核对历史并解除旧请求？本次不会保存新草稿。":"The prior request was saved. Acknowledge it after reviewing history? This will NOT save the current draft.")){
          confirmActivitySplitRequest(owner,pending.id,storage);
          throw Error("Prior receipt acknowledged; review the current draft and submit separately if needed.");
        }
        throw Error("A prior split request is unconfirmed. Retry its exact draft or resolve it first.");
      }
      const protocol=await probeActivitySplitSafetyCapability(supabase,owner);
      if(liveUserIdRef.current!==owner||protocol==="unknown"||(isProductionEnvironment||splitSafetyEnabled)&&protocol!=="ready")throw Error("Split server capability not verified. Reconnect and retry; nothing saved.");
      if(protocol==="ready")setSplitSafetyOwner(owner);
      // Check current cloud entries, not just the cached screen. This is a
      // warning, not an atomic cross-device uniqueness constraint.
      if(protocol==="legacy"&&(kind==="expense"||kind==="settlement")&&!readPendingActivitySplit(owner,storage)){
        const latest=await fetchActivitySplitEntriesTest(supabase,owner,activities);
        if(liveUserIdRef.current!==owner)throw Error("Account changed");
        if(matchingActivitySplitEntries(latest,kind,payload).length&&!window.confirm(isChinese?"云端已有相同分账或还款。确认这是另一笔实际发生的交易？":"An identical split or repayment already exists in the cloud. Confirm this is a separate real transaction?"))throw Error("Possible duplicate: nothing saved.");
      }
      id=await prepareActivitySplitRequest(owner,kind,payload,storage,crypto);
      const command={ownerId:owner,activities,id,kind,payload};
      let saved;
      try{saved=await saveActivitySplitEntryTest(supabase,command);}
      catch(error){
        const matches=protocol==="ready"?activitySplitDuplicateConflict(error):null;
        if(!matches||liveUserIdRef.current!==owner)throw error;
        if(!window.confirm(isChinese?`云端已有 ${matches.length} 笔相同记录。确认这是另一笔实际发生的交易？`:`${matches.length} identical cloud record(s) found. Confirm this is a separate real transaction?`))throw error;
        saved=await saveActivitySplitEntryTest(supabase,{...command,confirmedMatches:matches});
      }
      if(liveUserIdRef.current!==owner)throw Error("Account changed");
      markLedgerWriteConfirmed();
      const refreshed=await loadCloudData({background:true});
      if(liveUserIdRef.current!==owner)throw Error("Account changed");
      confirmActivitySplitRequest(owner,id,storage);
      if(!refreshed?.splitEntries?.some(r=>r.id===id))setSyncStatus("Split saved, but full cloud synchronization needs refresh.");
      else setSyncStatus("Activity split saved to cloud");
      return saved;
    }catch(error){
      if(liveUserIdRef.current===owner){
        const refreshed=await loadCloudData({background:true});
        const recovered=id&&refreshed?.splitEntries?.find(x=>x.id===id);
        if(recovered&&storage&&await activitySplitPendingMatches(owner,recovered,readPendingActivitySplit(owner,storage),crypto)){confirmActivitySplitRequest(owner,id,storage);return recovered;}
        if(id&&storage&&refreshed&&/^(P0001|42501|22[0-9A-Z]{3}|23[0-9A-Z]{3}|40001)$/.test(String(error.code??"")))confirmActivitySplitRequest(owner,id,storage);
      }
      throw error;
    }finally{splitPendingRef.current=false;setSplitBusy(false);}
  }
  async function submitActivitySplit(e){
    e.preventDefault();
    if(!splitMode||splitBusy||splitPendingRef.current)return;
    if(splitActivityChanged){localizedFinanceAlert(isChinese?"活动已在另一设备变更。草稿已保留；恢复原活动或主动取消后继续。":"Activity changed on another device. Draft retained; resume the original Activity or explicitly cancel.");return;}
    try{
      const payload=previewActivitySplitForm({activity:splitActivity,form,currency:fxCurrency,foreignAmount:fxForeignAmount,quote:fxQuote,draft:splitDraft,splits:splitEntries,percentEvidence:splitSafetyEnabled});
      const owner=user?.id;
      await saveSplitCommand("expense",payload);
      if(liveUserIdRef.current!==owner)return;
      setForm(p=>({...p,amount:amountEntryMode==="rm"?"":"0.00",note:"",date:today()}));
      setFxForeignAmount("");setSplitDraft(newActivitySplitDraft());
    }catch(e){localizedFinanceAlert(e.message||String(e));}
  }
async function resolvePendingActivityExpense(){
 const owner=user?.id;
 try{return await withActivitySplitRequestLock(owner,navigator.locks,()=>resolvePendingActivityExpenseLocked(owner));}catch(e){localizedFinanceAlert(e.message||String(e));}
}
async function resolvePendingActivityExpenseLocked(owner){
 if(!atomicExpenseEnabled||!activityReady()||recordCreationPendingRef.current||splitPendingRef.current)return;
 if(!window.confirm(isChinese?"核对未确认的活动支出：未保存则取消原请求，已保存则保留原交易。继续？":"Check the pending Activity Expense: cancel only if uncommitted, retain if committed. Continue?"))return;
 recordCreationPendingRef.current=true;setRecordSaving(true);
 try{
  const marker=readAtomicActivityExpense(owner,localStorage);
  if(!marker){setSyncStatus("No pending Activity Expense.");return;}
  const result=await resolveAtomicActivityExpense(supabase,owner,marker,crypto);
  if(liveUserIdRef.current!==owner)return;
  if(result.status==="committed"||result.status==="committedChanged")markLedgerWriteConfirmed();
  const snapshot=await loadCloudData({background:true});
  if(liveUserIdRef.current!==owner)return;
  const committedId=result.status==="committedChanged"?result.recordId:String(result.data?.id);
  const verifiedCommitted=[...(snapshot?.records??[]),...(snapshot?.deletedRecords??[])].some(r=>String(r.id)===committedId);
  if(result.status==="cancelled"){
   confirmAtomicActivityExpense(owner,marker.request.requestId,localStorage);
   setSyncStatus("Pending Activity Expense cancelled. Review draft before saving again.");
  }else if(verifiedCommitted){
   // Explicit acknowledgement also discards the visible entry draft; no
   // stale saved form can become a second Expense. Unrelated drafts are never
   // discarded without the user's confirmation.
   if(!window.confirm(isChinese?"原支出已保存（可能已被另一设备修改或删除）。确认核对历史、解除请求并清空当前记账草稿？":"The original Expense was saved (possibly edited or deleted later). Confirm you reviewed history and want to release the request and clear the current entry draft?"))return;
   confirmAtomicActivityExpense(owner,marker.request.requestId,localStorage);
   setForm(p=>({...p,amount:amountEntryMode==="rm"?"":"0.00",note:"",date:today()}));setFxForeignAmount("");
   setSyncStatus("Original Activity Expense acknowledged. No new record created.");
  }else setSyncStatus("Activity Expense committed; full cloud verification required.");
 }catch(error){if(liveUserIdRef.current===owner)localizedFinanceAlert(error.message||String(error));}
 finally{recordCreationPendingRef.current=false;setRecordSaving(false);}
}
async function addRecord(e) {
  e.preventDefault();
  if (!user) return localizedFinanceAlert("Please sign in first.");
  if (recordCreationPendingRef.current) return;
  recordCreationPendingRef.current = true;
  if(typeof setRecordSaving==="function")setRecordSaving(true);
  try {
    let amount,fxMeta=null;
    try{
      if(typeof fxCurrency==="undefined"||fxCurrency==="MYR"){
        amount = parseEditedAmount(form.amount);
      }else{
        fxMeta=makeFxSnapshot({currency:fxCurrency,foreignAmount:fxForeignAmount,
          quote:fxQuote,recordDate:form.date});
        amount=fxMeta.amount;
      }
    }catch(error){localizedFinanceAlert(error.message);return;}
    const pendingActivity=form.type==="expense"?activeActivity(activities):null;
    const payload={...toRecordPayload({...form,amount,note:form.note.trim()},user.id),...(fxMeta||{})};
    // Existing ordinary pending requests keep the legacy recovery route. New
    // TEST Activity expenses freeze the original association in a separate marker.
    const atomicPending=isActivityProtocolEnvironment?readAtomicActivityExpense(user.id,localStorage):null;
    let atomicProtocol="legacy";
    if(isActivityProtocolEnvironment&&(atomicPending||pendingActivity)&&!sessionStorage.getItem("mh-finance-pending-record-v1:"+user.id)){
      atomicProtocol=await probeAtomicActivityExpenseCapability(supabase,user.id);
      if(liveUserIdRef.current!==user.id)return;
      if(atomicProtocol==="unknown"||(isProductionEnvironment||atomicExpenseEnabled||atomicPending)&&atomicProtocol!=="ready")throw Error("Activity Expense server capability not verified. Reconnect and retry; nothing saved.");
      if(atomicProtocol==="ready")setAtomicExpenseOwner(user.id);
    }
    const useAtomic=Boolean(atomicPending||atomicProtocol==="ready"&&pendingActivity&&!sessionStorage.getItem("mh-finance-pending-record-v1:"+user.id));
    let atomicResult=null;
    if(useAtomic){
      if(atomicProtocol!=="ready"||!activityReady())throw Error("Wait for verified Activity Expense support; prior request remains protected");
      atomicResult=await withActivitySplitRequestLock(user.id,navigator.locks,async()=>{
        if(liveUserIdRef.current!==user.id)throw Error("Account changed");
        const marker=await prepareAtomicActivityExpense(user.id,payload,pendingActivity,localStorage,crypto);
        const result=await saveAtomicActivityExpense(supabase,user.id,marker,payload);
        if(liveUserIdRef.current!==user.id)throw Error("Account changed");
        normalizeRecord(result.data);
        markLedgerWriteConfirmed();
        confirmAtomicActivityExpense(user.id,marker.request.requestId,localStorage);
        return result;
      });
      if(liveUserIdRef.current!==user.id)return;
    }
    const requestId = useAtomic?null:await getRecordRequestId(user.id, payload, sessionStorage, crypto);
    const columns = "id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider";
    let { data, error } = useAtomic?{data:atomicResult.data,error:null}:await supabase
      .from("records")
      .insert({ ...payload, client_request_id: requestId })
      .select(columns)
      .single();
    if (error?.code === "23505") {
      // The first attempt may have committed before the HTTP response was lost.
      // Recover that SAME row by its stable request ID, never insert another.
      const resolved = await supabase.from("records").select(columns)
        .eq("user_id", user.id).eq("client_request_id", requestId).maybeSingle();
      if (resolved.error) throw resolved.error;
      if (resolved.data) { assertRecoveredRecordMatchesPayload(resolved.data,payload); data = resolved.data; error = null; }
    }
    if (error) throw error;
    if (!data) throw new Error("The database did not acknowledge this record.");
    if (data.deleted_at) throw new Error("A prior matching transaction is in the Recycle Bin. Review before retrying.");
    if (liveUserIdRef.current !== user.id) return;
    if(!useAtomic)confirmRecordRequest(user.id, requestId, sessionStorage);
    const insertedRecord = normalizeRecord(data);
    if(!useAtomic)markLedgerWriteConfirmed();
    if(useAtomic){
      setActivityLinks(rows=>[...rows.filter(r=>r.recordId!==atomicResult.link.recordId),atomicResult.link]);
    }
    setRecords((p) => p.some(row => row.id === insertedRecord.id) ? p : [insertedRecord, ...p]);
    setForm((p) => ({ ...p, amount: amountEntryMode === "rm" ? "" : "0.00", note: "", date: today() }));
    if(typeof setFxForeignAmount==="function")setFxForeignAmount("");
    // This secondary association is not a second Expense. Never report a
    // saved Expense as lost if Activity tagging needs manual recovery.
    if(!useAtomic&&insertedRecord.type==="expense"&&pendingActivity){
      try{
        const stillActive=await currentActiveActivity(supabase,user.id,pendingActivity.id);
        if(stillActive&&liveUserIdRef.current===user.id){
          const linked=await linkFinanceExpense(supabase,user.id,String(insertedRecord.id),pendingActivity.id);
          if(liveUserIdRef.current===user.id){
            if(isActivityProtocolEnvironment)markLedgerWriteConfirmed();
            setActivityLinks(rows=>[...rows.filter(r=>r.recordId!==linked.recordId),linked]);
          }
        }else if(liveUserIdRef.current===user.id){
          localizedFinanceAlert("Expense saved. Activity changed while saving; link the record manually if needed.");
        }
      }catch(linkError){
        if(liveUserIdRef.current===user.id){
          setSyncStatus("Expense saved; Activity tag not confirmed: "+(linkError?.message||"unknown"));
          localizedFinanceAlert("Expense WAS saved, but Activity tag was not confirmed. Reopen Activity Mode and link it manually. Do not add the Expense again.");
        }
      }
    }
    setSyncStatus("Record added to cloud");
    if (insertedRecord.type === "expense") {
      playCoinRainSound();
      setCoinRainTrigger(Date.now());
    } else if (insertedRecord.type === "income") {
      playIncomeCoinSound();
      setIncomeCoinTrigger(Date.now());
    }
  } catch (error) {
    // A network timeout may happen after a server-side insert. Do not claim
    // either success or failure, and never clear the form on an unknown result.
    if (liveUserIdRef.current === user.id) {
      setSyncStatus("Record save not confirmed — refresh cloud records before retrying.");
      localizedFinanceAlert("Record save was not confirmed. Check the refreshed transaction list before trying again. " + (error?.message || ""));
    }
  } finally {
    recordCreationPendingRef.current = false;
    if(typeof setRecordSaving==="function")setRecordSaving(false);
  }
}
  async function addTransfer(event) {
    event.preventDefault();
    if (!user) {localizedFinanceAlert("Please sign in first.");return;}
    if (transferCreationPendingRef.current) return;
    const amount = parseMoneyInput(transferForm.amount);
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(Math.round(amount*100))) {
      localizedFinanceAlert("Please enter a valid positive transfer amount."); return;
    }
    if (transferForm.fromMethod === transferForm.toMethod) {
      localizedFinanceAlert("From Method and To Method cannot be the same."); return;
    }
    try {requireCalendarDate(transferForm.date);} catch(e){localizedFinanceAlert(e.message);return;}

    transferCreationPendingRef.current = true;
    try {
      const payload = {
        user_id:user.id,from_method:transferForm.fromMethod,to_method:transferForm.toMethod,
        amount,note:String(transferForm.note||"").trim(),date:transferForm.date,
      };
      const requestId=await getTransferRequestId(user.id,payload,sessionStorage,crypto);
      const columns="id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at";
      let {data,error}=await supabase.from("transfers")
        .insert({...payload,client_request_id:requestId})
        .select(columns)
        .single();
      if(error?.code==="23505") {
        const found=await supabase.from("transfers").select(columns)
          .eq("user_id",user.id).eq("client_request_id",requestId).maybeSingle();
        if(found.error) throw found.error;
        if(found.data){assertRecoveredTransferMatchesPayload(found.data,payload);data=found.data;error=null;}
      }
      if(error) throw error;
      if(!data) throw new Error("Transfer save was not acknowledged by the cloud.");
      if(data.deleted_at) throw new Error("Previous transfer is in the Recycle Bin; verify before retrying.");
      if(liveUserIdRef.current !== user.id) return;
      confirmTransferRequest(user.id,requestId,sessionStorage);
      const added=normalizeTransfer(data);
        markLedgerWriteConfirmed();
    setTransfers(rows => rows.some(row=>row.id===added.id)?rows:[added,...rows]);
      setTransferForm(previous => ({
        ...previous,amount:"0.00",note:"",date:today(),
      }));
      setSyncStatus("Transfer added to cloud");
    }catch(error){
      setSyncStatus("Transfer save not confirmed — verify Transfer History before retrying.");
      localizedFinanceAlert("Transfer save not confirmed. Check Transfer History before retrying. "+(error?.message||""));
    }finally{
      transferCreationPendingRef.current = false;
    }
  }

  async function updateTransfer(transferId, edit) {
    const owner=user?.id;
    const current = transfers.find(r=>r.id===transferId);
    if (!current || !owner || !isCurrentFinanceOwner(liveUserIdRef,owner) ||
      pendingTransfersRef.current.has(transferId)) return false;
    if(!matchesOpenedVersion(edit.version,current.version)){
      localizedFinanceAlert("Transfer changed since you opened the editor. Close and reopen; old draft was not saved.");
      return false;
    }
    let payload;
    try {
      const amount=parseEditedAmount(edit.amount);
      requireCalendarDate(edit.date);
      if (!edit.fromMethod || !edit.toMethod || edit.fromMethod===edit.toMethod) {
        throw new Error("From and To methods must be different.");
      }
      payload={
        from_method:edit.fromMethod,to_method:edit.toMethod,
        amount, date:edit.date,note:String(edit.note||"").trim(),
      };
    } catch(e) {localizedFinanceAlert(e.message);return false;}
    const fromBalance=methodBalances.find(x=>x.method===normalizeMethodForBalance(edit.fromMethod))?.balance??0;
    if (fromBalance < payload.amount) {
      setSyncStatus("Notice: the recorded source balance is below the transfer amount; opening balances may not be included.");
    }
    pendingTransfersRef.current.add(transferId);
    try {
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      const {data,error}=await supabase.from("transfers")
        .update(payload)
        .eq("id",transferId).eq("user_id",owner)
        .eq("version",edit.version).is("deleted_at",null)
        .select("id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at")
        .maybeSingle();
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      if(error)throw error;
      if(!data){
        setSyncStatus("Transfer conflict — latest cloud data loaded; edit not applied.");
        await loadCloudData({background:true});
        localizedFinanceAlert("The transfer changed on another device. Your edit was not saved.");
        return false;
      }
      const edited=normalizeTransfer(data);
      if(hasNewerVersion(edited,latestLedgerRef.current.transfers,latestLedgerRef.current.deletedTransfers)){
        setSyncStatus("Transfer changed again on another device; newer cloud state retained.");
        return true;
      }
      markLedgerWriteConfirmed();
      setTransfers(rows=>replaceExistingVersionedRow(rows,edited));
      setSyncStatus("Transfer updated");
      return true;
    }catch(e){if(isCurrentFinanceOwner(liveUserIdRef,owner)){setSyncStatus("Transfer update failed: "+e.message);localizedFinanceAlert(e.message);}return false;}
    finally{pendingTransfersRef.current.delete(transferId);}
  }

  async function deleteTransfer(transferId) {
    const owner=user?.id;
    const current=transfers.find(r=>r.id===transferId);
    if(!current || !owner || !isCurrentFinanceOwner(liveUserIdRef,owner) ||
      pendingTransfersRef.current.has(transferId))return false;
    pendingTransfersRef.current.add(transferId);
    try {
      const {data,error}=await supabase.from("transfers")
        .update({deleted_at:new Date().toISOString()})
        .eq("id",transferId).eq("user_id",owner)
        .eq("version",current.version).is("deleted_at",null)
        .select("id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at")
        .maybeSingle();
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      if(error)throw error;
      if(!data){await loadCloudData({background:true});localizedFinanceAlert("Transfer changed on another device; nothing deleted.");return false;}
      const deleted=normalizeTransfer(data);
      if(hasNewerVersion(deleted,latestLedgerRef.current.transfers,latestLedgerRef.current.deletedTransfers)){
        setSyncStatus("Transfer changed again; newer cloud version retained.");
        return true;
      }
      markLedgerWriteConfirmed();
      setTransfers(rows=>removeRowById(rows,transferId));
      setDeletedTransfers(rows=>upsertUniqueVersionedRow(rows,deleted));
      setUndoTransfer(deleted);
      clearTimeout(undoTransferTimeoutRef.current);
      undoTransferTimeoutRef.current=setTimeout(()=>setUndoTransfer(null),10000);
      setSyncStatus("Transfer moved to Recycle Bin");
      return true;
    }catch(e){if(isCurrentFinanceOwner(liveUserIdRef,owner)){setSyncStatus("Transfer delete failed: "+e.message);localizedFinanceAlert(e.message);}return false;}
    finally{pendingTransfersRef.current.delete(transferId);}
  }

  async function restoreTransfer(transferId) {
    const owner=user?.id;
    const current=deletedTransfers.find(r=>r.id===transferId);
    if(!current || !owner || !isCurrentFinanceOwner(liveUserIdRef,owner) ||
      pendingTransfersRef.current.has(transferId))return false;
    pendingTransfersRef.current.add(transferId);
    try{
      const {data,error}=await supabase.from("transfers")
        .update({deleted_at:null})
        .eq("id",transferId).eq("user_id",owner)
        .eq("version",current.version).not("deleted_at","is",null)
        .select("id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at")
        .maybeSingle();
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      if(error)throw error;
      if(!data){await loadCloudData({background:true});localizedFinanceAlert("Transfer changed on another device; please refresh.");return false;}
      const restored=normalizeTransfer(data);
      if(hasNewerVersion(restored,latestLedgerRef.current.transfers,latestLedgerRef.current.deletedTransfers)){
        setSyncStatus("Transfer restored then changed again; newest version retained.");
        return true;
      }
      markLedgerWriteConfirmed();
      setDeletedTransfers(rows=>removeRowById(rows,transferId));
      setTransfers(rows=>upsertUniqueVersionedRow(rows,restored));
      if(undoTransfer?.id===transferId)setUndoTransfer(null);
      setSyncStatus("Transfer restored");
      return true;
    }catch(e){if(isCurrentFinanceOwner(liveUserIdRef,owner)){setSyncStatus("Transfer restore failed: "+e.message);localizedFinanceAlert(e.message);}return false;}
    finally{pendingTransfersRef.current.delete(transferId);}
  }

  function fillCalculation() {
    if(recordCreationPendingRef.current)return false;
    try {
      const total = calculate(calculationText);
      setCalculationResult(total);
      setForm((p) => ({ ...p, amount: total.toFixed(2) }));
      return true;
    } catch { localizedFinanceAlert("Invalid calculation. Example: 3.50 + 12.90 + 2*5.40"); return false; }
  }

  function pressCalculatorKey(key) {
    setCalculationText(previous => nextCalculatorText(previous, key));
    setCalculationResult(null);
  }

  function previewCalculatorResult() {
    try { setCalculationResult(calculate(calculationText)); }
    catch { setCalculationResult(null); localizedFinanceAlert("Invalid calculation. Example: 3.50 + 12.90 + 2*5.40"); }
  }

  async function updateRecord(recordId, field, value, openedVersion=null) {
    const owner=user?.id;
    const current = records.find((row) => row.id === recordId);
    if (!current || !owner || !isCurrentFinanceOwner(liveUserIdRef,owner)) return false;
    if (pendingRecordsRef.current.has(recordId)) return false;
    // Never attach an old editor draft to a newer Realtime version.
    if(openedVersion!==null&&!matchesOpenedVersion(openedVersion,current.version)){
      localizedFinanceAlert("This record changed since editing started. No edit saved. Close and reopen.");
      return false;
    }
    if(current.fx_currency&&(field==="amount"||field==="date")){
      localizedFinanceAlert("Use FX Edit to update the original foreign amount/date safely.");
      return false;
    }
    let updates;
    try {
      updates = field === "type"
        ? { type: value, category: categoryOptionsFor(value)[0], method: methodOptionsFor(value)[0] }
        : { [field]: field === "amount" ? parseEditedAmount(value) : value };
      if (field === "date") requireCalendarDate(value);
      if (field === "amount" && current.amount === updates.amount) return current;
    } catch (error) {
      localizedFinanceAlert(error.message);
      return;
    }
    pendingRecordsRef.current.add(recordId);
    try {
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      const { data, error } = await supabase.from("records")
        .update(updates)
        .eq("id", recordId)
        .eq("user_id", owner)
        .eq("version", openedVersion===null?current.version:openedVersion)
        .is("deleted_at", null)
        .select("id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider")
        .maybeSingle();
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      if (error) throw error;
      if (!data) {
        setSyncStatus("Conflict: this record changed on another device. Nothing overwritten.");
        await loadCloudData({ background: true });
        localizedFinanceAlert("This record was changed on another device. Your edit was not saved; latest cloud data has been loaded.");
        return;
      }
      const result = normalizeRecord(data);
      if(hasNewerVersion(result,latestLedgerRef.current.records,latestLedgerRef.current.deletedRecords)){
        setSyncStatus("Record changed again; newer cloud version retained.");
        return result;
      }
      markLedgerWriteConfirmed();
      setRecords(previous=>replaceExistingVersionedRow(previous,result));
      setSyncStatus("Record synced");
      return result;
    } catch (error) {
      if(isCurrentFinanceOwner(liveUserIdRef,owner)){
        setSyncStatus("Record edit not saved: " + error.message);
        localizedFinanceAlert(error.message);
      }
      return false;
    } finally {
      pendingRecordsRef.current.delete(recordId);
    }
  }

  async function updateForeignRecord(original,change){
    const owner=user?.id;
    const current=records.find(row=>row.id===original?.id);
    if(!owner||!isCurrentFinanceOwner(liveUserIdRef,owner)||!initialDataReady||
      dataLoading||!current?.fx_currency||pendingRecordsRef.current.has(current.id))return false;
    const openedVersion=change.expectedVersion??original?.version;
    if(!matchesOpenedVersion(openedVersion,current.version)){
      localizedFinanceAlert("FX record changed since editing began. Nothing overwritten; close and reopen.");
      return false;
    }
    let safe;
    try{
      safe=makeFxSnapshot({currency:change.fx_currency,foreignAmount:change.fx_amount,
        recordDate:change.date,quote:{currency:change.fx_currency,requestedDate:change.date,
          rate:change.fx_rate,date:change.fx_rate_date,source:change.fx_provider}});
      requireCalendarDate(change.date);
    }catch(e){localizedFinanceAlert(e.message);return false;}
    pendingRecordsRef.current.add(current.id);
    try{
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      const columns="id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider";
      const {data,error}=await supabase.from("records").update({...safe,date:change.date})
        .eq("id",current.id).eq("user_id",owner).eq("version",openedVersion)
        .is("deleted_at",null).select(columns).maybeSingle();
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      if(error)throw error;
      if(!data){
        await loadCloudData({background:true});
        throw Error("FX changed on another device; nothing overwritten.");
      }
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      const result=normalizeRecord(data);
      if(hasNewerVersion(result,latestLedgerRef.current.records,latestLedgerRef.current.deletedRecords)){
        setSyncStatus("FX record changed again; newer cloud version retained.");
        return true;
      }
      markLedgerWriteConfirmed();
      setRecords(rows=>replaceExistingVersionedRow(rows,result));
      setSyncStatus("FX transaction saved to cloud");return true;
    }catch(e){if(isCurrentFinanceOwner(liveUserIdRef,owner))localizedFinanceAlert(e.message||String(e));return false;}
    finally{pendingRecordsRef.current.delete(current.id);}
  }

  async function deleteRecord(recordId) {
    const owner=user?.id;
    const current = records.find((row) => row.id === recordId);
    if (!current || !owner || !isCurrentFinanceOwner(liveUserIdRef,owner) ||
      pendingRecordsRef.current.has(recordId)) return false;
    pendingRecordsRef.current.add(recordId);
    try {
      const { data, error } = await supabase.from("records")
        .update({ deleted_at: new Date().toISOString() })
        .eq("id", recordId).eq("user_id", owner)
        .eq("version", current.version).is("deleted_at", null)
        .select("id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider")
        .maybeSingle();
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      if (error) throw error;
      if (!data) {
        await loadCloudData({ background: true });
        localizedFinanceAlert("Delete cancelled: the record changed on another device.");
        return;
      }
      const removed = normalizeRecord(data);
      if(hasNewerVersion(removed,latestLedgerRef.current.records,latestLedgerRef.current.deletedRecords)){
        setSyncStatus("Record changed again; newer cloud version retained.");
        return true;
      }
      markLedgerWriteConfirmed();
      setRecords((previous) => removeRowById(previous,recordId));
      setDeletedRecords((previous) => upsertUniqueVersionedRow(previous,removed));
      setDeleteConfirm(null);
      setUndoDeleted(removed);
      clearTimeout(undoTimeoutRef.current);
      undoTimeoutRef.current = setTimeout(() => setUndoDeleted(null), 10000);
      setSyncStatus("Record moved to Recycle Bin — can be restored anytime.");
      return true;
    } catch (error) {
      if(isCurrentFinanceOwner(liveUserIdRef,owner)){
        setSyncStatus("Delete failed: " + error.message);
        localizedFinanceAlert(error.message);
      }
      return false;
    } finally {
      pendingRecordsRef.current.delete(recordId);
    }
  }

  async function restoreRecord(recordId) {
    const owner=user?.id;
    const current = deletedRecords.find((row) => row.id === recordId);
    if (!current || !owner || !isCurrentFinanceOwner(liveUserIdRef,owner) ||
      pendingRecordsRef.current.has(recordId)) return false;
    pendingRecordsRef.current.add(recordId);
    try {
      const { data, error } = await supabase.from("records")
        .update({ deleted_at: null })
        .eq("id", recordId).eq("user_id", owner)
        .eq("version", current.version).not("deleted_at", "is", null)
        .select("id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider")
        .maybeSingle();
      if(!isCurrentFinanceOwner(liveUserIdRef,owner))return false;
      if (error) throw error;
      if (!data) {
        await loadCloudData({ background: true });
        localizedFinanceAlert("Restore could not be completed: this record changed on another device. Latest data loaded.");
        return;
      }
      const restored = normalizeRecord(data);
      if(hasNewerVersion(restored,latestLedgerRef.current.records,latestLedgerRef.current.deletedRecords)){
        setSyncStatus("Record changed again; newest cloud version retained.");
        return true;
      }
      markLedgerWriteConfirmed();
      setDeletedRecords((previous) => removeRowById(previous,recordId));
      setRecords((previous) => upsertUniqueVersionedRow(previous,restored));
      if (undoDeleted?.id === recordId) setUndoDeleted(null);
      setSyncStatus("Record restored from Recycle Bin");
      return true;
    } catch (error) {
      if(isCurrentFinanceOwner(liveUserIdRef,owner)){
        setSyncStatus("Restore failed: " + error.message);
        localizedFinanceAlert(error.message);
      }
      return false;
    } finally {
      pendingRecordsRef.current.delete(recordId);
    }
  }

  // Claim writes are isolated from addRecord/updateRecord/deleteRecord, Transfers,
  // existing CSV imports, settings and all personal Income/Expense totals.
  function claimWriteOwner(){
    const owner=user?.id;
    if(!owner||!supabase||!initialDataReady||dataLoading||liveUserIdRef.current!==owner)
      throw new Error("Claim data is not fully synchronized. Refresh before changing cash.");
    return owner;
  }
  async function handleCreateClaim(draft,requestId,confirmedMatchingIds){
    const owner=claimWriteOwner();
    const saved=await createFinanceClaim(supabase,owner,draft,requestId,confirmedMatchingIds);
    if(liveUserIdRef.current===owner)markLedgerWriteConfirmed();
    if(liveUserIdRef.current===owner)await loadCloudData({background:true});
    return saved;
  }
  async function handleSubmitClaim(claim){
    const owner=claimWriteOwner();
    const saved=await submitFinanceClaim(supabase,owner,claim);
    if(liveUserIdRef.current===owner)markLedgerWriteConfirmed();
    if(liveUserIdRef.current===owner)await loadCloudData({background:true});
    return saved;
  }
  async function handleCancelClaim(claim){
    const owner=claimWriteOwner();
    const saved=await cancelFinanceClaim(supabase,owner,claim,claimRepayments);
    if(liveUserIdRef.current===owner)markLedgerWriteConfirmed();
    if(liveUserIdRef.current===owner)await loadCloudData({background:true});
    return saved;
  }
  async function handleRepayClaim(claim,draft,requestId){
    const owner=claimWriteOwner();
    const saved=await createFinanceClaimRepayment(supabase,owner,claim,draft,claimRepayments,requestId);
    if(liveUserIdRef.current===owner)markLedgerWriteConfirmed();
    if(liveUserIdRef.current===owner)await loadCloudData({background:true});
    return saved;
  }
  async function handleVoidClaimRepayment(entry){
    const owner=claimWriteOwner();
    const saved=await voidFinanceClaimRepayment(supabase,owner,entry);
    if(liveUserIdRef.current===owner)markLedgerWriteConfirmed();
    if(liveUserIdRef.current===owner)await loadCloudData({background:true});
    return saved;
  }

  async function signOut() {
    await supabase.auth.signOut();
  }

  if (authLoading) {
    return <FinanceCosmicLoadingScreen phase="auth" />;
  }

  if (!session) {
    return <AuthScreen />;
  }
  const suspendVerifiedDashboard=!initialDataReady||verifiedDataOwnerId!==user?.id;
  if ((!initialDataReady || verifiedDataOwnerId!==user?.id) && !(isActivityProtocolEnvironment&&mountedDataOwnerId===user?.id)) {
    return <FinanceCosmicLoadingScreen phase={dataLoading?"loading":"waiting"}
      status={syncStatus} progress={syncProgress} onRetry={()=>loadCloudData()}
      onSignOut={signOut} isTestEnvironment={isTestEnvironment}/>;
  }
const balanceAlertLimitLabel = "RM" + Number(balanceLimit || 1500).toLocaleString("en-MY", { maximumFractionDigits: 2 });
const addRecordTheme =
  form.type === "income"
    ? {
        card: "bg-green-50/50 ring-green-200",
        header: "from-green-600 to-emerald-600",
        active: "bg-green-600 text-white shadow-sm",
        inactive: "text-slate-500 hover:bg-green-50 hover:text-green-700",
        button: "bg-green-600 hover:bg-green-700",
        title: "＋ Add Income",
        subtitle: "Recording money coming in",
        icon: "💰",
      }
    : {
        card: "bg-red-50/50 ring-red-200",
        header: "from-red-600 to-orange-600",
        active: "bg-red-600 text-white shadow-sm",
        inactive: "text-slate-500 hover:bg-red-50 hover:text-red-700",
        button: "bg-red-600 hover:bg-red-700",
        title: "− Add Expense",
        subtitle: "Recording money spent",
        icon: "💸",
      };
return (
  <FinanceOverlaySuspensionContext.Provider value={suspendVerifiedDashboard} key={user?.id}>
  {suspendVerifiedDashboard&&<FinanceCosmicLoadingScreen phase={dataLoading?"loading":"waiting"} status={syncStatus} progress={syncProgress} onRetry={()=>loadCloudData()} onSignOut={signOut} isTestEnvironment={isTestEnvironment}/>}
  <div style={suspendVerifiedDashboard?{display:"none"}:undefined} aria-hidden={suspendVerifiedDashboard||undefined} onClickCapture={(e) => e.target.closest("button,select") && playSound()} className="mh-ui mh-cosmic-pilot min-h-screen bg-slate-50 p-3 text-slate-900 sm:p-4 md:p-6">
<CoinRainEffect trigger={coinRainTrigger} />
<FinanceStage2Hub toolRequest={stage2ToolRequest} asOfDate={localToday}
   claims={claimOverview.open}
   onOpenClaim={(claimId,source)=>setClaimOpenRequest({claimId,source,nonce:makeId()})}
  bills={recurringBills} reviewState={reviewState} checks={accountChecks}
  records={records} reviewRecords={splitReviewRecords} splitMovements={splitAccountHistory} transfers={transfers} claimMovements={claimMovements} balances={methodBalances}
  categories={expenseCategoryOptions} methods={expenseMethodOptions}
  onSaveBills={(next,baseline)=>saveStage2Field("recurring_bills",next,baseline)}
  onConfirmBillPayment={confirmStage2BillPayment}
  onSaveReview={(next,baseline)=>saveStage2Field("review_state",next,baseline)}
  onSaveChecks={(next,baseline)=>saveStage2Field("account_checks",next,baseline)}
  onExecuteTransfers={executeStage2Reconciliation}
  onOpenAccountCheck={openStage2AccountCheck}
  onPrefillRecord={prefillStage2Record}
  onUpdateRecord={updateRecord}
  onDeleteRecord={deleteRecord}
  onEditFx={openFxEdit}
  onEditSplit={openSplitRecord}
  optionsFor={type=>({categories:categoryOptionsFor(type),methods:methodOptionsFor(type)})}
  disabled={!initialDataReady||dataLoading}
/>
<IncomeCoinSpinEffect trigger={incomeCoinTrigger} />
      <div className="mh-dashboard-shell mx-auto max-w-7xl space-y-5">
        <header className="mh-dashboard-header flex items-center justify-between gap-2 rounded-2xl bg-slate-900 px-3 py-2.5 text-white sm:px-5 sm:py-3">
          <div className="mh-dashboard-brand min-w-0">
            <p className="mh-dashboard-eyebrow hidden text-xs font-medium text-slate-300 sm:block">Personal Finance Dashboard</p>
            <h1 className="truncate text-base font-bold sm:mt-0.5 sm:text-xl md:text-2xl">记账可视化软件</h1>
          </div>
          <div className="mh-dashboard-today" role="region" aria-label={(isChinese ? "今日摘要 · " : "Today Summary · ") + localToday}>
            <div className="mh-dashboard-today__track" tabIndex={0} title={localToday}>
              {[
                {key:"income",label:isChinese?"收入":"Income",value:money(todaySummaryStats.income),tone:"income"},
                {key:"expense",label:isChinese?"支出":"Expense",value:money(todaySummaryStats.expense),tone:"expense"},
                {key:"net",label:isChinese?"今日净收支":"Today Net",value:money(todaySummaryStats.income-todaySummaryStats.expense),tone:todaySummaryStats.income-todaySummaryStats.expense<0?"expense":"income"},
                {key:"count",label:isChinese?"记录":"Records",value:String(todaySummaryStats.count),tone:"neutral"},
                {key:"category",label:isChinese?"主要分类":"Top Category",value:todaySummaryStats.topCategory?formatCategoryLabel(todaySummaryStats.topCategory):(isChinese?"无消费":"None"),tone:"neutral"},
              ].map(item => (
                <div key={item.key} className={"mh-dashboard-today__metric mh-dashboard-today__metric--"+item.tone}>
                  <span>{item.label}</span>
                  <strong data-i18n-ignore>{initialDataReady && !dataLoading ? item.value : "—"}</strong>
                </div>
              ))}
            </div>
          </div>
          <div className="mh-dashboard-actions flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button type="button" aria-label={isChinese ? (soundEnabled ? "关闭声音" : "开启声音") : (soundEnabled ? "Mute sound" : "Enable sound")}
              title={soundEnabled ? "Sound on" : "Sound off"}
              onClick={() => setSoundEnabled((v) => !v)}
              className="mh-dashboard-action rounded-xl bg-slate-800 px-2.5 py-2 text-sm font-semibold text-white ring-1 ring-slate-600 sm:px-3">
              <span aria-hidden="true">{soundEnabled ? "🔊" : "🔇"}</span><span className="hidden sm:inline"> Sound</span>
            </button>
            <FinanceLanguageButton className="mh-dashboard-action" compactOnMobile />
            <button type="button" onClick={signOut} aria-label={isChinese ? "退出登录" : "Sign out"} title={isChinese ? "退出登录" : "Sign out"}
              className="mh-dashboard-action rounded-xl bg-white px-2.5 py-2 text-sm font-semibold text-slate-900 sm:px-3">
              <span className="sm:hidden" aria-hidden="true">↪</span><span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>
        <nav className="mh-dashboard-quick-actions hidden items-center gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2 shadow-sm md:flex"
          aria-label={isChinese ? "仪表板快捷导航" : "Dashboard quick navigation"}>
          <button type="button" onClick={() => {
            if(recordCreationPendingRef.current||splitPendingRef.current)return;
            setForm(previous => ({ ...previous, type: "expense" }));
            document.getElementById("mh-stage2-add-record-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
          }} className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">{isChinese ? "＋ 新增支出" : "＋ Add Expense"}</button>
          <button type="button" onClick={() => {
            if(recordCreationPendingRef.current||splitPendingRef.current)return;
            if(splitMode){localizedFinanceAlert(isChinese?"请先保存或取消分账草稿。":"Save or cancel the split draft first.");return;}
            setForm(previous => ({ ...previous, type: "income" }));
            document.getElementById("mh-stage2-add-record-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
          }} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100">{isChinese ? "＋ 新增收入" : "＋ Add Income"}</button>
          <span className="mx-1 h-6 w-px bg-slate-200" aria-hidden="true" />
          <button type="button" ref={recordsNavTriggerRef} aria-haspopup="dialog" aria-expanded={recordsOpen}
            onClick={() => { setRecordsOpenSource("nav"); setRecordsOpen(true); }}
            className="mh-modal-trigger rounded-xl px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">{isChinese ? "▤ 交易记录" : "▤ Transaction Records"}</button>
          <button type="button" onClick={() => document.getElementById("mh-dashboard-statistics")?.scrollIntoView({ behavior: "smooth", block: "start" })}
            className="rounded-xl px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">{isChinese ? "▥ 数据统计" : "▥ Statistics"}</button>
        </nav>
        <FinanceOverlay open={importOpen} title="CSV Import / 导入"
          widthClass="max-w-4xl" showTitle={false} triggerRef={dataToolTriggerRef}
          onClose={() => setImportOpen(false)}>
          <React.Suspense fallback={<div role="status" className="p-4 text-sm text-slate-600">Loading...</div>}>
            {importOpen && <FinanceCsvImportPanel
              supabase={supabase} user={user}
              ownerIsCurrent={()=>liveUserIdRef.current===user?.id}
              existingRecords={[...records,...deletedRecords]}
              onClose={() => setImportOpen(false)}
              onImported={() => loadCloudData({background:true})}/>}
          </React.Suspense>
        </FinanceOverlay>
        <FinanceOverlay open={exportOpen} title="Excel Export / 导出"
          widthClass="max-w-4xl" showTitle={false} triggerRef={dataToolTriggerRef}
          onClose={() => setExportOpen(false)}>
          <React.Suspense fallback={<div role="status" className="p-4 text-sm text-slate-600">Loading...</div>}>
            {exportOpen && <FinanceExcelExportPanel splitEntries={splitEntries}
              records={records} deletedRecords={deletedRecords}
              transfers={transfers} deletedTransfers={deletedTransfers}
              monthRows={monthRows} budgetTemplate={budgets}
              forecastPlans={forecastPlans} openingBalances={openingBalances}
              savingsGoals={savingsGoals} recurringBills={recurringBills}
              reviewState={reviewState} accountChecks={accountChecks} savedFilters={savedFilters}
              customOptions={customOptions} activities={activities} activityLinks={activityLinks}
              claims={claims} claimRepayments={claimRepayments}
              dataReady={initialDataReady} dataLoading={dataLoading}
              onClose={() => setExportOpen(false)}/>}
          </React.Suspense>
        </FinanceOverlay>
        <div className="rounded-2xl bg-white px-4 py-3 text-sm text-slate-600 ring-1 ring-slate-200">
          Signed in as <b data-i18n-ignore>{user?.email}</b> · {dataLoading ? "Syncing..." : syncStatus || "Cloud ready"}
          {syncProgress && <span className="ml-2 font-semibold text-blue-700">{syncProgress}</span>}
          {splitSafetyEnabled&&<button type="button" className="ml-2 rounded-lg border px-2 py-1 text-xs" disabled={splitBusy||dataLoading} onClick={resolvePendingSplit}>{isChinese?"核对未确认分账":"Resolve pending split"}</button>}
          {atomicExpenseEnabled&&<button type="button" className="ml-2 rounded-lg border px-2 py-1 text-xs" disabled={splitBusy||dataLoading} onClick={resolvePendingActivityExpense}>{isChinese?"核对未确认活动支出":"Resolve pending Activity Expense"}</button>}
        </div>
        {isTestEnvironment && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
            <span className="mr-2">🧪 TEST MODE / 测试环境</span>
            Only fake transactions. This development build cannot connect to the production database.
          </div>
        )}
        {undoDeleted && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-blue-50 p-4 text-sm text-blue-900 ring-1 ring-blue-200">
            <span><b>Moved to Recycle Bin:</b> {undoDeleted.category} · {money(undoDeleted.amount)}</span>
            <button type="button" onClick={() => restoreRecord(undoDeleted.id)} className="rounded-xl bg-blue-700 px-4 py-2 font-bold text-white hover:bg-blue-800">Undo</button>
          </div>
        )}
        <div className="flex flex-col gap-2 rounded-2xl bg-white px-4 py-3 text-sm text-slate-600 ring-1 ring-slate-200 md:flex-row md:items-center md:justify-between">
  <div>
    <p className="font-bold text-slate-800">Balance Alert Limit</p>
    
  </div>
  <div className="flex items-center gap-2">
    <span className="text-xs font-bold text-slate-500">RM</span>
    <input
      type="number"
      min="0"
      step="100"
      value={balanceLimit}
      onChange={(e) => setBalanceLimit(e.target.value)}
      onBlur={()=>{if(normalizedFinanceBalanceAlert(balanceLimit)===null)
        setBalanceLimit(readFinanceBalanceAlert(user?.id,localStorage));}}
      className="w-36 rounded-xl border border-slate-200 px-3 py-2 text-right font-bold outline-none"
    />
  </div>
</div>

        {budgetTemplateSaveStatus !== "saved" && <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          {budgetTemplateSaveStatus === "pending" ? (isChinese ? "预算模板更改正在保存，当前仍显示已确认的预算。" : "Saving budget template; the dashboard still shows confirmed values.")
            : (isChinese ? "预算模板更改尚未保存。已保留待重试草稿，云端预算未被覆盖。" : "Budget template not saved. Retryable draft retained; cloud budget unchanged.")}
          {budgetTemplateSaveStatus === "failed" && <button type="button" disabled={dataLoading || !initialDataReady}
            className="ml-3 rounded-lg border border-amber-400 px-3 py-1 font-bold" onClick={() => {
              const draft = pendingBudgetTemplateRef.current;
              if (!draft) return;
              if (JSON.stringify(budgetsRef.current)!==JSON.stringify(pendingBudgetBaselineRef.current)) {
                localizedFinanceAlert("The cloud budget template changed on another device. Review the latest saved template before applying your old draft.");
                return;
              }
              setBudgetTemplateSaveStatus("pending");
              saveBudgets(draft);
            }}>{isChinese ? "重试保存" : "Retry save"}</button>}
        </div>}
        <section id="mh-dashboard-statistics" className="grid gap-4 scroll-mt-24 md:grid-cols-3"><StatCard title="Total Income" value={money(income)} icon="📈" desc="Through today" /><StatCard title="Total Expense" value={money(expense)} icon="📉" desc="Through today" /><BalanceCard
  title="Balance"
  value={totalBalance}
  desc="Through today, including Opening Balance"
  limit={balanceLimit}
  methodBalances={methodBalances}
  openingBalanceControl={<FinanceOpeningBalancePanel
    methods={methodBalances.map(row=>row.method)} balances={openingBalances}
    disabled={!initialDataReady || dataLoading} onSave={saveOpeningBalances} />}
/></section>

<section className="grid gap-6 lg:grid-cols-[380px_1fr]">
  <div className="space-y-6">
<Card className={`mh-add-card ${addRecordTheme.card}`}>
  <div className={`mh-add-header -mx-5 -mt-5 mb-5 rounded-t-2xl bg-gradient-to-r ${addRecordTheme.header} px-5 py-4 text-white`}>
    <div className="flex items-center justify-between gap-3">
      <div className="mh-add-header__main min-w-0">
        <h2 className="text-xl font-bold">{splitMode?(isChinese?"− 分账支出":"− Split Expense"):addRecordTheme.title}</h2>
        
        <button type="button" ref={recordsTriggerRef} onClick={() => { setRecordsOpenSource("card"); setRecordsOpen(true); }}
          aria-haspopup="dialog" aria-expanded={recordsOpen}
          className="mh-add-records-link mh-modal-trigger mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/35 bg-white/15 px-3 py-2 text-sm font-bold text-white transition hover:bg-white/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
          <span aria-hidden="true">📋</span><span>Transaction Records</span>
        </button>
      </div>
      <div className="mh-add-header__icon shrink-0 rounded-2xl bg-white/20 px-3 py-2 text-2xl">{addRecordTheme.icon}</div>
    </div>
  </div>
            {activeActivity(activities)&&<button type="button"
              ref={activityStatusTriggerRef} disabled={!initialDataReady||dataLoading}
              aria-haspopup="dialog"
              aria-label={isChinese?"打开旅行／活动记账以暂停活动":"Open Activity Mode to pause this activity"}
              onClick={()=>setActivityOpenRequest(count=>count+1)}
              className="mh-modal-trigger mx-4 mt-3 flex max-w-[calc(100%-2rem)] items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-left text-xs font-bold text-amber-900 transition hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-600 disabled:opacity-60">
              <span aria-hidden="true">🎒</span>
              <span className="min-w-0 break-words" data-i18n-ignore>{activeActivity(activities).title}</span>
              <span aria-hidden="true">·</span>
              <span>{form.type==="expense"
                ? (isChinese?"新支出自动关联 · 点击暂停":"New Expenses auto-tagged · Tap to pause")
                : (isChinese?"收入不计入活动消费 · 点击管理":"Income excluded from activity spending · Tap to manage")}</span>
              <span className="ml-auto shrink-0" aria-hidden="true">↗</span>
            </button>}
            {recordSaving&&<p role="status" aria-live="polite" className="mt-2 text-xs font-semibold text-slate-600">{isChinese?"正在保存，请勿重复输入…":"Saving record… Please wait before entering the next one."}</p>}
            <form id="mh-stage2-add-record-form" inert={recordSaving} aria-busy={recordSaving} onSubmit={splitMode?submitActivitySplit:addRecord} className="mh-add-form mt-5 space-y-4 scroll-mt-24">
              <div className="mh-entry-type grid grid-cols-2 gap-3 rounded-2xl bg-slate-100 p-1"><button
  type="button"
  disabled={splitBusy} onClick={() => setForm((p) => ({ ...p, type: "expense" }))}
  className={`rounded-xl px-3 py-2 text-sm font-semibold transition ${form.type === "expense" ? "bg-red-600 text-white shadow-sm" : "text-slate-500 hover:bg-red-50 hover:text-red-700"}`}
>
  💸 Expense
</button>

<button
  type="button"
  disabled={splitBusy||splitMode} onClick={() => setForm((p) => ({ ...p, type: "income" }))}
  className={`rounded-xl px-3 py-2 text-sm font-semibold transition ${form.type === "income" ? "bg-green-600 text-white shadow-sm" : "text-slate-500 hover:bg-green-50 hover:text-green-700"}`}
>
  💰 Income
</button></div>
{isActivityProtocolEnvironment&&(splitMode||splitActivity&&form.type==="expense")&&<button type="button" disabled={splitBusy||dataLoading||!initialDataReady} onClick={()=>{if(splitMode){if(!window.confirm(isChinese?"取消分账草稿？":"Discard this split draft?"))return;setForm(p=>({...p,amount:"",note:""}));setFxForeignAmount("");}setSplitDraft(newActivitySplitDraft());setSplitForActivity(splitMode?null:splitActivity.id);}} aria-pressed={splitMode} style={{gridColumn:"1 / -1"}} className="mh-entry-split-toggle min-h-10 rounded-xl border px-3 py-2 text-sm font-semibold">{splitMode?(isChinese?"返回普通支出":"Ordinary Expense"):(isChinese?"👥 分账":"👥 Split Expense")}</button>}
<label className={"mh-entry-amount " + (fxCurrency==="MYR"?"block":"hidden")}>
  <span className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium text-slate-600">
    <span>Amount (RM)</span>
    <span className="inline-flex rounded-lg bg-slate-100 p-1 text-xs" role="group" aria-label="Amount input mode">
      <button type="button" aria-pressed={amountEntryMode === "rm"}
        onClick={() => {
          if (amountEntryMode !== "rm") setForm(previous => ({ ...previous, amount: "" }));
          setAmountEntryMode("rm");
        }}
        className={`rounded-md px-2 py-1 font-semibold ${amountEntryMode === "rm" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}>
        RM typing
      </button>
      <button type="button" aria-pressed={amountEntryMode === "cents"}
        onClick={() => {
          setAmountEntryMode("cents");
          setForm(previous => ({
            ...previous,
            amount: Number.isFinite(Number(previous.amount)) ? Number(previous.amount).toFixed(2) : previous.amount,
          }));
        }}
        className={`rounded-md px-2 py-1 font-semibold ${amountEntryMode === "cents" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}>
        Cents keypad
      </button>
    </span>
  </span>
  <input
    disabled={splitBusy}
    value={form.amount === "0.00" ? "" : form.amount}
    onChange={(event) =>
      setForm((previous) => ({
        ...previous,
        amount: amountEntryMode === "cents" ? formatMoneyTyping(event.target.value) : event.target.value,
      }))
    }
    type="text"
    inputMode={amountEntryMode === "cents" ? "numeric" : "decimal"}
    onFocus={event => { if (amountEntryMode === "rm" && event.target.value) event.target.select(); }}
    title={amountEntryMode === "cents" ? "2455 means RM24.55" : "100 means RM100.00"}
    className="mt-1 w-full rounded-2xl border border-slate-200 px-4 py-3 outline-none"
  />

</label>
              <label className="mh-entry-category block">
  <span className="text-sm font-medium text-slate-600">Category</span>
  <select
    disabled={splitBusy}
    value={form.category}
    onChange={(event) => {
      const value = event.target.value;

      if (value === ADD_CATEGORY_VALUE) {
        const added = addCustomOption("category", form.type);
        if (added) setForm((previous) => ({ ...previous, category: added }));
        setDeleteOptionPanel({ kind: "", type: "" });
        return;
      }

      if (value === DELETE_CATEGORY_VALUE) {
        setDeleteOptionPanel({ kind: "category", type: form.type });
        return;
      }

      setForm((previous) => ({ ...previous, category: value }));
      setDeleteOptionPanel({ kind: "", type: "" });
    }}
    className="mt-1 w-full rounded-2xl border border-slate-200 px-4 py-3 outline-none"
  >
    {categoryOptionsFor(form.type).map((category) => (
      <option key={category} value={category}>
        {formatCategoryLabel(category)}
      </option>
    ))}
    <option value={ADD_CATEGORY_VALUE}>＋ Add new category...</option>
    <option value={DELETE_CATEGORY_VALUE}>🗑 Delete custom category...</option>
  </select>

  {renderDeleteCustomOptionPanel("category", form.type)}
</label>
<label className={"mh-entry-method "+(splitMode&&splitDraft.payerId!=="self"?"hidden":"block")}>
  <span className="text-sm font-medium text-slate-600">Method</span>
  <select
    disabled={splitBusy}
    value={form.method}
    onChange={(event) => {
      const value = event.target.value;

      if (value === ADD_METHOD_VALUE) {
        const added = addCustomOption("method", form.type);
        if (added) setForm((previous) => ({ ...previous, method: added }));
        setDeleteOptionPanel({ kind: "", type: "" });
        return;
      }

      if (value === DELETE_METHOD_VALUE) {
        setDeleteOptionPanel({ kind: "method", type: form.type });
        return;
      }

      setForm((previous) => ({ ...previous, method: value }));
      setDeleteOptionPanel({ kind: "", type: "" });
    }}
    className="mt-1 w-full rounded-2xl border border-slate-200 px-4 py-3 outline-none"
  >
    {methodOptionsFor(form.type).map((method) => (
      <option key={method} value={method}>
        {method}
      </option>
    ))}
    <option value={ADD_METHOD_VALUE}>＋ Add new method...</option>
    <option value={DELETE_METHOD_VALUE}>🗑 Delete custom method...</option>
  </select>

  {renderDeleteCustomOptionPanel("method", form.type)}
</label>
              <label className="mh-entry-date block"><span className="text-sm font-medium text-slate-600">Date</span><DateInput value={form.date} onChange={(date) => {if(!splitBusy)setForm((p) => ({ ...p, date }));}} /></label>
              <label className="mh-entry-note block"><span className="text-sm font-medium text-slate-600">Note</span><input disabled={splitBusy} value={form.note} onChange={(e) => setForm((p) => ({ ...p, note: e.target.value }))} className="mt-1 w-full rounded-2xl border border-slate-200 px-4 py-3 outline-none" /></label>
<div className="mh-entry-note-quick">
  <FinanceQuickNotes records={isActivityProtocolEnvironment?personalRecords:records} type={form.type} category={form.category}
    onChoose={note=>{if(!splitBusy)setForm(previous=>({...previous,note}));}} />
</div>
<div className="mh-entry-tools">
<section className={"mh-entry-currency" + (fxCurrency !== "MYR" ? " mh-entry-currency--active" : "")}>
  <FinanceCurrencyInput compact date={form.date} currency={fxCurrency}
    onCurrency={code=>{setFxCurrency(code);setFxQuote(null);setFxForeignAmount("");writeFxCurrencyPreference(user?.id,code,localStorage);}}
    foreignAmount={fxForeignAmount} onForeignAmount={setFxForeignAmount}
    quote={fxQuote} onQuote={setFxQuote} disabled={!initialDataReady||dataLoading||splitBusy}/>
</section>
<section className="mh-entry-calculator">
  <button type="button" ref={calculatorTriggerRef} className="mh-entry-aux-toggle mh-entry-calculator-button mh-modal-trigger"
    aria-haspopup="dialog" aria-expanded={calculatorOpen} aria-label={isChinese ? "打开小计算器" : "Open calculator"}
    disabled={fxCurrency !== "MYR"}
    title={fxCurrency !== "MYR" ? (isChinese ? "外币交易请直接填写原始外币金额" : "Enter the original foreign amount in the currency field") : ""}
    onClick={() => setCalculatorOpen(true)}>
    <span aria-hidden="true">▦</span> {isChinese ? "小计算器" : "Calculator"}
    <span className="ml-auto text-base" aria-hidden="true">↗</span>
  </button>
</section>
</div>
{splitMode&&splitActivityChanged&&<p role="alert" className="text-sm text-amber-700" style={{gridColumn:"1 / -1"}}>{isChinese?"原活动已变更；草稿保留。请恢复原活动或取消草稿。":"Original Activity changed; draft retained. Resume it or discard the draft."}</p>}
{splitMode&&!splitActivityChanged&&<FinanceActivitySplitFields activity={splitActivity} form={form} currency={fxCurrency} foreignAmount={fxForeignAmount} quote={fxQuote} draft={splitDraft} onChange={setSplitDraft} splits={splitEntries} disabled={splitBusy||dataLoading}/>}
<button type="submit" disabled={splitBusy||(splitMode&&(dataLoading||splitActivityChanged||form.date>localToday))} className={`mh-entry-save w-full rounded-2xl px-4 py-3 text-sm font-bold text-white transition ${addRecordTheme.button}`}>
  {splitMode?(isChinese?"保存分账":"Add Split Expense"):form.type === "income" ? "Add Income" : "Add Expense"}
</button>
    </form>
    </Card>
    <FinanceOverlay open={calculatorOpen}
      title={isChinese ? "小计算器" : "Calculator"}
      onClose={() => setCalculatorOpen(false)}
      widthClass="max-w-sm" triggerRef={calculatorTriggerRef}>
      <FinanceCalculatorKeypad
        expression={calculationText}
        result={calculationResult}
        isChinese={isChinese}
        onKey={pressCalculatorKey}
        onEquals={previewCalculatorResult}
        onFill={() => { if (fillCalculation()) setCalculatorOpen(false); }}
      />
    </FinanceOverlay>


<FinanceTransferPanel
  transferForm={transferForm}
  setTransferForm={setTransferForm}
  methodOptions={uniqueOptions(accountMethodOptions, transfers.flatMap(row => [row.fromMethod,row.toMethod]))}
  transfers={transfers}
  deletedTransfers={deletedTransfers}
  undoTransfer={undoTransfer}
  onTransfer={addTransfer}
  onUpdateTransfer={updateTransfer}
  onDeleteTransfer={deleteTransfer}
  onRestoreTransfer={restoreTransfer}
  disabled={!initialDataReady||dataLoading}
/>

  </div>

  <div className="space-y-6">
            <Card>
              <div className="mh-analysis-filter flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <h2 className="text-xl font-bold">{isChinese ? "筛选" : "Filters"}</h2>
                <div className="mh-analysis-filter__controls flex flex-wrap items-center gap-2">
                  <select value={filterMode} onChange={event => {setFilterMode(event.target.value);if(event.target.value==="activity"&&!selectableActivities.some(a=>a.id===activityFilterId))setActivityFilterId(activeActivity(activities)?.id??selectableActivities[0]?.id??"");}}
                    aria-label={isChinese ? "筛选时间范围" : "Date range"}
                    className="rounded-2xl border border-slate-200 px-3 py-3 outline-none">
                    <option value="all">{isChinese ? "全部" : "All Time"}</option>
                    <option value="month">{isChinese ? "按月份" : "By Month"}</option>
                    <option value="year">{isChinese ? "按年份" : "By Year"}</option>
                    <option value="recent30">{isChinese ? "最近 30 天" : "Last 30 Days"}</option>
                    <option value="recent7">{isChinese ? "最近 7 天" : "Last 7 Days"}</option>
                    <option value="recent3">{isChinese ? "最近 3 天" : "Last 3 Days"}</option>
                    {selectableActivities.length>0&&<option value="activity">{isChinese?"按活动":"By Activity"}</option>}
                  </select>
                  {activityView&&<select value={activityFilterId} aria-label={isChinese?"选择活动":"Choose Activity"} onChange={e=>setActivityFilterId(e.target.value)} className="rounded-2xl border px-3 py-3 outline-none"><option value="">{isChinese?"选择活动":"Choose Activity"}</option>{selectableActivities.map(a=><option key={a.id} value={a.id} data-i18n-ignore>{a.title}</option>)}</select>}
                  {filterMode === "month" && <input type="month" value={selectedMonth}
                    onChange={event => setSelectedMonth(event.target.value)}
                    aria-label={isChinese ? "选择月份" : "Choose month"}
                    className="rounded-2xl border border-slate-200 px-3 py-3 outline-none" />}
                  {filterMode === "year" && <input type="number" value={selectedYear}
                    onChange={event => setSelectedYear(event.target.value)}
                    aria-label={isChinese ? "选择年份" : "Choose year"}
                    className="rounded-2xl border border-slate-200 px-3 py-3 outline-none" />}
                  <button type="button" ref={categoryPickerTriggerRef} aria-haspopup="dialog"
                    aria-expanded={categoryPickerOpen} aria-label={isChinese ? "选择分析分类" : "Choose analysis category"}
                    onClick={() => setCategoryPickerOpen(true)}
                    className="mh-modal-trigger mh-analysis-filter__category rounded-2xl border border-slate-200 bg-white px-3 py-3 text-sm font-semibold text-slate-700">
                    <span aria-hidden="true">◈</span>
                    <span className="min-w-0 truncate" data-i18n-ignore={!!selectedCategoryFilter}>
                      {selectedCategoryFilter ? formatCategoryLabel(selectedCategoryFilter.category) : (isChinese ? "选择 Category" : "Select Category")}
                    </span>
                    <span aria-hidden="true">⌄</span>
                  </button>
                  <button type="button" onClick={() => setTextSearchOpen(v => keyword ? true : !v)}
                    aria-expanded={textSearchOpen || Boolean(keyword)} aria-label={isChinese ? "文字搜索" : "Text search"}
                    title={isChinese ? "文字搜索" : "Text search"}
                    className={"mh-analysis-filter__search rounded-2xl border px-3 py-3 text-lg "+
                      (keyword ? "border-blue-400 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-700")}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
                      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>
                    </svg>
                  </button>
                </div>
              </div>
              {activityView&&<p className="mt-2 text-xs text-slate-500">{isChinese?"仅统计关联此活动的支出及分账还款。全局账户余额及月度预算不变。":"Only linked Activity expenses and split repayments are included. Global account balances and monthly budgets are unchanged."}</p>}
              {(textSearchOpen || keyword) && (
                <div className="mh-analysis-filter__keyword mt-3 flex items-center gap-2">
                  <input value={keyword} onChange={event => setKeyword(event.target.value)}
                    autoFocus={textSearchOpen}
                    aria-label={isChinese ? "搜索分类、支付方式或备注" : "Search category, method or note"}
                    placeholder={isChinese ? "搜索分类、付款方式或备注" : "Search category, method or note"}
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2.5 outline-none" />
                  <button type="button" onClick={() => { setKeyword(""); setTextSearchOpen(false); }}
                    className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-600">
                    {isChinese ? "清除" : "Clear"}
                  </button>
                </div>
              )}
              {selectedCategoryFilter && (
                <div className="mh-analysis-filter__scope mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-600">
                    {isChinese ? "当前分类：" : "Category: "}
                    <span data-i18n-ignore>{formatCategoryLabel(selectedCategoryFilter.category)}</span>
                  </span>
                  <button type="button" onClick={() => setCategoryFilterKey("all")}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1 font-semibold text-slate-700">
                    {isChinese ? "全部分类" : "All Categories"} ×
                  </button>
                  <span className="text-slate-500">
                    {isChinese ? "真实期间余额不受分类筛选影响" : "Real period balance is not category-filtered"}
                  </span>
                </div>
              )}
            </Card>
            <FinanceOverlay open={categoryPickerOpen}
              title={isChinese ? "选择分类" : "Select Category"}
              widthClass="max-w-lg" triggerRef={categoryPickerTriggerRef}
              onClose={() => setCategoryPickerOpen(false)}>
              <FinanceCategoryFilterPicker choices={categoryChoices}
                selectedKey={selectedCategoryFilter?.key || "all"}
                formatCategoryLabel={formatCategoryLabel} isChinese={isChinese}
                onSelect={key => {
                  setCategoryFilterKey(key);
                  setTrendCategory("all");
                  setTopExpenseCategory("all");
                  setCategoryPickerOpen(false);
                }}
              />
            </FinanceOverlay>
            <section className="grid gap-4 md:grid-cols-3">
              <StatCard title="Filtered Income" value={money(filteredIncome)} icon="📈"
                 desc={selectedCategoryFilter?.type==="expense" ? "Entire period income (comparison baseline)"
                   : selectedCategoryFilter?.type==="income" ? "Income in selected category" : "Current filter: " + filterLabel} />
              <StatCard title="Filtered Expense" value={money(filteredExpense)} icon="📉"
                 desc={selectedCategoryFilter?.type==="income" ? "Entire period expense (comparison baseline)"
                   : selectedCategoryFilter?.type==="expense" ? "Expense in selected category" : "Current filter: " + filterLabel}
                action={<button type="button" ref={budgetTriggerRef} aria-label="Open Monthly Budget" aria-haspopup="dialog"
                  aria-expanded={budgetOpen} title="Monthly Budget / 分类预算"
                  onClick={() => setBudgetOpen(true)}
                  className="mh-modal-trigger flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-xl text-amber-900 ring-1 ring-amber-200 transition hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-600">
                    📊
                </button>}
              />
              {activityView?<BalanceCard title={isChinese?"活动资金净变化":"Activity cash change"} value={activityScope.actualCashMinor/100} desc={isChinese?"实际活动付款及还款":"Actual Activity payments and repayments"} limit={null}/>:<BalanceCard title="Filtered Balance" value={periodIncome - periodExpense} desc={"Period net change (Opening Balance excluded): " + filterLabel} limit={null} />}
            </section>
            <FinanceOverlay open={budgetOpen} title="Monthly Budget / 分类预算"
              onClose={() => {
                if (budgetDraftDirty && !localizedFinanceConfirm("Discard unsaved budget changes?")) return;
                setBudgetDraftDirty(false);
                setBudgetOpen(false);
              }}
              widthClass="max-w-3xl" triggerRef={budgetTriggerRef}>
              <FinanceBudgetPanel
                embedded
                records={personalRecords}
                budgetMonth={budgetMonth}
                setBudgetMonth={setBudgetMonth}
                monthRows={monthRows}
                budgetTemplate={budgets}
                categories={expenseCategoryOptions}
                onSaveMonthly={saveMonthlyBudget}
                onSaveTemplate={saveTemplateBudget}
                onDirtyChange={setBudgetDraftDirty}
              />
            </FinanceOverlay>
            <section className="grid items-start gap-4">
              <HeatmapCard days={heatmapDays} label={filterLabel} records={periodRecords}
                 allRecords={activityView?activityScope.ordinary:records} detailRecords={activityView?activityScope.records:personalRecords} splitEntries={activityView?activityScope.events:activeSplits} transfers={activityView?[]:transfers} claims={activityView?[]:claims}
                 claimRepayments={activityView?[]:claimRepayments} recurringBills={activityView?[]:recurringBills}
                 forecastPlans={activityView?[]:forecastPlans} filterMode={activityView?"all":filterMode}
                 selectedMonth={selectedMonth} selectedYear={selectedYear}
                 asOfDate={localToday} key={activityView?activityFilterId:"ordinary"} ownerKey={user?.id}/>
              {!activityView&&<FinanceForecastPanel
                records={personalRecords}
                selectedMonth={forecastMonth}
                asOfDate={localToday}
                plannedIncomes={forecastPlans}
                openingBalanceTotal={openingBalanceTotal}
                claimMovements={cashAdjustments}
                 onSavePlans={saveExpectedIncomePlans}
              />}
              <div className="min-w-0">
                <TopExpensesCard
                  records={topExpenses} label={filterLabel}
                  category={activeExpenseCategory || topExpenseCategory} setCategory={setTopExpenseCategory}
                  lockedCategory={Boolean(activeExpenseCategory)}
                  expenseCategoryOptions={expenseCategoryOptions}
                />
              </div>
            </section>
            <section className="grid gap-6 xl:grid-cols-2">
              <Card><h2 className="text-xl font-bold">Daily Income vs Expense</h2><p className="mt-1 text-sm text-slate-500">Current range: {filterLabel}</p><div className="mt-4 h-[270px] min-w-0 sm:h-64">{dailyData.length ? <FinanceNativeChart rows={dailyData} kind="bars" label="Daily Income vs Expense" maxTicksMobile={4} /> : <div className="flex h-full items-center justify-center text-slate-500">No data.</div>}</div><div className="mt-5 rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200"><div className="mb-2 flex justify-between gap-2"><p className="text-sm font-bold text-slate-700">消费趋势图</p><select
  value={activeExpenseCategory || trendCategory}
  disabled={Boolean(activeExpenseCategory)}
  onChange={(e) => setTrendCategory(e.target.value)}
  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
>
  <option value="all">全部分类</option>
  {expenseCategoryOptions.map((category) => (
    <option key={category} value={category}>
      {formatCategoryLabel(category)}
    </option>
  ))}
</select></div><div className="mh-modal-trigger h-[188px] min-w-0 cursor-zoom-in rounded-xl sm:h-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500"
  ref={spendingTrendTriggerRef} role="button" tabIndex={0} aria-label="Expand Spending Trend" title="Click to expand Spending Trend"
  onClick={() => setExpandedTrend("expense")}
  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setExpandedTrend("expense"); } }}>
  {trendData.length ? <FinanceNativeChart rows={trendData} kind="expense" compact label="Spending Trend" hidePointsOnMobile maxTicksMobile={4} /> : <div className="flex h-full items-center justify-center text-slate-500">No expense trend data.</div>}</div><div className="mt-4 border-t border-slate-200 pt-3"><p className="mb-2 text-sm font-bold text-slate-700" title="Actual cumulative balance includes opening amounts and prior records; category and keyword filters do not change it.">{activityView?(isChinese?"活动资金变化趋势":"Activity cash trend"):"Filtered Balance Trend"}</p><div className="mh-modal-trigger h-[188px] min-w-0 cursor-zoom-in rounded-xl sm:h-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500"
  ref={balanceTrendTriggerRef} role="button" tabIndex={0} aria-label="Expand Filtered Balance Trend" title="Click to expand Balance Trend"
  onClick={() => setExpandedTrend("balance")}
  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setExpandedTrend("balance"); } }}>
  {trendData.length ? <FinanceNativeChart rows={trendData} kind="balance" alertLimit={activityView?0:balanceLimit} compact label={activityView?"Activity cash trend":"Filtered Balance Trend"} hidePointsOnMobile maxTicksMobile={4} /> : <div className="flex h-full items-center justify-center text-slate-500">No balance trend data.</div>}</div></div></div></Card>
              <Card>
                <h2 className="text-xl font-bold">Expense by Category</h2>
                <div className="mt-4 min-w-0">
                  <FinanceCategoryBubbleChart data={categoryData} emptyText="No expense data." />
                </div>
                <div className="mt-4 rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200">
                  <div className="mb-2 flex flex-wrap justify-between gap-2">
                    <p className="text-sm font-bold text-slate-700">Method Ratio</p>
                    {isActivityProtocolEnvironment&&splitProjection.personalRows.length>0&&<p className="text-xs text-slate-500">{isChinese?"按个人支出份额统计，包含朋友代付；非实际账户扣款。":"Personal expense shares, including friend-paid expenses; not actual account debits."}</p>}
                    
                  </div>
                  <div className="mt-3 min-w-0">
                    <FinanceMethodDonutChart data={methodData} emptyText="No method data." />
                  </div>
                </div>
              </Card>
            </section>
            <FinanceExpandedTrendOverlay
              open={expandedTrend !== null}
              triggerRef={expandedTrend === "balance" ? balanceTrendTriggerRef : spendingTrendTriggerRef}
              kind={expandedTrend || "expense"}
              onKindChange={setExpandedTrend}
              onClose={() => setExpandedTrend(null)}
              data={trendData}
              dailyData={expandedTrend === "balance" ? periodDailyData : dailyData}
              records={expandedTrend === "balance" ? periodRecords : chartRecords}
              category={activeExpenseCategory || trendCategory}
              alertLimit={activityView?0:balanceLimit}
              filterLabel={filterLabel}
            />
          </div>
        </section>

       <FinanceOverlay open={recordsOpen} title="Transaction Records"
         onClose={() => { setRecordsOpen(false); setDeleteConfirm(null); }} widthClass="max-w-6xl" showTitle={false} triggerRef={recordsOpenSource === "nav" ? recordsNavTriggerRef : recordsTriggerRef}>
       <Card>
  <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
    <div>
      <h2 className="text-xl font-bold">Transaction Records</h2>
      <p className="mt-1 text-sm text-slate-500">
        {advancedFilter
          ? "Showing "+(advancedResults.rows?.length||0)+" advanced-search records · global sort"
          : "Showing "+filteredRecords.length+" records for "+filterLabel+""}
      </p>
    </div>

  </div>

  {isActivityProtocolEnvironment&&cashOnlySplits.some(b=>(!activityView||b.activityId===activityFilterId))&&<details className="mt-2 rounded-xl border p-2 text-sm"><summary className="cursor-pointer">{isChinese?"全部零份额垫付记录（不计个人支出，不受日期筛选影响）":"All zero-share advances (not personal expense; outside date filter)"}</summary>{cashOnlySplits.filter(b=>!activityView||b.activityId===activityFilterId).map(b=><div key={b.id} className="flex flex-wrap items-center justify-between gap-2 border-t py-2"><span data-i18n-ignore>{b.date} · {b.category} · {money((b.actualCashMinor??b.cashMinor)/100)} · {b.method}</span><button type="button" className="rounded-lg border px-2 py-1 text-xs" onClick={()=>openSplitRecord({activityId:b.activityId,splitId:b.id})}>{isChinese?"查看分账":"View split"}</button></div>)}</details>}
  <FinanceAdvancedFilters
    active={advancedFilter} onApply={setAdvancedFilter}
    savedFilters={savedFilters} onSave={saveSavedFilters}
    categoryOptions={[...new Set([...expenseCategoryOptions,...incomeCategoryOptions])]}
    methodOptions={accountMethodOptions}
    disabled={!initialDataReady||dataLoading}
  />
  {advancedFilter && (advancedResults.error
    ? <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{advancedResults.error}</p>
    : <FinanceAdvancedResults rows={advancedResults.rows} EditableCell={EditableCell}
        onUpdate={updateRecord} onDelete={deleteRecord} onEditFx={openFxEdit} onEditSplit={openSplitRecord}
        categoryOptionsFor={categoryOptionsFor} methodOptionsFor={methodOptionsFor}
        getActivityLabel={id=>activityOfRecord(id,personalActivityLinks,activities)?.title||""}/>)}
  {!advancedFilter && <div className="mt-5 space-y-3">
    {groupedTransactionRecords.length === 0 && (
      <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm text-slate-400 ring-1 ring-slate-100">
        No records found.
      </div>
    )}

    {groupedTransactionRecords.map((group) => {
      const isOpen = openDates[group.date] ?? false;
      const dayBalance = group.income - group.expense;

      return (
        <div key={group.date} className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200">
          <button
            type="button"
            onClick={() => toggleDateGroup(group.date)}
            className="flex w-full flex-col gap-3 bg-slate-50 px-4 py-4 text-left transition hover:bg-slate-100 md:flex-row md:items-center md:justify-between"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-900 text-sm font-bold text-white">
                {isOpen ? "−" : "+"}
              </span>
              <div>
                <p className="font-mono text-sm font-bold text-slate-900">{group.date}</p>
                <p className="text-xs text-slate-500">
                  {group.records.length} record{group.records.length > 1 ? "s" : ""}
                </p>
              </div>
            </div>

            <div className="mh-day-totals grid grid-cols-1 gap-2 text-xs sm:grid-cols-3 md:min-w-[360px]">
              <div className="rounded-xl bg-green-50 px-3 py-2 text-right font-bold text-green-700">
                +{money(group.income)}
              </div>
              <div className="rounded-xl bg-red-50 px-3 py-2 text-right font-bold text-red-700">
                -{money(group.expense)}
              </div>
              <div className={`rounded-xl px-3 py-2 text-right font-bold ${dayBalance >= 0 ? "bg-slate-100 text-slate-900" : "bg-red-100 text-red-700"}`}>
                {money(dayBalance)}
              </div>
            </div>
          </button>

          {isOpen && (
            <div className="hidden overflow-x-auto px-4 pb-4 md:block">
              <table className="mt-3 w-full min-w-[920px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200">
                    <th className="pb-3 pr-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Date</th>
                    <th className="pb-3 pr-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Type</th>
                    <th className="pb-3 pr-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Category</th>
                    <th className="pb-3 pr-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Method</th>
                    <th className="pb-3 pr-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Amount</th>
                    <th className="pb-3 pr-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Note</th>
                    <th className="pb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Actions</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {group.records.map((record) => record.source==="activity-split"?<tr key={record.id}><td className="py-3 pr-4">{record.date}</td><td>Split Expense</td><td>{formatCategoryLabel(record.category)}</td><td>{record.method}</td><td className="font-bold text-red-700">−{money(record.amount)}{record.fx_currency&&<div className="text-xs">{record.fx_currency} {record.fx_amount}</div>}</td><td data-i18n-ignore>{record.note}</td><td><button type="button" className="underline text-xs" onClick={()=>openSplitRecord(record)}>{isChinese?"编辑／删除分账":"Edit / remove split"}</button></td></tr>:(
                    <tr key={record.id} className="group hover:bg-slate-50">
                      <td className="py-3 pr-4 font-mono text-xs text-slate-600">
                        <EditableCell value={record.date} field="date" recordType={record.type} recordVersion={record.version} onSave={(v,opened) => updateRecord(record.id, "date", v,opened)}
categoryOptionsFor={categoryOptionsFor}
  methodOptionsFor={methodOptionsFor} />
                      </td>

                      <td className="py-3 pr-4">
<span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${recordTypeStyle(record.type).badge}`}>
  {recordTypeStyle(record.type).label}
</span>
                      </td>

                      <td className="py-3 pr-4 font-medium text-slate-800">
                        <EditableCell value={record.category} field="category" recordType={record.type} recordVersion={record.version} onSave={(v,opened) => updateRecord(record.id, "category", v,opened)}
categoryOptionsFor={categoryOptionsFor}
  methodOptionsFor={methodOptionsFor} />
                      </td>

                      <td className="py-3 pr-4 text-slate-600">
                        <EditableCell value={recordMethod(record)} field="method" recordType={record.type} recordVersion={record.version} onSave={(v,opened) => updateRecord(record.id, "method", v,opened)}
categoryOptionsFor={categoryOptionsFor}
  methodOptionsFor={methodOptionsFor} />
                      </td>

<td className={`py-3 pr-4 font-bold ${recordTypeStyle(record.type).amount}`}>
  <span className="mr-1">{recordTypeStyle(record.type).sign}</span>
  {record.fx_currency
    ? <span className="font-semibold">{money(record.amount)}</span>
    : <EditableCell value={record.amount} field="amount" recordType={record.type} recordVersion={record.version}
        onSave={(v,opened) => updateRecord(record.id, "amount", v,opened)}
        categoryOptionsFor={categoryOptionsFor} methodOptionsFor={methodOptionsFor}/>}
  {record.fx_currency&&<div className="mt-1 text-xs text-slate-500" data-i18n-ignore>
    {record.fx_currency} {record.fx_amount} · 1 {record.fx_currency} = RM{record.fx_rate}
  </div>}
  {record.fx_currency&&<button type="button" aria-haspopup="dialog" onClick={e=>openFxEdit(record,e.currentTarget)}
    className="mt-1 rounded-lg border border-blue-200 px-2 py-1 text-xs font-bold text-blue-700">FX Edit</button>}
</td>

                      <td className="py-3 pr-4 text-slate-500">
                        <EditableCell value={record.note || ""} field="note" recordType={record.type} recordVersion={record.version} onSave={(v,opened) => updateRecord(record.id, "note", v,opened)} categoryOptionsFor={categoryOptionsFor}
  methodOptionsFor={methodOptionsFor} />
                        {record.type==="expense"&&activityOfRecord(record.id,activityLinks,activities)&&<span data-i18n-ignore
                          className="ml-1 inline-flex max-w-40 truncate rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                          🎒 {activityOfRecord(record.id,activityLinks,activities).title}
                        </span>}
                      </td>

                      <td className="py-3">
                        {deleteConfirm === record.id ? (
                          <span className="flex items-center gap-1">
                            <button onClick={() => deleteRecord(record.id)} className="rounded-lg bg-red-600 px-2 py-1 text-xs font-bold text-white">Confirm</button>
                            <button onClick={() => setDeleteConfirm(null)} className="rounded-lg bg-slate-200 px-2 py-1 text-xs font-bold text-slate-700">Cancel</button>
                          </span>
                        ) : (
                          <button
                            onClick={() => setDeleteConfirm(record.id)}
                            className="rounded-lg px-2 py-1 text-xs font-bold text-red-700 opacity-100 transition hover:bg-red-50 md:text-slate-400 md:opacity-0 md:hover:text-red-600 md:group-hover:opacity-100"
                          >
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {isOpen && (
            <div className="px-3 pb-4 md:hidden">
              <FinanceMobileRecords
                records={group.records}
                categoryOptionsFor={categoryOptionsFor}
                methodOptionsFor={methodOptionsFor}
                onUpdate={updateRecord}
                onDelete={deleteRecord}
                onEditFx={openFxEdit} onEditSplit={openSplitRecord}
                getActivityLabel={id=>activityOfRecord(id,personalActivityLinks,activities)?.title||""}
              />
            </div>
          )}
        </div>
      );
    })}
  </div>}

  {!advancedFilter && filteredRecords.length > 0 && (
    <div className="mt-5 rounded-2xl bg-slate-50 p-4 text-sm ring-1 ring-slate-100">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <p className="font-semibold text-slate-500">Total ({filteredRecords.length} records)</p>
        <div className="flex flex-wrap gap-2">
          <span className="rounded-xl bg-green-50 px-3 py-2 text-xs font-bold text-green-600">+{money(transactionFilteredIncome)}</span>
          <span className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-600">-{money(transactionFilteredExpense)}</span>
          <span className={`rounded-xl px-3 py-2 text-xs font-bold ${transactionFilteredIncome - transactionFilteredExpense >= 0 ? "bg-white text-slate-900" : "bg-red-100 text-red-700"}`}>
            = {money(transactionFilteredIncome - transactionFilteredExpense)}
          </span>
        </div>
      </div>
    </div>
  )}
</Card>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold">Recycle Bin / 回收站</h2>
              <p className="mt-1 text-sm text-slate-500">
                {deletedRecords.length+removedSplitBills.length} saved deleted records · Deleted expenses are excluded; actual split repayments are retained.
              </p>
            </div>
            <button type="button" onClick={() => setTrashOpen((value) => !value)}
              aria-expanded={trashOpen}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold hover:bg-slate-50">
              {trashOpen ? "Hide Recycle Bin" : "Open Recycle Bin"}
            </button>
          </div>
          {trashOpen && (
            <div className="mt-4 space-y-2">
              {isActivityProtocolEnvironment&&removedSplitBills.map(b=><div key={b.id} className="flex flex-wrap justify-between gap-2 rounded-xl border p-3 text-sm"><span data-i18n-ignore>{b.date} · {b.category} · {money(b.totalMinor/100)}</span><button type="button" className="rounded-lg border px-2 py-1 text-xs" onClick={()=>openSplitRecord({activityId:b.activityId,splitId:b.id})}>{isChinese?"在活动回收站查看／恢复":"View / restore in Activity"}</button></div>)}
              {deletedRecords.length === 0 && removedSplitBills.length===0 ? (
                <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">The Recycle Bin is empty.</p>
              ) : deletedRecords.slice().sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at)).map((record) => (
                <div key={record.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900">{record.category} · {money(record.amount)}</p>
                    <p className="text-xs text-slate-500">{record.date} · {record.type} · {recordMethod(record)} · {record.note ? <span data-i18n-ignore>{record.note}</span> : "No note"}</p>
                    <p className="mt-1 text-xs text-slate-400">Deleted {new Date(record.deleted_at).toLocaleString("en-MY")}</p>
                  </div>
                  <button type="button" onClick={() => restoreRecord(record.id)}
                    className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700">
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
          
        </Card>
       </FinanceOverlay>

        <FinanceInsightsDock
           claims={claims} claimRepayments={claimRepayments}
           methodsForClaims={accountMethodOptions}
           onCreateClaim={handleCreateClaim} onSubmitClaim={handleSubmitClaim}
           onCancelClaim={handleCancelClaim} onRepayClaim={handleRepayClaim}
           onVoidClaimRepayment={handleVoidClaimRepayment}
           claimOpenRequest={claimOpenRequest}
           onClaimOpenRequestHandled={()=>setClaimOpenRequest(null)}
          records={personalRecords} ordinaryRecords={records} monthRows={monthRows} budgetTemplate={budgets}
          totalBalance={totalBalance} userId={user?.id} asOfDate={localToday}
          goals={savingsGoals} onSaveSavingsGoals={saveSavingsGoals}
          savingsAvailability={savingsCalculation.data}
          calculationError={savingsCalculation.error}
          budgetMonth={savingsBudgetMonth}
          onOpenStage2Tool={openStage2DockTool}
          onOpenDataTool={(kind,trigger)=>{
            if(!initialDataReady||dataLoading)return;
            dataToolTriggerRef.current=trigger;
            setImportOpen(kind==="import");setExportOpen(kind==="export");
          }}
          activities={activities} activityLinks={activityLinks} personalActivityLinks={personalActivityLinks}
          splitEntries={splitEntries} onSaveSplit={saveSplitCommand} splitEnabled={isActivityProtocolEnvironment} splitSafetyEnabled={splitSafetyEnabled} splitBusy={splitBusy} splitCategories={expenseCategoryOptions}
          activityOpenRequest={activityOpenRequest} openSplitRequest={openSplitRequest} onOpenSplitHandled={()=>setOpenSplitRequest(null)}
          activityStatusTriggerRef={activityStatusTriggerRef}
          onActivityOpenRequestHandled={()=>setActivityOpenRequest(0)}
          onCreateActivity={startActivity} onUpdateActivity={changeActivity} onTrashActivity={trashActivity}
          onLinkActivity={associateActivityExpense} onUnlinkActivity={detachActivityExpense}
          disabled={!initialDataReady||dataLoading}
        />

        <FinanceFxRecordEditor record={records.find(r=>r.id===fxEditingId)||null}
          onSave={updateForeignRecord} onClose={()=>setFxEditingId(null)} triggerRef={fxEditTriggerRef}/>
        <FinanceRuleAssistant userId={user?.id} onOpenTool={openStage2DockTool}
          ctx={{ready:initialDataReady&&!dataLoading,records:personalRecords,totalBalance,
            methods:methodBalances,monthRows,budgets,reviewState,bills:recurringBills,
            activities:selectableActivities,activityLinks:personalActivityLinks,goals:savingsGoals,forecastPlans,openingBalanceTotal,
             claimMovements:cashAdjustments,asOfDate:localToday,forecastMonth}}/>
        <footer className="pb-6 text-center text-xs text-slate-400">记账可视化软件 · Data synced with Supabase cloud · {personalRecords.length+cashOnlySplits.length} total records{isTestEnvironment&&<span> · {isChinese?"TEST：手机电脑请使用同一 Preview；旧版本不能读取新协议记录":"TEST: use the same Preview on both devices; old versions cannot read new protocol records"}</span>}</footer>
      </div>
    </div>
  </FinanceOverlaySuspensionContext.Provider>
  );
}


export default function FinanceVisualizerApp() {
  return <FinanceLanguageProvider><FinanceVisualizerAppContent /></FinanceLanguageProvider>;
}

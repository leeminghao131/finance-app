// Dashboard reads the same verified typed ledger as reports, never legacy-only totals.
import {deriveV3ReportContext,buildV3PeriodReport} from "./financeV3Reports.js";
import {v3BudgetForMonth,v3CashForecast,v3SearchTransactions} from "./financeV3Analytics.js";
import {requireCalendarDate} from "./financeCalendar.js";
export function deriveV3Dashboard(snapshot,{first,last,all=false}={}){
 const ctx=deriveV3ReportContext(snapshot),m=ctx.model;
 const today=requireCalendarDate(m.asOfDate),month=today.slice(0,7);
 const earliest=all?[...m.personalEntries,...ctx.cash,...m.splitTransactions].reduce((d,r)=>r.date<d?r.date:d,today):null;
 const period=buildV3PeriodReport(ctx,{first:earliest??first??month+"-01",last:last??today});
 const day=buildV3PeriodReport(ctx,{first:today,last:today});
 const top=rows=>rows.filter(r=>r.minor>0).slice().sort((a,b)=>b.minor-a.minor||a.category.localeCompare(b.category));
 const todayRows=v3SearchTransactions(ctx,{from:today,to:today});
 return {ctx,period,today:{date:today,incomeMinor:day.personal.incomeMinor,expenseMinor:day.personal.expenseMinor,count:todayRows.length,topCategory:top(day.personal.categories)[0]?.category??null},topCategories:top(period.personal.categories).slice(0,5),budget:v3BudgetForMonth(ctx,month),forecast:v3CashForecast(ctx,{month})};
}

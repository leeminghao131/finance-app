// Read-only presentation utilities. Never generate fake legacy records or write money.
import {calendarMonthEnd,requireCalendarDate,previousCalendarDays} from "./financeCalendar.js";
import {summarizeV3PersonalEntries} from "./financeV3ReadModel.js";
import {financeWrapped,cents} from "./financeStage1Analytics.js";
import {v3BudgetForMonth,v3MerchantMethodRatio} from "./financeV3Analytics.js";
export function v3LegacyRange(mode,{today,month,year,first,last}){
 requireCalendarDate(today);
 if(mode==="all")return {all:true,last:today};
 if(mode==="today")return {first:today,last:today};
 if(/^recent(3|7|30)$/.test(mode))return {first:previousCalendarDays(Number(mode.slice(6)),today),last:today};
 if(mode==="month"){const end=calendarMonthEnd(month);return {first:month+"-01",last:end<today?end:today};}
 if(mode==="year"){if(!/^\d{4}$/.test(year))throw Error("Invalid year");return {first:year+"-01-01",last:year+"-12-31"<today?year+"-12-31":today};}
 if(mode==="custom")return {first,last};
 throw Error("Unknown date range");
}
const rm=n=>n/100;
const sum=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n))throw Error("Amount exceeds safe precision");return n;};
export function compareV3Months(ctx,firstMonth,secondMonth){
 function summarize(month){
  const end=calendarMonthEnd(month),first=month+"-01";
  const p=summarizeV3PersonalEntries(ctx.model.personalEntries,{ownerId:ctx.model.ownerId,first,last:end});
  return {month,income:rm(p.incomeMinor),expense:rm(p.expenseMinor),net:rm(p.netMinor),count:p.count,categories:Object.fromEntries(p.categories.map(r=>[r.category,rm(r.minor)])),p};
 }
 const a=summarize(firstMonth),b=summarize(secondMonth);
 const keys=[...new Set([...Object.keys(a.categories),...Object.keys(b.categories)])];
 const get=(x,k)=>x.p.categories.find(r=>r.category===k)?.minor??0;
 return {first:a,second:b,changes:{income:rm(sum(b.p.incomeMinor,-a.p.incomeMinor)),expense:rm(sum(b.p.expenseMinor,-a.p.expenseMinor)),net:rm(sum(b.p.netMinor,-a.p.netMinor))},categories:keys.map(category=>({category,first:rm(get(a,category)),second:rm(get(b,category)),change:rm(sum(get(b,category),-get(a,category)))})).sort((x,y)=>Math.max(Math.abs(y.first),Math.abs(y.second))-Math.max(Math.abs(x.first),Math.abs(x.second))||x.category.localeCompare(y.category))};
}
// Calculator is display-only; no eval/Function, no change to either amount parser.
export function calculateV3Entry(text){
 const s=String(text).replaceAll("×","*").replaceAll("÷","/").replace(/\s/g,"");
 if(!s||s.length>100)throw Error("Invalid calculation");
 let i=0;
 const factor=()=>{if(s[i]==="+"){i++;return factor();}if(s[i]==="-"){i++;return -factor();}if(s[i]==="("){i++;const n=expr();if(s[i++]!==")")throw Error("Invalid calculation");return n;}const m=/^(?:\d+(?:\.\d*)?|\.\d+)/.exec(s.slice(i));if(!m)throw Error("Invalid calculation");i+=m[0].length;return Number(m[0]);};
 const term=()=>{let n=factor();while(s[i]==="*"||s[i]==="/"){const op=s[i++],v=factor();n=op==="*"?n*v:n/v;if(!Number.isFinite(n))throw Error("Invalid calculation");}return n;};
 const expr=()=>{let n=term();while(s[i]==="+"||s[i]==="-"){const op=s[i++],v=term();n=op==="+"?n+v:n-v;}return n;};
 const n=expr(),minor=Math.round(n*100);
 if(i!==s.length||n<0||!Number.isSafeInteger(minor))throw Error("Invalid calculation");
 return minor;
}
function wrappedSummary(ctx,first,last,activityId=null){
 const entries=ctx.model.personalEntries.filter(e=>e.date>=first&&e.date<=last&&(!activityId||e.activityId===activityId));
 const p=summarizeV3PersonalEntries(entries,{ownerId:ctx.model.ownerId,first,last});
 const notes=new Map(),methods=new Map();
 const purchases=entries.filter(e=>e.kind==="expense"&&e.minor>0&&["record","split","wallet"].includes(e.sourceType));
 for(const e of purchases){if(e.note)notes.set(e.note,(notes.get(e.note)||0)+1);}
 // Actual owner merchant payment methods, not inferred from another person's share.
 const inside=e=>e.date>=first&&e.date<=last&&(!activityId||(e.sourceType==="record"?ctx.model.personalEntries.find(p=>p.sourceType==="record"&&p.sourceId===e.sourceId)?.activityId:e.activityId)===activityId);
 for(const e of ctx.cash.filter(inside)){
  if(e.sourceType==="record"&&e.kind==="expense"||e.sourceType==="split"&&e.kind==="merchant-payment"){
   const k=e.method,actual=e.sourceType==="split"?ctx.model.splitTransactions.find(s=>s.sourceId===e.sourceId)?.fxDetails?.find(d=>d.paymentId===e.paymentId)?.recognizedMinor:undefined;if(k)methods.set(k,sum(methods.get(k)||0,actual??-e.minor));
  }
 }
 for(const e of ctx.model.wallet.events){
  const p=e.payload;
  if(p.kind!=="wallet.spend"||p.date<first||p.date>last)continue;
  const linked=ctx.snapshot.splits.find(s=>s.payload.walletFunding?.paymentId===e.operationId);
  const activity=linked?ctx.model.splitTransactions.find(s=>s.sourceId===linked.id)?.activityId:p.activityId;
  if(activityId&&activity!==activityId)continue;
  const k=p.currency+" CASH",n=e.computed.personalExpenseMinor;
  methods.set(k,sum(methods.get(k)||0,n));
 }
 const ranked=m=>[...m].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([name,n])=>({name,value:rm(n)}));
 const effectiveLast=last<ctx.model.asOfDate?last:ctx.model.asOfDate;
 const methodRows=!activityId&&first<=effectiveLast?v3MerchantMethodRatio(ctx,{first,last:effectiveLast}).rows.map(r=>({name:r.method,value:rm(r.minor)})):ranked(methods);
 return {income:rm(p.incomeMinor),expense:rm(p.expenseMinor),net:rm(p.netMinor),count:p.count,categories:p.categories.map(r=>({name:r.category,value:rm(r.minor)})),methods:methodRows,notes:[...notes].sort((a,b)=>b[1]-a[1]).slice(0,7).map(([name,count])=>({name,count})),largest:purchases.slice().sort((a,b)=>b.minor-a.minor).slice(0,5).map(e=>({id:e.key,date:e.date,category:e.category,note:e.note,amount:rm(e.minor)})),trend:p.daily.map(d=>({date:d.date,income:rm(d.incomeMinor),expense:rm(d.expenseMinor)}))};
}
export function buildV3Wrapped(ctx,{mode,month,quarterStart,year,selectedActivityId}){
 if(mode==="activity"){
  const a=ctx.snapshot.legacy.activities.find(x=>x.id===selectedActivityId)||ctx.snapshot.legacy.activities[0];
  if(!a)throw Error("Choose an Activity");
  const dates=ctx.model.personalEntries.filter(e=>e.activityId===a.id).map(e=>e.date).sort();
  const first=[a.startedOn,a.plannedDate,dates[0]].filter(Boolean).sort()[0]??ctx.model.asOfDate,last=[a.endedOn??ctx.model.asOfDate,dates.at(-1)].filter(Boolean).sort().at(-1);
  const safeLast=last<first?first:last;
  const current=wrappedSummary(ctx,first,safeLast,a.id),duration=Math.max(1,Math.round((Date.parse(safeLast)-Date.parse(first))/86400000)+1),limit=a.budget;
  const budget=limit==null?null:{limit,spent:current.expense,remaining:limit-current.expense};
  return {mode,label:a.title,first,last:safeLast,current,activitySummary:{...current,total:current.expense,daily:current.trend,duration,average:Math.round(current.expense*100/duration)/100,budget},budget:budget?{available:true,total:budget.limit,spent:budget.spent,remaining:budget.remaining}:{available:false,total:0,spent:current.expense,remaining:null},changes:{income:0,expense:0,net:0}};
 }
 // Reuse the old calendar/range and budget-period selection with no legacy rows.
 const base=financeWrapped([],{mode,month,quarterStart,year,asOfDate:ctx.model.asOfDate,monthRows:ctx.snapshot.legacy.monthRows,budgetTemplate:ctx.snapshot.legacy.settingsRow?.category_budgets??{}});
 const first=base.first,last=base.last;
 const shift=(m,n)=>{const [y,x]=m.split("-").map(Number);return new Date(Date.UTC(y,x-1+n,1)).toISOString().slice(0,7);};
 const months=mode==="monthly"?1:mode==="quarterly"?3:12,prevFirst=shift(first.slice(0,7),-months)+"-01",prevLast=calendarMonthEnd(shift(first.slice(0,7),-1));
 const current=wrappedSummary(ctx,first,last),previous=wrappedSummary(ctx,prevFirst,prevLast);
 let total=0,spent=0,savedMonths=0,templateMonths=0,missingMonths=0;
 const entries=[];
 for(let i=0;i<months;i++){const m=shift(first.slice(0,7),i),b=v3BudgetForMonth(ctx,m);if(b.source==="missing"){missingMonths++;continue;}if(b.source==="saved")savedMonths++;else templateMonths++;total=sum(total,b.budgetTotalMinor);spent=sum(spent,b.trackedMinor);entries.push({month:m,fromSavedSnapshot:b.source==="saved",amount:rm(b.budgetTotalMinor)});}
 return {...base,current,previous,budget:{available:savedMonths+templateMonths>0,total:rm(total),spent:rm(spent),remaining:rm(sum(total,-spent)),usage:total?Math.round(spent/total*1000)/10:null,savedMonths,templateMonths,missingMonths,entries},changes:{income:rm(Math.round(current.income*100)-Math.round(previous.income*100)),expense:rm(Math.round(current.expense*100)-Math.round(previous.expense*100)),net:rm(Math.round(current.net*100)-Math.round(previous.net*100))},daysWithRecords:current.trend.length,disclaimer:"Confirmed personal ledger; merchant payments shown separately from personal consumption."};
}

/** Original 90-day simulation, using the typed personal ledger. */
export function simulateV3PersonalScenario(ctx,{months=12,incomeDelta="",spendingDelta=""}={}){
 const asOfDate=ctx.model.asOfDate,first=previousCalendarDays(90,asOfDate),n=Number(months);
 if(![3,6,12,24].includes(n))throw Error("Choose 3, 6, 12 or 24 months.");
 const p=summarizeV3PersonalEntries(ctx.model.personalEntries,{ownerId:ctx.model.ownerId,first,last:asOfDate});
 const income=Math.round(p.incomeMinor/3),expense=Math.round(p.expenseMinor/3);
 const start=ctx.model.totalBalanceMinor,change=sum(cents(incomeDelta||0),-cents(spendingDelta||0));
 if(!Number.isSafeInteger(start))throw Error("Invalid confirmed MYR balance");
 const net=sum(income,-expense),adjusted=sum(net,change);
 const series=delta=>Array.from({length:n+1},(_,month)=>({month,balance:rm(sum(start,delta*month))}));
 return {baseline:series(net),scenario:series(adjusted),startingBalance:rm(start),historicalDays:90,historicIncome:rm(income),historicExpense:rm(expense),monthlyImprovement:rm(change),finalDifference:rm(sum(0,change*n)),sampleRecords:p.count,estimated:true,disclaimer:"Illustrative MYR projection from the last 90 days of confirmed personal consumption and income. No future debt settlements, FX wallet exchanges or other cash movements assumed."};
}

// V3 consumer contract. Personal analytics use typed personal entries; cash
// consumers use typed actual cash movements. No synthetic legacy Records/IDs.
import {buildV3PeriodReport,v3AccountMethod} from "./financeV3Reports.js";
import {requireCalendarDate,calendarMonthEnd,calendarDaysRange,inclusiveCalendarDays,previousCalendarDays,shiftCalendarDay} from "./financeCalendar.js";
import {cents,validateAdvancedFilter} from "./financeStage1Analytics.js";
import {validateSavingsGoals,savingsGoalProgress} from "./financePlanning.js";
import {financeCalendarEventsForRange,financeCalendarDaySummary} from "./financeCalendarEvents.js";
import {validateBills,validateAccountChecks} from "./financeStage2.js";
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n))throw Error("V3 analytics precision exceeded");return n===0?0:n;};
const sum=(rows,fn)=>rows.reduce((n,r)=>add(n,fn(r)),0);
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const defaults=Object.freeze({"饮食":"600","教育":"","住房":"","日用":"","交通":"300","娱乐":"200","运动":"","医疗":"","美容":"150"});
const baselineCategories=Object.keys(defaults);
function assertContext(ctx){
 if(ctx?.snapshot?.authoritySchema!==1||ctx.model?.ownerId!==ctx.snapshot.ownerId||ctx.model?.asOfDate!==ctx.snapshot.asOfDate||!Array.isArray(ctx.model.personalEntries)||!Array.isArray(ctx.cash))throw Error("Verified V3 analytics context required");
 return ctx;
}
function range(first,last){requireCalendarDate(first);requireCalendarDate(last);if(first>last)throw Error("Invalid analytics range");return r=>r.date>=first&&r.date<=last;}
function budgetMinor(v){
 if(v==null||String(v).trim()==="")return 0;
 const s=String(v).trim();if(!/^\d+(?:\.\d{1,2})?$/.test(s))throw Error("Invalid budget amount");
 const n=cents(s);if(n<0)throw Error("Invalid budget amount");return n;
}
export function v3BudgetForMonth(ctx,month){
 assertContext(ctx);calendarMonthEnd(month);
 const rows=ctx.snapshot.legacy.monthRows.filter(r=>r.month===month);
 if(rows.length>1)throw Error("Duplicate monthly budget");
 const settings=ctx.snapshot.legacy.settingsRow??{};
 const historicalMissing=!rows.length&&month<ctx.model.asOfDate.slice(0,7);
 const raw=rows.length?rows[0].category_budgets:historicalMissing?{}:{...defaults,...settings.category_budgets};
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Complete month budget required");
 const configured=new Map(Object.entries(raw).map(([k,v])=>[k,budgetMinor(v)]));
 const spent=new Map();
 for(const r of ctx.model.personalEntries)if(r.kind==="expense"&&r.date.startsWith(month))spent.set(r.category,add(spent.get(r.category)??0,r.minor));
 const custom=settings.custom_options?.expenseCategories??[];
 if(!Array.isArray(custom)||custom.some(x=>typeof x!=="string"))throw Error("Invalid expense categories");
 const categories=[...new Set([...baselineCategories,...custom,...configured.keys(),...spent.keys()])];
 const items=categories.map(category=>{
  const limitMinor=configured.get(category)??0,spentMinor=spent.get(category)??0;
  const hasBudget=limitMinor>0,usage=hasBudget?spentMinor/limitMinor*100:null;
  return {category,limitMinor,spentMinor,remainingMinor:hasBudget?limitMinor-spentMinor:null,usage,status:!hasBudget?"unbudgeted":usage>=100?"exceeded":usage>=75?"near":"normal"};
 });
 const budgetTotalMinor=sum(items,r=>r.limitMinor),expenseMinor=sum(items,r=>r.spentMinor),trackedMinor=sum(items.filter(r=>r.limitMinor>0),r=>r.spentMinor);
 const reserveMinor=sum(items,r=>Math.max(0,r.limitMinor-r.spentMinor));
 return {month,source:rows.length?"saved":historicalMissing?"missing":"template",items,budgetTotalMinor,expenseMinor,trackedMinor,unbudgetedMinor:expenseMinor-trackedMinor,reserveMinor,remainingMinor:budgetTotalMinor-trackedMinor};
}
// Own merchant cash outflows, not personal shares. A friend-only payment
// contributes zero, an advance with zero personal share contributes its cash.
export function v3MerchantMethodRatio(ctx,{first,last}){
 assertContext(ctx);const inside=range(first,last);
 if(last>ctx.model.asOfDate)throw Error("Range extends beyond confirmed data");
 const map=new Map();
 for(const r of ctx.cash.filter(inside)){
  if(!(r.sourceType==="record"&&r.kind==="expense"||r.sourceType==="split"&&r.kind==="merchant-payment"))continue;
  if(r.minor>=0)throw Error("Invalid merchant cash");
  const key=v3AccountMethod(r.method);const effective=r.sourceType==="split"?ctx.model.splitTransactions.find(s=>s.sourceId===r.sourceId)?.fxDetails?.find(d=>d.paymentId===r.paymentId)?.recognizedMinor:undefined;map.set(key,add(map.get(key)??0,effective??-r.minor));
 }
 for(const e of ctx.model.wallet.events.filter(e=>e.payload.kind==="wallet.spend"&&inside(e.payload))){const key=e.payload.currency+" CASH",cost=e.computed.personalExpenseMinor;if(cost)map.set(key,add(map.get(key)??0,cost));}
 const totalMinor=sum([...map.values()],x=>x);
 return {totalMinor,rows:[...map].map(([method,minor])=>({method,minor,percent:totalMinor?minor/totalMinor*100:0})).sort((a,b)=>b.minor-a.minor||cmp(a.method,b.method))};
}
// A typed transaction list includes zero-share splits; filter by actual
// merchant account, not a fabricated account for money paid by a friend.
export function v3SearchTransactions(ctx,filters={}){
 assertContext(ctx);
 const f=validateAdvancedFilter(filters),needle=f.keyword.toLocaleLowerCase();
 const activityId=filters.activityId;
 if(activityId!==undefined&&activityId!==null&&!ctx.snapshot.legacy.activities.some(a=>a.id===activityId))throw Error("Unknown Activity filter");
 if(filters.sourceType!==undefined&&!["all","record","split","refund","settlement-adjustment","fx-confirmation","wallet"].includes(filters.sourceType))throw Error("Unknown source filter");
 const splitById=new Map(ctx.snapshot.splits.map(s=>[s.id,s]));
 const rows=ctx.model.personalEntries.filter(r=>r.sourceType==="record"||r.sourceType==="wallet").map(r=>({...r,personalMinor:r.minor,merchantMinor:r.kind==="expense"?r.minor:0,methods:r.sourceType==="wallet"?[r.foreignCurrency+" CASH"]:r.method?[v3AccountMethod(r.method)]:[],contacts:[]}));
 for(const r of ctx.model.splitTransactions){
  const p=splitById.get(r.sourceId)?.payload;
  if(!p)throw Error("Missing split authority");
  rows.push({...r,kind:"expense",personalMinor:r.personalExpenseMinor,merchantMinor:r.merchantPaidMinor,methods:[...new Set(p.payments.filter(x=>x.payerId==="self").map(x=>p.walletFunding?.paymentId===x.id?p.fx.currency+" CASH":v3AccountMethod(x.methodId)))],contacts:p.participantIds.filter(id=>id!=="self")});
 }
 for(const r of ctx.model.refundTransactions??[]){const p=ctx.snapshot.refunds.find(x=>x.refundId===r.sourceId)?.payload;if(!p)throw Error("Missing refund authority");rows.push({...r,kind:"expense",personalMinor:r.personalExpenseMinor,merchantMinor:r.merchantPaidMinor,methods:p.walletFunding?[p.fx.currency+" CASH"]:p.method?[v3AccountMethod(p.method)]:[],contacts:[...new Set([p.recipientId,...p.shares.map(s=>s.participantId)].filter(id=>id!=="self"))]});}
 for(const e of ctx.model.personalEntries.filter(e=>e.sourceType==="settlement-adjustment"))rows.push({...e,personalMinor:e.minor,merchantMinor:0,methods:e.method?[v3AccountMethod(e.method)]:[],contacts:[e.contactId]});
 for(const r of ctx.model.fxConfirmationTransactions??[]){const original=ctx.snapshot.splits.find(s=>s.id===r.originalSplitId);rows.push({...r,date:r.originalDate,confirmedOn:r.date,kind:"expense",personalMinor:r.personalExpenseMinor,merchantMinor:r.merchantPaidMinor,methods:r.method?[v3AccountMethod(r.method)]:[],contacts:original.payload.participantIds.filter(id=>id!=="self")});}
 const min=f.min===""?null:cents(f.min),max=f.max===""?null:cents(f.max);
 const wantedMethods=f.methods.map(v3AccountMethod);
 const selected=rows.filter(r=>{
  if(f.from&&r.date<f.from||f.to&&r.date>f.to||f.type!=="all"&&r.kind!==f.type)return false;
  if(filters.sourceType&&filters.sourceType!=="all"&&r.sourceType!==filters.sourceType)return false;
  if(activityId!==undefined&&r.activityId!==activityId)return false;
  if(f.categories.length&&!f.categories.includes(r.category)||wantedMethods.length&&!r.methods.some(m=>wantedMethods.includes(m)))return false;
  if(min!==null&&Math.abs(r.personalMinor)<min||max!==null&&Math.abs(r.personalMinor)>max)return false;
  return !needle||[r.date,r.category,r.note,r.kind,...r.methods,...r.contacts.map(id=>ctx.names.get(id)),ctx.snapshot.legacy.activities.find(a=>a.id===r.activityId)?.title].some(v=>String(v??"").toLocaleLowerCase().includes(needle));
 });
 const direction=f.sort==="oldest"?1:-1;
 return selected.sort((a,b)=>{
  if(f.sort==="amountHigh"||f.sort==="amountLow"){const d=cmp(a.personalMinor,b.personalMinor)*(f.sort==="amountLow"?1:-1);if(d)return d;}
  return direction*cmp(a.date,b.date)||cmp(a.key,b.key);
 });
}
export function v3CalendarMonth(ctx,month){
 assertContext(ctx);const first=month+"-01",last=calendarMonthEnd(month),span=inclusiveCalendarDays(first,last),legacy=ctx.snapshot.legacy,asOfDate=ctx.model.asOfDate;
 const settings=legacy.settingsRow??{};
 // Original records, transfers, claims and plans retain their existing calendar
 // semantics. Split and settlement events are additional typed sources.
 const events=financeCalendarEventsForRange({records:legacy.records,transfers:legacy.transfers,claims:legacy.claims,repayments:legacy.repayments,bills:validateBills(settings.recurring_bills??[]),plannedIncomes:settings.forecast_plans??[],first,last,asOfDate});
 const inside=range(first,last),payments=new Map();
 for(const p of ctx.projection.cashMovements)payments.set(p.sourceType+":"+p.sourceId,add(payments.get(p.sourceType+":"+p.sourceId)??0,p.minor));
 for(const s of ctx.model.splitTransactions.filter(inside))events.push({id:s.key,sourceType:"split",sourceId:s.sourceId,date:s.date,kind:"expense",title:s.category,note:s.note,amountSen:s.personalExpenseMinor,cashSen:payments.get("split:"+s.sourceId)??0,estimated:!!s.estimated,planned:false,status:"actual",billMinor:s.billMinor,method:""});
 for(const r of (ctx.model.refundTransactions??[]).filter(inside))events.push({id:r.key,sourceType:"refund",sourceId:r.sourceId,date:r.date,kind:"expense",title:r.category+" · Refund",note:r.note,amountSen:r.personalExpenseMinor,cashSen:payments.get("refund:"+r.sourceId)??0,planned:false,status:"actual",billMinor:r.billMinor,method:r.method??""});
 for(const e of ctx.model.personalEntries.filter(r=>r.sourceType==="settlement-adjustment"&&inside(r)))events.push({id:e.key,sourceType:e.sourceType,sourceId:e.sourceId,date:e.date,kind:e.kind,title:e.category,note:"",amountSen:e.minor,cashSen:0,planned:false,status:"actual",method:e.method??""});
 for(const r of ctx.model.fxConfirmationTransactions??[]){if(inside({date:r.originalDate})&&r.personalExpenseMinor)events.push({id:r.key+":expense",sourceType:"fx-confirmation",sourceId:r.sourceId,date:r.originalDate,kind:"expense",title:r.category+" · FX adjustment",note:"",amountSen:r.personalExpenseMinor,cashSen:0,planned:false,status:"actual",method:""});if(inside(r))events.push({id:r.key+":cash",sourceType:"fx-confirmation",sourceId:r.sourceId,date:r.date,kind:"fx-confirmation",title:"FX debit confirmation",note:"",amountSen:Math.abs(r.merchantPaidMinor),cashSen:-r.merchantPaidMinor,planned:false,status:"actual",method:r.method??""});}
 for(const e of ctx.model.wallet.events.filter(e=>inside(e.payload)&&!ctx.model.wallet.linkedSplitPaymentIds?.includes(e.operationId)&&!ctx.model.wallet.linkedRefundIds?.includes(e.operationId)&&!ctx.model.wallet.linkedDebtIds?.includes(e.operationId))){const p=e.payload,c=e.computed;events.push({id:"wallet:"+e.operationId,sourceType:"wallet",sourceId:e.operationId,date:p.date,kind:p.kind==="wallet.spend"?"expense":p.kind,title:p.category??p.currency,note:p.note,amountSen:c.personalExpenseMinor,cashSen:c.myrCashDeltaMinor,planned:false,status:"actual",method:p.method??""});}
 for(const e of ctx.model.debt.history.filter(inside))events.push({id:"debt-event:"+e.id,sourceType:"debt-event",sourceId:e.id,date:e.date,kind:"debt-"+e.kind,title:ctx.names.get(e.contactId)??"",note:"",amountSen:Math.abs(e.cashMinor),cashSen:e.walletFunding?0:e.cashMinor,planned:false,status:"actual",method:e.method??""});
 if(new Set(events.map(e=>e.id)).size!==events.length)throw Error("Duplicate calendar event");
 events.sort((a,b)=>cmp(a.date,b.date)||cmp(a.id,b.id));
 const daily=calendarDaysRange(first,span).map(date=>{
  const d=financeCalendarDaySummary(events,date);
  if(![d.incomeSen,d.expenseSen,d.cashSen].every(Number.isSafeInteger))throw Error("Calendar precision exceeded");
  return {date,...d};
 });
 const actualLast=last<asOfDate?last:asOfDate;
 if(first<=actualLast){
  const p=buildV3PeriodReport(ctx,{first,last:actualLast});
  if(sum(daily,d=>d.incomeSen)!==p.personal.incomeMinor||sum(daily,d=>d.expenseSen)!==p.personal.expenseMinor||sum(daily,d=>d.cashSen)!==p.cashDeltaMinor)throw Error("Calendar and confirmed ledger disagree");
 }
 return {month,first,last,daily,events};
}
// Actual historical balances are derived from ALL cash legs, including
// transfers (net zero), claim advances/repayments, merchant and debt events.
// Projected spending is based on personal consumption and is only an estimate;
// no future repayment is assumed. Planned income is never a real entry.
export function v3CashForecast(ctx,{month=ctx.model.asOfDate.slice(0,7),horizon="monthEnd",trailingDays=30}={}){
 assertContext(ctx);calendarMonthEnd(month);
 if(![7,30,60].includes(trailingDays)||!["monthEnd","30days","90days"].includes(horizon))throw Error("Invalid forecast options");
 const asOfDate=ctx.model.asOfDate,target=horizon==="monthEnd"?calendarMonthEnd(month):shiftCalendarDay(asOfDate,horizon==="30days"?30:90),historical=target<asOfDate;
 const actualEnd=historical?target:asOfDate,actualStart=historical?month+"-01":previousCalendarDays(30,asOfDate);
 const changes=new Map();
 for(const e of ctx.cash)changes.set(e.date,add(changes.get(e.date)??0,e.minor));
 const actualDates=calendarDaysRange(actualStart,inclusiveCalendarDays(actualStart,actualEnd));
 let running=add(ctx.openingMinor,sum(ctx.cash.filter(e=>e.date<actualStart),e=>e.minor));
 const timeline=actualDates.map(date=>({date,day:date.slice(5),actual:(running=add(running,changes.get(date)??0))/100,forecast:null}));
 const currentMinor=running;
 if(!historical&&currentMinor!==ctx.model.totalBalanceMinor)throw Error("Forecast starting balance disagrees with ledger");
 const trailStart=previousCalendarDays(trailingDays,asOfDate);
 const expenseMinor=Math.max(0,sum(ctx.model.personalEntries.filter(r=>r.kind==="expense"&&r.date>=trailStart&&r.date<=asOfDate),r=>r.minor));
 const daysLeft=historical?0:Math.max(0,inclusiveCalendarDays(asOfDate,target)-1);
 if(daysLeft>366)throw Error("Forecast range exceeds one year");
 const plans=ctx.snapshot.legacy.settingsRow?.forecast_plans??[];
 if(!Array.isArray(plans))throw Error("Complete expected income required");
 const scheduled=new Map(),ids=new Set();
 for(const p of plans){
  requireCalendarDate(p.date);const n=cents(p.amount);
  if(typeof p.id!=="string"||!p.id||ids.has(p.id)||n<=0)throw Error("Invalid expected income");
  ids.add(p.id);
  if(p.date>asOfDate&&p.date<=target)scheduled.set(p.date,add(scheduled.get(p.date)??0,n));
 }
 const expectedIncomeMinor=sum([...scheduled.values()],n=>n);
 function projected(days){const n=(BigInt(expenseMinor)*BigInt(days)*2n+BigInt(trailingDays))/(2n*BigInt(trailingDays));if(n>BigInt(Number.MAX_SAFE_INTEGER))throw Error("Forecast precision exceeded");return Number(n);}
 const expectedExpenseMinor=projected(daysLeft);
 if(daysLeft){
  timeline.at(-1).forecast=currentMinor/100;
  let scheduledMinor=0;
  for(let i=1;i<=daysLeft;i++){
   const date=shiftCalendarDay(asOfDate,i);scheduledMinor=add(scheduledMinor,scheduled.get(date)??0);
   timeline.push({date,day:date.slice(5),actual:null,forecast:add(add(currentMinor,scheduledMinor),-projected(i))/100});
  }
 }
 return {asOfDate,target,historical,daysLeft,currentMinor,averageDailyMinor:projected(1),expectedIncomeMinor,expectedExpenseMinor,predictedMinor:add(add(currentMinor,expectedIncomeMinor),-expectedExpenseMinor),timeline};
}
export function v3SavingsAndChecks(ctx){
 assertContext(ctx);
 const month=ctx.model.asOfDate.slice(0,7),budget=v3BudgetForMonth(ctx,month),cash=ctx.model.totalBalanceMinor;
 const settings=ctx.snapshot.legacy.settingsRow??{},net=add(cash,-budget.reserveMinor);
 const goals=validateSavingsGoals(settings.savings_goals??[]).map(g=>({...g,...savingsGoalProgress(g,{totalBalance:cash/100,monthlyBudgetTotal:budget.budgetTotalMinor/100})}));
 const checks=validateAccountChecks(settings.account_checks??[]).sort((a,b)=>cmp(b.date,a.date));
 return {month,budget,availableMinor:Math.max(0,net),shortfallMinor:Math.max(0,-net),goals,checks};
}

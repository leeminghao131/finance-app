// Read-only workbook for ONE Activity. Never export global settings, income or accounts.
import * as XLSX from "xlsx";
import {safeExcelText,excelDateNumber} from "./financeExcel.js";
import {activitySummary} from "./financeActivity.js";
import {activityAnalysisScope,activitySplitPersonalLinks} from "./financeActivitySplitService.js";
import {activitySplitPositions,splitMinorText,actualActivitySplitCashMinor} from "./financeActivitySplit.js";
import {localDateMY,requireCalendarDate} from "./financeCalendar.js";
const txt=safeExcelText;
const rm=n=>n/100;
const sen=n=>{const x=Math.round(Number(n)*100);if(!Number.isSafeInteger(x))throw Error("Invalid Activity amount");return x;};
export function buildActivityWorkbook({activity,records,links,splitEntries=[],exportedOn=localDateMY(),language="en"}){
 if(!activity?.id||activity.deletedAt||!Array.isArray(records)||!Array.isArray(links)||!Array.isArray(splitEntries))throw Error("Select a visible Activity with complete cloud data");
 requireCalendarDate(exportedOn);
 const t=(cn,en)=>language==="zh"?cn:en;
 // Scope BEFORE doing any projection: no unrelated participant names or notes enter the workbook.
 const localEntries=splitEntries.filter(e=>e.activityId===activity.id);
 const scope=activityAnalysisScope(activity.id,records,links,localEntries,exportedOn);
 const bills=scope.events.filter(e=>e.kind==="expense"),payments=scope.events.filter(e=>e.kind==="settlement");
 const projectedLinks=activitySplitPersonalLinks(links.filter(l=>l.activityId===activity.id),{personalRows:scope.records.filter(r=>r.source==="activity-split")});
 const summary=activitySummary(activity,scope.records,projectedLinks,exportedOn);
 const names=new Map([["self",t("我","Me")]]);
 for(const e of localEntries)for(const p of e.kind==="expense"?e.shares:e.replacement?.shares??[])if(p.id!=="self")names.set(p.id,p.name);
 const name=id=>txt(names.get(id)??id);
 const net=activitySplitPositions(bills,payments);
 const ordinaryMinor=scope.ordinary.reduce((n,r)=>n+sen(r.amount),0);
 const groupMinor=bills.reduce((n,b)=>n+b.totalMinor,0);
 const shareMinor=bills.reduce((n,b)=>n+b.personalMinor,0);
 if(sen(summary.total)!==ordinaryMinor+shareMinor)throw Error("Activity export totals do not reconcile");
 const book=XLSX.utils.book_new(),expected={};
 function sheet(en,cn,headers,rows,dateCols=[],amountCols=[]){
  const title=t(cn,en),data=[headers,...rows];
  if(data.length>1048576||data.some(row=>row.length!==headers.length||row.some(v=>typeof v==="string"&&v.length>32767)))throw Error("Activity exceeds Excel capacity");
  const ws=XLSX.utils.aoa_to_sheet(data);
  ws["!cols"]=headers.map((h,i)=>({wch:Math.min(46,Math.max(15,h.length+4,...rows.slice(0,100).map(r=>String(r[i]??"").length+2)))}));
  ws["!autofilter"]={ref:ws["!ref"]};
  for(let r=1;r<data.length;r++)for(const [cols,fmt] of [[dateCols,"yyyy-mm-dd"],[amountCols,"#,##0.00"]])for(const c of cols){
   const cell=ws[XLSX.utils.encode_cell({r,c})];if(cell&&cell.t==="n")cell.z=fmt;
  }
  XLSX.utils.book_append_sheet(book,ws,title);expected[title]=data;
 }
 const h=(cn,en)=>t(cn,en);
 sheet("Activity Summary","活动汇总",[h("项目","Metric"),h("数值","Value")],[
 [h("活动","Activity"),txt(activity.title)],[h("开始日期","Started on"),activity.startedOn],[h("导出日期","Exported on"),exportedOn],
 [h("状态","Status"),h(({active:"进行中",paused:"已暂停",finished:"已结束"})[activity.status]??activity.status,activity.status)],
 [h("个人预算 RM","Personal budget RM"),activity.budget??""],[h("个人普通支出 RM","Ordinary personal expenses RM"),rm(ordinaryMinor)],
 [h("共同账单总额 RM","Shared bills total RM"),rm(groupMinor)],[h("我的分账份额 RM","My split share RM"),rm(shareMinor)],
 [h("个人总支出 RM","Total personal expenses RM"),summary.total],[h("剩余个人预算 RM","Remaining personal budget RM"),summary.budget?.remaining??""],
 [h("实际资金净变化 RM（截至导出日）","Actual cash change RM (through export date)"),rm(scope.actualCashMinor)],
 [h("普通支出笔数","Ordinary expenses"),scope.ordinary.length],[h("分账笔数","Split bills"),bills.length],[h("还款笔数","Recorded repayments"),payments.length],
 [h("说明","Scope"),h("仅此活动的当前有效记录；不含回收站、其他活动、工资或全局余额。还款不计入个人支出。","Current effective records of this Activity only. Excludes trash, other Activities, income and global balances. Repayments are not personal expenses.")]
 ]);
 sheet("Personal Expenses","个人支出",[h("日期","Date"),h("类型","Type"),h("分类","Category"),h("备注","Note"),h("付款人","Paid by"),h("我的付款方式","My payment method"),h("原币","Currency"),h("个人原币金额","Personal original amount"),h("参考汇率","Reference FX"),h("汇率日期","Rate date"),h("个人支出 RM","Personal expense RM"),h("记录 ID","Record ID")],
 scope.records.slice().sort((a,b)=>a.date.localeCompare(b.date)).map(r=>{
  const b=r.source==="activity-split"?bills.find(x=>x.id===r.splitId):null;
  return [excelDateNumber(r.date),b?h("分账","Split"):h("普通支出","Ordinary"),txt(r.category),txt(r.note),b?name(b.payerId):name("self"),txt(b?b.method:r.method),r.fx_currency||"MYR",r.fx_currency?txt(r.fx_amount):Number(r.amount),txt(r.fx_rate),txt(r.fx_rate_date),rm(sen(r.amount)),txt(b?.id??r.id)];
 }),[0],[10]);
 sheet("Split Bills","共同账单",[h("账单 ID","Bill ID"),h("日期","Date"),h("分类","Category"),h("备注","Note"),h("付款人","Paid by"),h("我的付款方式","My payment method"),h("币种","Currency"),h("原币总额","Original total"),h("参考汇率","Reference FX"),h("汇率日期","Rate date"),h("汇率来源","Rate source"),h("总额 RM","Total RM"),h("我的份额 RM","My share RM"),h("我的实际付款 RM","My actual payment RM"),h("分摊方式","Split method"),h("参考付款 RM","Reference payment RM"),h("银行扣款确认","Bank debit confirmed")],
 bills.map(b=>[txt(b.id),excelDateNumber(b.date),txt(b.category),txt(b.note),name(b.payerId),txt(b.method),b.currency,splitMinorText(b.foreignMinor,b.foreignDigits),txt(b.rate),txt(b.rateDate),txt(b.rateSource),rm(b.totalMinor),rm(b.personalMinor),rm(actualActivitySplitCashMinor(b)),h(({equal:"平分",amount:"指定金额",percent:"百分比",ratio:"比例"})[b.mode]??b.mode,b.mode),rm(b.cashMinor),b.currency==="MYR"||b.payerId!=="self"?h("不适用","N/A"):b.actualCashMinor===undefined?h("否","No"):h("是","Yes")]),[1],[11,12,13,15]);
 sheet("Split Shares","每人分摊",[h("账单 ID","Bill ID"),h("日期","Date"),h("参与者","Participant"),h("币种","Currency"),h("原币份额","Original share"),h("份额 RM","Share RM")],
 bills.flatMap(b=>b.shares.map(p=>[txt(b.id),excelDateNumber(b.date),name(p.id),b.currency,splitMinorText(p.foreignMinor,b.foreignDigits),rm(p.myrMinor)])),[1],[5]);
 sheet("Repayment History","还款记录",[h("还款 ID","Payment ID"),h("日期","Date"),h("付款人","From"),h("收款人","To"),h("我的付款方式","My payment method"),h("还款 RM","Amount RM")],
 payments.map(p=>[txt(p.id),excelDateNumber(p.date),name(p.from),name(p.to),txt(p.method),rm(p.minor)]),[1],[5]);
 sheet("Net Settlement","最终结算",[h("付款人","From"),h("收款人","To"),h("仍需支付 RM","Remaining payment RM")],net.payments.map(p=>[name(p.from),name(p.to),rm(p.minor)]),[],[2]);
 sheet("Participant Balances","参与者净额",[h("参与者","Participant"),h("净应收（负数为应付）RM","Net receivable (negative = payable) RM")],net.positions.map(p=>[name(p.id),rm(p.minor)]),[],[1]);
 sheet("Category Totals","分类汇总",[h("分类","Category"),h("个人支出 RM","Personal expense RM")],summary.categories.map(c=>[txt(c.name),c.value]),[],[1]);
 sheet("Daily Spending","每日消费",[h("日期","Date"),h("个人支出 RM","Personal expense RM")],summary.daily.map(d=>[excelDateNumber(d.date),d.expense]),[0],[1]);
 const bytes=XLSX.write(book,{bookType:"xlsx",type:"array"});
 const checked=XLSX.read(bytes,{type:"array",cellDates:false});
 if(JSON.stringify(checked.SheetNames)!==JSON.stringify(book.SheetNames))throw Error("Activity export sheet verification failed");
 for(const [name,rows] of Object.entries(expected)){
  const actual=XLSX.utils.sheet_to_json(checked.Sheets[name],{header:1,raw:true,defval:"",blankrows:true});
  if(JSON.stringify(actual)!==JSON.stringify(rows))throw Error("Activity export verification failed: "+name);
 }
 return {bytes,stats:{personalExpense:summary.total,ordinary:scope.ordinary.length,bills:bills.length,payments:payments.length,sheets:book.SheetNames.length}};
}
export function downloadActivityWorkbook(options){
 const {bytes,stats}=buildActivityWorkbook(options);
 const title=options.activity.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g,"_").slice(0,80);
 const url=URL.createObjectURL(new Blob([bytes],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
 try{const a=document.createElement("a");a.href=url;a.download="MH_Activity_"+title+"_"+(options.exportedOn??localDateMY())+".xlsx";document.body.appendChild(a);a.click();a.remove();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
 return stats;
}

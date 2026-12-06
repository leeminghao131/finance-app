import React,{useRef,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {buildV3PlanActivity,buildV3ActivityTransition} from "./financeV3ActivityService.js";
import {FX_FAVORITES} from "./financeFx.js";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-40";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
export default function FinanceV3ActivityEditor({snapshot,onSubmit,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [title,setTitle]=useState(""),[budget,setBudget]=useState(""),[month,setMonth]=useState(snapshot.asOfDate.slice(0,7)),[day,setDay]=useState(""),[currency,setCurrency]=useState("MYR"),[contacts,setContacts]=useState([]);
 const [transitionDate,setTransitionDate]=useState(snapshot.asOfDate),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const [preview,setPreview]=useState(null),pending=useRef(null);
 const locked=disabled||busy||!!pending.current;
 const activities=snapshot.legacy.activities;
 function edit(fn){fn();setPreview(null);setMessage("");}
 function plan(){
  try{
   setPreview(buildV3PlanActivity({ownerId:snapshot.ownerId,operationId:crypto.randomUUID(),activityId:crypto.randomUUID(),title,budget:budget.trim()===""?null:budget,plannedMonth:month,plannedOn:day||null,defaultCurrency:currency,contactIds:contacts},{ownerId:snapshot.ownerId,contacts:snapshot.contacts,supportedCurrencies:FX_FAVORITES}));
   setMessage("");
  }catch(e){setMessage(e.message);setPreview(null);}
 }
 function transition(a,nextStatus){
  try{setPreview(buildV3ActivityTransition({ownerId:snapshot.ownerId,operationId:crypto.randomUUID(),activityId:a.id,expectedVersion:a.version,nextStatus,date:transitionDate},{ownerId:snapshot.ownerId,activities,asOfDate:snapshot.asOfDate}));setMessage("");}
  catch(e){setMessage(e.message);setPreview(null);}
 }
 async function submit(){
  if(disabled||busy||!preview||!onSubmit)return;
  const command=pending.current??preview;pending.current=command;setBusy(true);
  try{const result=await onSubmit(command);pending.current=null;setPreview(null);if(command.kind==="activity.plan"){setTitle("");setBudget("");setDay("");setContacts([]);}setMessage(result?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally, awaiting sync."):t("Activity 已保存并核对。","Activity saved and verified."));}
  catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 const statusName=s=>({planned:t("计划中","Planned"),active:t("进行中","Active"),paused:t("暂停","Paused"),finished:t("已结束","Finished")})[s]??s;
 return <section className="space-y-3 rounded-2xl border bg-white p-4 text-slate-900">
 <h3 className="font-bold">{t("计划及管理 Activity","Plan and manage Activities")}</h3>
 <p className="text-xs text-slate-600">{t("预算仅计算本人的消费。计划日期不改变历史交易日期，结束活动不会清除欠款。","Budget is personal. Planning does not change original transaction dates; finishing retains debts.")}</p>
 <fieldset disabled={locked} className="grid gap-2 sm:grid-cols-2">
 <label>{t("名称","Title")}<input className={input} value={title} maxLength={120} onChange={e=>edit(()=>setTitle(e.target.value))}/></label>
 <label>{t("个人预算 RM（可空）","Personal budget MYR (optional)")}<input className={input} inputMode="decimal" value={budget} onChange={e=>edit(()=>setBudget(e.target.value))}/></label>
 <label>{t("计划月份","Planned month")}<input className={input} type="month" value={month} onChange={e=>edit(()=>{setMonth(e.target.value);setDay("");})}/></label>
 <label>{t("计划日期（可空）","Planned date (optional)")}<input className={input} type="date" value={day} onChange={e=>edit(()=>setDay(e.target.value))}/></label>
 <label>{t("默认币种","Default currency")}<select className={input} value={currency} onChange={e=>edit(()=>setCurrency(e.target.value))}>{FX_FAVORITES.map(c=><option key={c}>{c}</option>)}</select></label>
 <div><b>{t("全局联系人","Global contacts")}</b><div className="flex flex-wrap gap-2">{snapshot.contacts.filter(c=>!c.archivedAt).map(c=><label key={c.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={contacts.includes(c.id)} onChange={()=>edit(()=>setContacts(ids=>ids.includes(c.id)?ids.filter(id=>id!==c.id):[...ids,c.id]))}/><span data-i18n-ignore>{c.name}</span></label>)}</div></div>
 </fieldset>
 <button type="button" className={btn} disabled={locked} onClick={plan}>{t("预览创建计划","Preview planned Activity")}</button>
 <label className="block">{t("实际状态变更日期","Actual transition date")}<input className={input} type="date" max={snapshot.asOfDate} value={transitionDate} disabled={locked} onChange={e=>edit(()=>setTransitionDate(e.target.value))}/></label>
 {activities.map(a=><div key={a.id} className="space-y-2 rounded-xl border p-3"><b data-i18n-ignore>{a.title}</b><p>{statusName(a.status)} · {a.plannedMonth??a.startedOn??"—"} · {a.defaultCurrency??"MYR"}</p><p className="text-xs">{t("实际开始","Actual start")}: {a.startedOn??"—"} · {t("实际结束","Actual end")}: {a.endedOn??"—"}</p><div className="flex flex-wrap gap-2">{({planned:["active"],active:["paused","finished"],paused:["active","finished"],finished:[]}[a.status]??[]).map(s=><button key={s} type="button" disabled={locked} className={btn} onClick={()=>transition(a,s)}>{statusName(s)}</button>)}</div></div>)}
 {preview&&<div className="rounded-xl bg-slate-50 p-3"><b>{preview.kind==="activity.plan"?t("创建计划","Create planned Activity"):t("确认状态变更","Confirm transition")}</b><p>{preview.kind==="activity.plan"?preview.title+" · "+preview.plannedMonth+" · "+preview.defaultCurrency:activities.find(a=>a.id===preview.activityId)?.title+" · "+statusName(preview.nextStatus)+" · "+preview.date}</p>{preview.kind==="activity.plan"&&<p>{t("个人预算","Personal budget")}: {preview.budgetMinor===null?"—":"RM "+(preview.budgetMinor/100).toFixed(2)}</p>}<button type="button" className={btn} disabled={disabled||busy||!onSubmit} onClick={submit}>{pending.current?t("重试同一操作","Retry exact operation"):t("确认 TEST 保存","Confirm TEST save")}</button></div>}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </section>;
}

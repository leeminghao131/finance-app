// TEST-only editor for legacy settings, driven by a frozen opening snapshot.
// No direct table mutation; only verified operation commands reach the vault.
import React,{useRef,useState} from "react";
import {useFinanceLanguage,localizedFinanceConfirm} from "./FinanceLanguageLayer.jsx";
import {builtInFinanceCategory} from "./financeLanguage.js";
import {buildV3SettingsOperation} from "./financeV3SettingsService.js";
import {parseV3DraftMinor} from "./financeV3SplitDraft.js";
import {v3Money} from "./financeV3Reports.js";
import {shiftCalendarDay} from "./financeCalendar.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-40";
export default function FinanceV3SettingsEditor({snapshot,mode,month,budget,onSubmit,onClose,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const opening=useRef(snapshot),initialMonth=useRef(month);
 const [values,setValues]=useState(()=>Object.fromEntries((budget?.items??[]).map(r=>[r.category,r.limitMinor>0?(r.limitMinor/100).toFixed(2):""])));
 const [plans,setPlans]=useState(()=>structuredClone(snapshot.legacy.settingsRow?.forecast_plans??[]));
 const [date,setDate]=useState(()=>shiftCalendarDay(snapshot.asOfDate,1)),[amount,setAmount]=useState(""),[note,setNote]=useState("");
 const [preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const pending=useRef(null),locked=disabled||busy||!!pending.current;
 function edit(fn){if(locked)return;fn();setPreview(null);setMessage("");}
 function addPlan(){
  try{
   if(date<=opening.current.asOfDate)throw Error("Choose a future expected income date");
   const minor=parseV3DraftMinor(amount,{allowZero:false});
   const row={id:crypto.randomUUID(),date,amount:minor/100,note:note.trim().slice(0,300)};
   edit(()=>{setPlans(p=>[...p,row]);setAmount("");setNote("");});
  }catch(e){setMessage(e.message);}
 }
 function prepare(kind){
  if(locked)return;
  try{
   const command=buildV3SettingsOperation({snapshot:opening.current,kind,operationId:crypto.randomUUID(),month:kind==="budget.month"?initialMonth.current:null,value:kind==="forecast.plans"?plans:values});
   setPreview(command);setMessage("");
  }catch(e){setPreview(null);setMessage(e.message);}
 }
 async function confirm(){
  if(!onSubmit||!preview||busy||disabled)return;
  pending.current=pending.current??preview;setBusy(true);
  try{const result=await onSubmit(pending.current);pending.current=null;setPreview(null);setMessage(result?.status==="pending"?t("已加密保存到本机，等待同步。","Encrypted locally, awaiting sync."):t("已保存并核对云端版本。","Saved and verified against cloud revision."));onClose?.();}
  catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 return <div className="space-y-3 text-slate-900">
 <p className="text-xs text-slate-600">{t("使用打开编辑时的版本，其他设备的新修改不会被静默覆盖。保存前须核对。","Uses the revision captured when opened. Newer changes on other devices are not silently overwritten. Review before saving.")}</p>
 {mode==="budget"?<>
 <p className="font-bold">{initialMonth.current} · {t("自然月分类预算","Natural-month category budget")}</p>
 <fieldset disabled={locked} className="grid gap-2 sm:grid-cols-2">{Object.entries(values).map(([category,value])=><label key={category} className="text-sm">{builtInFinanceCategory(category,language)}<input className={input} inputMode="decimal" value={value} onChange={e=>edit(()=>setValues(p=>({...p,[category]:e.target.value})))}/></label>)}</fieldset>
 <div className="flex flex-wrap gap-2"><button type="button" className={btn} disabled={locked} onClick={()=>prepare("budget.month")}>{t("预览保存该月","Preview month save")}</button><button type="button" className={btn} disabled={locked} onClick={()=>prepare("budget.template")}>{t("预览设为默认模板","Preview default template")}</button></div>
 </>:<>
 <p className="font-bold">{t("预计收入（仅预测）","Expected income (forecast only)")}</p>
 <fieldset disabled={locked} className="space-y-2"><div className="grid grid-cols-2 gap-2"><label>{t("日期","Date")}<input className={input} type="date" min={shiftCalendarDay(opening.current.asOfDate,1)} value={date} onChange={e=>edit(()=>setDate(e.target.value))}/></label><label>{t("金额 RM","Amount MYR")}<input className={input} inputMode="decimal" value={amount} onChange={e=>edit(()=>setAmount(e.target.value))}/></label></div><label className="block">{t("说明","Description")}<input className={input} maxLength={300} value={note} onChange={e=>edit(()=>setNote(e.target.value))}/></label><button type="button" className={btn} onClick={addPlan}>{t("加入待保存列表","Add to draft list")}</button>
 {plans.map(p=><div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-2"><div><b>{p.date} · RM {Number(p.amount).toFixed(2)}</b><p className="text-sm" data-i18n-ignore>{p.note}</p></div><button type="button" className={btn} onClick={()=>{if(localizedFinanceConfirm(t("移除此预计收入？不会删除真实交易。","Remove this expected income? No actual transaction is deleted.")))edit(()=>setPlans(rows=>rows.filter(x=>x.id!==p.id)));}}>{t("移除","Remove")}</button></div>)}
 </fieldset><button type="button" className={btn} disabled={locked} onClick={()=>prepare("forecast.plans")}>{t("预览保存预计收入","Preview expected income save")}</button>
 </>}
 {preview&&<div className="space-y-2 rounded-xl bg-slate-50 p-3"><b>{preview.kind==="budget.month"?t("保存该月预算","Save monthly budget"):preview.kind==="budget.template"?t("更新默认预算模板（不覆盖已保存月份）","Update default template (saved months unchanged)"):t("保存预计收入（不记入实际收入）","Save expected income (not actual income)")}</b>
 <p className="text-xs">{t("预期版本","Expected revision")} {preview.expectedVersion}</p>
 {preview.kind==="forecast.plans"?preview.value.map(p=><p className="text-sm" key={p.id}>{p.date} · {v3Money(Math.round(p.amount*100))}</p>):Object.entries(preview.value).map(([c,v])=><p className="text-sm" key={c}>{builtInFinanceCategory(c,language)} · {v===""?"—":"RM "+v}</p>)}
 <button type="button" className={btn} disabled={!onSubmit||disabled||busy} onClick={confirm}>{pending.current?t("重试原操作","Retry exact operation"):t("确认保存","Confirm save")}</button></div>}
 {message&&<p role="status" className="rounded-xl bg-slate-100 p-2 text-sm">{message}</p>}
 </div>;
}

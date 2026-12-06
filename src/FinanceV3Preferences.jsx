import React,{useState,useRef} from "react";
import {useFinanceLanguage,localizedFinanceConfirm} from "./FinanceLanguageLayer.jsx";
import {buildV3SettingsOperation} from "./financeV3SettingsService.js";
const btn="min-h-11 rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-40",input="min-h-11 w-full rounded-xl border px-3 py-2 text-sm";
const keys=["expenseCategories","incomeCategories","expenseMethods","incomeMethods"];
export default function FinanceV3Preferences({snapshot,mode,onSubmit,onClose,disabled}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en,opening=useRef(snapshot),pending=useRef(null);
 const [options,setOptions]=useState(()=>Object.fromEntries(keys.map(k=>[k,[...(snapshot.legacy.settingsRow?.custom_options?.[k]??[])]])));
 const [goals,setGoals]=useState(()=>structuredClone(snapshot.legacy.settingsRow?.savings_goals??[]));
 const [draft,setDraft]=useState({}),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const locked=disabled||busy||!!pending.current;
 const labels={expenseCategories:t("支出分类","Expense categories"),incomeCategories:t("收入分类","Income categories"),expenseMethods:t("支出付款方式","Expense methods"),incomeMethods:t("收入付款方式","Income methods")};
 function add(k){const value=(draft[k]??"").trim();if(!value||options[k].includes(value))return;setOptions(o=>({...o,[k]:[...o[k],value]}));setDraft(d=>({...d,[k]:""}));}
 function update(id,patch){setGoals(g=>g.map(x=>x.id===id?{...x,...patch}:x));}
 async function save(){
  if(disabled||busy)return;
  setBusy(true);setMessage("");
  try{
   const p=pending.current??buildV3SettingsOperation({snapshot:opening.current,kind:mode==="options"?"options.custom":"goals.savings",operationId:crypto.randomUUID(),value:mode==="options"?options:goals});
   pending.current=p;const r=await onSubmit(p);pending.current=null;
   onClose(r?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally; awaiting sync."):t("已保存设置。","Settings saved."));
  }catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 return <div className="space-y-3 text-slate-900"><p className="text-sm">{mode==="options"?t("移除选项仅影响以后选择，不删除或改名历史交易。","Removing an option only changes future choices; historical transactions are not deleted or renamed."):t("储蓄目标仅用于规划，不新增收入、支出或转账。","Goals are planning only; they never create income, expenses or transfers.")}</p>
 <fieldset disabled={locked} className="space-y-3">
 {mode==="options"?keys.map(k=><section key={k} className="rounded-xl border p-3 space-y-2"><b>{labels[k]}</b><div className="flex gap-2"><input className={input} maxLength={100} aria-label={labels[k]} value={draft[k]??""} onChange={e=>setDraft(d=>({...d,[k]:e.target.value}))}/><button type="button" className={btn} onClick={()=>add(k)}>{t("添加","Add")}</button></div>{options[k].map(v=><div key={v} className="flex items-center justify-between gap-2"><span data-i18n-ignore className="break-all">{v}</span><button className={btn} type="button" onClick={()=>{if(localizedFinanceConfirm(t("移除此自定义选项？历史记录保持原样。","Remove this custom option? Historical records remain unchanged.")))setOptions(o=>({...o,[k]:o[k].filter(x=>x!==v)}));}}>{t("移除","Remove")}</button></div>)}</section>):<>
 <button className={btn} type="button" disabled={goals.length>=50} onClick={()=>setGoals(g=>[...g,{id:crypto.randomUUID(),title:"",target:"",saved:"0",deadline:"",savedMode:"manual",budgetMultiplier:1}])}>{t("＋ 新增储蓄目标","＋ Add savings goal")}</button>
 {goals.map(g=><section key={g.id} className="rounded-xl border p-3 space-y-2"><div className="grid gap-2 sm:grid-cols-2"><label>{t("目标名称","Goal name")}<input className={input} maxLength={100} value={g.title} onChange={e=>update(g.id,{title:e.target.value})}/></label><label>{t("目标金额 RM","Target RM")}<input className={input} inputMode="decimal" value={g.target} onChange={e=>update(g.id,{target:e.target.value})}/></label><label>{t("截止日期（可空）","Deadline (optional)")}<input className={input} type="date" value={g.deadline??""} onChange={e=>update(g.id,{deadline:e.target.value})}/></label><label>{t("进度方式","Progress mode")}<select className={input} value={g.savedMode??"manual"} onChange={e=>update(g.id,{savedMode:e.target.value,budgetMultiplier:g.budgetMultiplier??1})}><option value="manual">{t("手动","Manual")}</option><option value="auto">{t("自动估算","Auto estimate")}</option></select></label><label>{t("手动已存金额 RM","Manual saved RM")}<input className={input} inputMode="decimal" value={g.saved} onChange={e=>update(g.id,{saved:e.target.value})}/></label>{g.savedMode==="auto"&&<label>{t("预算预留倍数","Budget reserve multiplier")}<input className={input} inputMode="decimal" value={g.budgetMultiplier??1} onChange={e=>update(g.id,{budgetMultiplier:e.target.value})}/></label>}</div><button className={btn} type="button" onClick={()=>{if(localizedFinanceConfirm(t("移除此储蓄目标？不会删除交易。","Remove this savings goal? No transaction is deleted.")))setGoals(rows=>rows.filter(x=>x.id!==g.id));}}>{t("移除目标","Remove goal")}</button></section>)}
 </>}
 </fieldset><button type="button" className={btn} disabled={disabled||busy} onClick={save}>{pending.current?t("重试原操作","Retry exact operation"):t("保存设置","Save settings")}</button>{message&&<p role="alert">{message}</p>}</div>;
}

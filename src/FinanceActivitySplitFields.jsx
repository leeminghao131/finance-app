// Split fields for the EXISTING Expense form. No second page or separate ledger UI.
import React,{useMemo,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {splitMinorText,completeSplitAmounts,editSplitAmountDraft,splitPercentValues,adjustSplitPercent,resizeSplitPercent,calculateActivitySplitWithHistory} from "./financeActivitySplit.js";
import {activitySplitParticipantHistory} from "./financeActivitySplitService.js";
import {localDateMY} from "./financeCalendar.js";
import {currencyDigits} from "./financeFx.js";
const input="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm";
const button="min-h-10 rounded-xl border px-3 py-2 text-xs font-bold disabled:opacity-50";
export const newActivitySplitDraft=()=>({payerId:"self",selectedIds:["self"],mode:"",values:{},remainderId:null,added:[]});
export function activitySplitRoster(splits=[],activityId,draft){
 const roster=new Map([["self",{id:"self",name:"Me"}]]);
 for(const p of activitySplitParticipantHistory(splits,activityId))if(!roster.has(p.id))roster.set(p.id,p);
 for(const p of draft.added??[])if(!roster.has(p.id))roster.set(p.id,p);
 return [...roster.values()];
}
export function previewActivitySplitForm({activity,form,currency,foreignAmount,quote,draft,splits,percentEvidence=false}){
 if(form.date>localDateMY())throw Error("Split date cannot be in the future");
 const roster=activitySplitRoster(splits,activity.id,draft);
 const participants=draft.selectedIds.map(id=>roster.find(p=>p.id===id)).filter(Boolean);
 const values=draft.mode==="amount"?completeSplitAmounts(currency==="MYR"?form.amount:foreignAmount,currency,participants.map(p=>p.id),draft.values,draft.remainderId).values:draft.mode==="percent"?splitPercentValues(participants.map(p=>p.id),draft.values):draft.values;
 return calculateActivitySplitWithHistory({activityId:activity.id,date:form.date,category:form.category,note:form.note.trim(),currency,amount:currency==="MYR"?form.amount:foreignAmount,quote,payerId:draft.payerId,method:draft.payerId==="self"?form.method:null,participants,mode:draft.mode,values},draft.percentHistory,percentEvidence);
}
export default function FinanceActivitySplitFields({activity,form,currency,foreignAmount,quote,draft,onChange,splits=[],disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [name,setName]=useState(""),[error,setError]=useState("");
 const roster=useMemo(()=>activitySplitRoster(splits,activity.id,draft),[splits,activity.id,draft.added]);
 const selected=draft.selectedIds.map(id=>roster.find(p=>p.id===id)).filter(Boolean);
 const remainder=draft.mode==="amount"?completeSplitAmounts(currency==="MYR"?form.amount:foreignAmount,currency,selected.map(p=>p.id),draft.values,draft.remainderId):{values:draft.values,autoId:null};
 const ids=selected.map(p=>p.id);
 const percentValues=draft.mode==="percent"?splitPercentValues(ids,draft.values):{};
 const display=p=>p.id==="self"?t("我","Me"):p.name;
 const edit=patch=>onChange({...draft,...patch,...(Object.hasOwn(patch,"mode")||Object.hasOwn(patch,"values")||Object.hasOwn(patch,"selectedIds")?{percentHistory:null}:{})});
 let preview=null,previewError="";
 try{preview=previewActivitySplitForm({activity,form,currency,foreignAmount,quote,draft,splits});}catch(e){previewError=e.message;}
 function add(){
  const clean=name.trim();setError("");
  if(!clean||clean.length>80||/[\u0000-\u001f\u007f]/.test(clean)){setError(t("请输入有效名字","Enter a valid name"));return;}
  if(["我","me","self"].includes(clean.toLowerCase())){setError(t("此参与者已经存在","Participant already exists"));return;}
  const matches=activitySplitParticipantHistory(splits,activity.id).filter(p=>p.name.toLowerCase()===clean.toLowerCase());
  if(matches.length>1){setError(t("历史中存在同名不同身份，请核对原有参与者。","Multiple historical identities have this name; review existing participants."));return;}
  const historical=matches[0];
  if(historical){
   const duplicate=draft.added?.find(p=>p.name.toLowerCase()===clean.toLowerCase()&&p.id!==historical.id);
   if(duplicate){
    if(!window.confirm(t("使用云端已保存的同名参与者，保留当前份额？","Use the matching saved cloud participant and retain the current share?")))return;
    if(draft.selectedIds.includes(historical.id)&&draft.selectedIds.includes(duplicate.id)){setError(t("请先取消其中一个同名参与者。","Deselect one duplicate participant first."));return;}
    const values={...draft.values};if(Object.hasOwn(values,duplicate.id)){values[historical.id]=values[duplicate.id];delete values[duplicate.id];}
    edit({added:draft.added.filter(p=>p.id!==duplicate.id),selectedIds:[...new Set(draft.selectedIds.map(id=>id===duplicate.id?historical.id:id))],payerId:draft.payerId===duplicate.id?historical.id:draft.payerId,remainderId:draft.remainderId===duplicate.id?historical.id:draft.remainderId,values});
   }else if(!draft.selectedIds.includes(historical.id))toggle(historical.id,true);
   setName("");return;
  }
  if(roster.some(p=>p.name.toLowerCase()===clean.toLowerCase())){setError(t("此参与者已经存在","Participant already exists"));return;}
  if(roster.length>=30){setError(t("最多30位参与者","Maximum 30 participants"));return;}
  const p={id:crypto.randomUUID(),name:clean};
  const nextIds=[...draft.selectedIds,p.id];
  edit({added:[...draft.added,p],selectedIds:nextIds,...(draft.mode==="percent"?{values:resizeSplitPercent(draft.selectedIds,nextIds,draft.values)}:{})});setName("");
 }
 function toggle(id,checked){
  const ids=checked?[...draft.selectedIds,id]:draft.selectedIds.filter(x=>x!==id);
  edit({selectedIds:ids,payerId:ids.includes(draft.payerId)?draft.payerId:"self",...(draft.mode==="percent"?{values:resizeSplitPercent(draft.selectedIds,ids,draft.values)}:{})});
 }
 return <fieldset disabled={disabled} style={{gridColumn:"1 / -1"}} className="mh-entry-split space-y-3 rounded-xl border border-slate-200 p-3">
  <legend className="px-2 text-sm font-bold">{t("分账","Split Expense")} · <span data-i18n-ignore>{activity.title}</span></legend>
  <div className="text-xs text-slate-600">{t("上方金额为整笔共同消费。系统只将你的份额计入个人支出。","The amount above is the whole bill. Only your share is counted as your personal expense.")}</div>
  <div><b className="text-sm">{t("参与者","Participants")}</b><div className="mt-1 flex flex-wrap gap-2">{roster.map(p=><label key={p.id} className="flex min-h-10 items-center gap-2 rounded-lg border px-2 text-sm"><input type="checkbox" checked={draft.selectedIds.includes(p.id)} disabled={p.id==="self"||disabled} onChange={e=>toggle(p.id,e.target.checked)}/><span data-i18n-ignore>{display(p)}</span></label>)}</div></div>
  <div className="flex gap-2"><input aria-label={t("新增朋友名字","New participant name")} className={input} value={name} maxLength={80} onChange={e=>setName(e.target.value)} placeholder={t("朋友名字","Friend's name")}/><button type="button" className={button} onClick={add}>{t("添加","Add")}</button></div>
  {error&&<p role="alert" className="text-xs text-red-700">{error}</p>}
  <label className="block text-sm">{t("付款人","Paid by")}<select className={input} value={draft.payerId} onChange={e=>edit({payerId:e.target.value})}>{selected.map(p=><option key={p.id} value={p.id}>{display(p)}</option>)}</select></label>
  <label className="block text-sm">{t("分摊方式","Split method")}<select className={input} value={draft.mode} onChange={e=>edit({mode:e.target.value,values:e.target.value==="percent"&&draft.savedPercent?draft.savedPercent:{},remainderId:null,savedPercent:null,keepOriginalMethod:false})}><option value="">{t("请选择","Choose")}</option><option value="equal">{t("平均分摊","Equal")}</option><option value="amount">{t("指定金额","Exact amounts")}</option><option value="percent">{t("百分比","Percentages")}</option><option value="ratio">{t("比例份数","Ratio weights")}</option></select></label>
  {draft.mode==="percent"&&selected.length>=2&&<div className="space-y-3 rounded-xl border border-slate-200 p-3">
   <div className="flex flex-wrap justify-between gap-2 text-sm font-bold">{selected.map(p=><span key={p.id}><span data-i18n-ignore>{display(p)}</span> · {Number(percentValues[p.id])}%</span>)}</div>
   {(selected.length===2?selected.filter(p=>p.id==="self"):selected).map(p=><label key={p.id} className="block text-sm"><span data-i18n-ignore>{display(p)}</span> · {Number(percentValues[p.id])}%<input type="range" min={0} max={10000} step={selected.length===2?100:1} value={Math.round(Number(percentValues[p.id])*100)} aria-label={display(p)+(language==="zh"?" 的分摊百分比":" share percentage")} aria-valuetext={percentValues[p.id]+"%"} onChange={e=>edit({values:adjustSplitPercent(ids,percentValues,p.id,Number(e.target.value))})} style={{accentColor:"#14b8a6",touchAction:"pan-y"}} className="block min-h-11 w-full cursor-pointer"/><span className="flex justify-between text-xs text-slate-500"><span>0%</span><span>50%</span><span>100%</span></span></label>)}
   <p className="text-xs text-slate-500">{t("总计 100%，拖动滑条自动调整其他人的份额。","Total 100%. Drag to adjust the other shares automatically.")}</p>
   {draft.percentHistory&&!draft.percentHistory.percentBps&&<p className="text-xs text-slate-500">{t("旧记录百分比为估算；不改变总金额或滑条时保留原始精确份额。","Old record percentages are estimates; original exact shares stay unchanged until the bill total or sliders change.")}</p>}
  </div>}
  {draft.mode==="percent"&&selected.length<2&&<p className="text-xs text-slate-500">{t("请至少选择两位参与者。","Choose at least two participants.")}</p>}
  {draft.mode&&draft.mode!=="equal"&&draft.mode!=="percent"&&<div className="grid gap-2 sm:grid-cols-2">{selected.map(p=><label className="text-sm" key={p.id}><span data-i18n-ignore>{display(p)}</span> · {draft.mode==="amount"?currency:t("份","parts")}<input className={input} inputMode="decimal" value={remainder.values[p.id]??""} onChange={e=>onChange(editSplitAmountDraft({...draft,values:remainder.values,remainderId:remainder.autoId},selected.map(x=>x.id),p.id,e.target.value))}/></label>)}</div>}
  {remainder.autoId&&<p className="text-xs text-slate-500">{t("自动补足剩余金额：","Automatically fills remainder: ")}{display(selected.find(p=>p.id===remainder.autoId))}</p>}
  {preview?<div className="space-y-1 rounded-lg bg-slate-50 p-2 text-sm">
   {preview.shares.map(p=><div key={p.id} className="flex justify-between gap-2"><span data-i18n-ignore>{display(p)}</span><span>{currency!=="MYR"?currency+" "+splitMinorText(p.foreignMinor,currencyDigits(currency))+" / ":""}RM {splitMinorText(p.myrMinor)}</span></div>)}
   <hr/><div className="flex justify-between gap-2 font-bold"><span>{t("我的个人支出","My personal expense")}</span><span>RM {splitMinorText(preview.personalMinor)}</span></div><div className="flex justify-between gap-2"><span>{currency==="MYR"?t("我的实际账户扣款","Actual debit from my account"):t("我的账户参考换算扣款","Reference MYR debit from my account")}</span><span>RM {splitMinorText(preview.cashMinor)}</span></div>
  </div>:<p className="text-xs text-slate-600">{previewError}</p>}
 </fieldset>;
}

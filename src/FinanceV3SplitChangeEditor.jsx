import React,{useState,useRef} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {buildV3SplitChange,projectV3SplitChanges,hasV3SplitDependencies} from "./financeV3SplitChange.js";
import {v3Money} from "./financeV3Reports.js";
import SplitEditor from "./FinanceV3SplitEditor.jsx";
const btn="min-h-11 rounded-xl border px-3 py-2 disabled:opacity-40";
export default function FinanceV3SplitChangeEditor({snapshot,methods,categories,disabled,onSubmit}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [id,setId]=useState(""),[mode,setMode]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const pending=useRef(null),states=projectV3SplitChanges(snapshot.splits,snapshot.splitChanges??[],snapshot),selected=snapshot.splits.find(s=>s.id===id),state=states.get(id);
 const eligible=snapshot.splits.filter(s=>!s.payload.fx&&!s.payload.walletFunding&&!hasV3SplitDependencies(snapshot,s.id)&&states.get(s.id).status!=="replaced");
 const locked=disabled||busy||!!pending.current;
 async function save(replacement=null){
  if(disabled||busy)return;
  try{const p=pending.current??buildV3SplitChange({snapshot,splitId:id,operationId:crypto.randomUUID(),kind:mode,replacement});pending.current=p;setBusy(true);setMessage("");const result=await onSubmit(p);pending.current=null;setId("");setMode("");setConfirmed(false);setMessage(result?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally, awaiting sync."):t("已保存更正操作。","Correction saved."));}catch(e){setMessage(e.message||String(e));if(replacement)throw e;}finally{setBusy(false);}
 }
 return <section className="space-y-3 rounded-xl border bg-white p-4 text-slate-900">
 <h3 className="font-bold">{t("分账编辑与回收站","Edit splits and recycle bin")}</h3>
 <p className="text-sm">{t("仅允许无还款、退款、收据或其他关联历史的 MYR 分账。编辑原子替换账单；删除可恢复，原始资料保留。","Only MYR splits without repayment, refund, receipt or other linked history are eligible. Editing replaces atomically; deletion is reversible and originals are retained.")}</p>
 <label className="block">{t("选择分账","Select split")}<select className="min-h-11 w-full rounded-xl border p-2" disabled={locked} value={id} onChange={e=>{setId(e.target.value);setMode("");setConfirmed(false);setMessage("");}}><option value="">{t("请选择","Choose")}</option>{eligible.map(s=><option key={s.id} value={s.id}>{states.get(s.id).status==="void"?t("[回收站] ","[Recycle bin] "):""}{s.date} · {s.payload.category} · {v3Money(s.payload.totalMinor)} · {s.payload.note}</option>)}</select></label>
 {selected&&state&&<div className="flex flex-wrap gap-2">{(state.status==="void"?[["split.restore",t("恢复","Restore")]]:[["split.replace",t("编辑","Edit")],["split.void",t("删除至回收站","Move to recycle bin")]]).map(([k,v])=><button key={k} type="button" className={btn} disabled={locked} onClick={()=>{setMode(k);setConfirmed(false);}}>{v}</button>)}</div>}
 {mode==="split.replace"&&selected&&<SplitEditor key={selected.id} snapshot={snapshot} form={{date:selected.date,category:selected.payload.category,note:selected.payload.note,amount:String(selected.payload.totalMinor/100)}} initialSplit={selected} myrOnly categories={categories} methods={methods} disabled={disabled||busy} writeEnabled={true} onConfirm={save} onClose={()=>{setMode("");setConfirmed(false);}}/>}
 {mode&&mode!=="split.replace"&&<><label className="flex gap-2"><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/>{mode==="split.void"?t("确认从余额、消费和债务统计中移除此账单，可恢复。","Confirm removal from balance, expense and debt totals; reversible."):t("确认恢复此账单及其原始金额。","Confirm restore of this bill and its original amounts.")}</label><button type="button" className={btn} disabled={disabled||busy||!confirmed} onClick={()=>save()}>{pending.current?t("重试同一操作","Retry exact operation"):t("确认","Confirm")}</button></>}
 {message&&<p role="status">{message}</p>}
 </section>;
}

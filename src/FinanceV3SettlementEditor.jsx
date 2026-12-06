// Internal TEST workspace. All amounts are explicit, no automatic netting.
import React,{useState,useRef} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {buildV3SettlementDraft} from "./financeV3SettlementDraft.js";
import {v3Money} from "./financeV3Reports.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold disabled:opacity-40";
export default function FinanceV3SettlementEditor({snapshot,methods,onSubmit,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [contactId,setContact]=useState(""),[kind,setKind]=useState(""),[direction,setDirection]=useState(""),[method,setMethod]=useState(""),[date,setDate]=useState(snapshot.asOfDate),[cross,setCross]=useState(false),[amounts,setAmounts]=useState({}),[reverse,setReverse]=useState("");
 const [actualAmount,setActualAmount]=useState(""),[excessDisposition,setExcessDisposition]=useState(""),[excessActivity,setExcessActivity]=useState("");
 const [preview,setPreview]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const pending=useRef(null);
 const locked=disabled||busy||!!pending.current;
 const debts=snapshot.debt.obligations.filter(d=>d.contactId===contactId&&d.outstandingMinor>0&&(kind!=="settlement"||d.direction===direction));
 const events=snapshot.debtEvents.filter(e=>e.contactId===contactId&&e.kind!=="reverse"&&!snapshot.debtEvents.some(r=>r.kind==="reverse"&&r.reversesEventId===e.id));
 const activityName=id=>snapshot.legacy.activities.find(a=>a.id===id)?.title??t("普通消费","Ordinary");
 function edit(fn){fn();setPreview(null);setError("");}
 function makePreview(){
  try{
   const event=buildV3SettlementDraft({ownerId:snapshot.ownerId,id:crypto.randomUUID(),operationId:crypto.randomUUID(),contactId,kind,direction,method,date,allowCrossActivity:cross,allocations:Object.entries(amounts).filter(([,v])=>v!=="").map(([debtKey,amount])=>({debtKey,amount})),reversesEventId:reverse,actualAmount:kind==="settlement"?actualAmount:undefined,excessDisposition,excessActivityId:excessActivity||null},{snapshot,methods});
   setPreview(event);setError("");
  }catch(e){setError(e.message);setPreview(null);}
 }
 async function submit(){
  if(!onSubmit||disabled||busy||!preview)return;
  const event=pending.current??preview;pending.current=event;setBusy(true);setError("");
  try{const result=await onSubmit(event);pending.current=null;setPreview(null);setAmounts({});setReverse("");setActualAmount("");setExcessDisposition("");setExcessActivity("");setError(result?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally, awaiting sync."):t("已保存并核对云端账本。","Saved and verified against cloud ledger."));}
  catch(e){setError(e.message||String(e));}
  finally{setBusy(false);}
 }
 return <section className="space-y-3 rounded-2xl border bg-white p-4 text-slate-900">
 <h3 className="font-bold">{t("债务结算操作","Debt settlement operations")}</h3>
 <p className="text-xs text-amber-800">{t("仅 TEST 内部开发。结算、抵消和反向撤销不会作为普通收入或支出。MYR 商家退款使用独立入口。超额还款必须选择处理方式，实际现金全额入账。","Internal TEST only. Settlement, offset and reversal do not create ordinary income/expense. MYR merchant refunds use a separate entry. Excess cash requires explicit disposition and is recorded in full.")}</p>
 <fieldset disabled={locked} className="grid gap-2 sm:grid-cols-2">
 <label>{t("联系人","Contact")}<select className={input} value={contactId} onChange={e=>edit(()=>{setContact(e.target.value);setAmounts({});setReverse("");})}><option value="">{t("请选择","Choose")}</option>{snapshot.contacts.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
 <label>{t("操作","Operation")}<select className={input} value={kind} onChange={e=>edit(()=>{setKind(e.target.value);setAmounts({});setReverse("");})}><option value="">{t("请选择","Choose")}</option><option value="settlement">{t("实际收款／付款","Cash settlement")}</option><option value="offset">{t("无现金抵消","Non-cash offset")}</option><option value="reverse">{t("反向撤销原结算","Reverse settlement")}</option></select></label>
 <label>{t("实际日期","Actual date")}<input className={input} type="date" max={snapshot.asOfDate} value={date} onChange={e=>edit(()=>setDate(e.target.value))}/></label>
 {kind==="settlement"&&<><label>{t("方向","Direction")}<select className={input} value={direction} onChange={e=>edit(()=>{setDirection(e.target.value);setAmounts({});})}><option value="">{t("请选择","Choose")}</option><option value="receivable">{t("收到朋友还款","Receive repayment")}</option><option value="payable">{t("向朋友还款","Pay friend")}</option></select></label>
 <label>{t("实际账户","Actual account")}<select className={input} value={method} onChange={e=>edit(()=>setMethod(e.target.value))}><option value="">{t("请选择","Choose")}</option>{methods.map(m=><option key={m} value={m}>{m}</option>)}</select></label></>}
 {kind==="reverse"&&<label>{t("原结算","Original settlement")}<select className={input} value={reverse} onChange={e=>edit(()=>setReverse(e.target.value))}><option value="">{t("请选择","Choose")}</option>{events.map(e=><option key={e.id} value={e.id}>{e.date} · {e.kind} · {v3Money(e.cashMinor)} · {e.id}</option>)}</select></label>}
 <label className="flex items-center gap-2"><input type="checkbox" checked={cross} onChange={e=>edit(()=>setCross(e.target.checked))}/>{t("明确允许跨 Activity 结算","Explicitly allow cross-Activity settlement")}</label>
 {kind==="settlement"&&<><label>{t("实际现金金额 RM（留空 = 分配总额）","Actual cash MYR (blank = allocation total)")}<input className={input} inputMode="decimal" value={actualAmount} onChange={e=>edit(()=>setActualAmount(e.target.value))}/></label><label>{t("超额处理（仅实际金额超过分配时）","Excess disposition (only for actual overpayment)")}<select className={input} value={excessDisposition} onChange={e=>edit(()=>setExcessDisposition(e.target.value))}><option value="">{t("请选择","Choose")}</option><option value="refundable">{t("待退还款项","Refundable excess")}</option><option value="gift">{t("赠送收入／支出","Gift income / expense")}</option><option value="credit">{t("预付款信用余额","Prepaid credit")}</option><option value="rounding">{t("明确舍入调整","Explicit rounding adjustment")}</option></select></label><label>{t("超额所属活动（必须在已选债务范围）","Excess Activity (must match selected debt scope)")}<select className={input} value={excessActivity} onChange={e=>edit(()=>setExcessActivity(e.target.value))}><option value="">{t("普通／无活动","Ordinary / no Activity")}</option>{snapshot.legacy.activities.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select></label></>}
 </fieldset>
 {["settlement","offset"].includes(kind)&&<fieldset disabled={locked} className="space-y-2">{debts.map(d=><div key={d.key} className="rounded-xl border p-2"><b>{d.date} · {activityName(d.activityId)} · {d.direction==="receivable"?t("应收","Receivable"):t("应付","Payable")}</b><p className="text-sm">{t("剩余","Outstanding")} {v3Money(d.outstandingMinor)}</p><div className="flex items-center gap-2"><input className={input} inputMode="decimal" aria-label={t("本次分配金额","Allocated amount")} placeholder="RM 0.00" value={amounts[d.key]??""} onChange={e=>edit(()=>setAmounts(a=>({...a,[d.key]:e.target.value})))} /><button type="button" className={btn} onClick={()=>edit(()=>setAmounts(a=>({...a,[d.key]:(d.outstandingMinor/100).toFixed(2)})))}>{t("全额","Full")}</button></div></div>)}</fieldset>}
 <button type="button" className={btn} disabled={locked||!contactId||!kind} onClick={makePreview}>{t("核对并预览","Validate and preview")}</button>
 {preview&&<div className="rounded-xl bg-slate-50 p-3"><b>{t("实际现金变化","Actual cash change")} {v3Money(preview.cashMinor)}</b><p>{t("明确分配","Explicit allocations")} · {preview.allocations.length}</p>{preview.excess&&<p className="text-sm text-amber-900">{t("明确超额","Explicit excess")} {v3Money(preview.excess.minor)} · {({refundable:t("待退还","Refundable"),gift:t("赠送","Gift"),credit:t("预付款","Credit"),rounding:t("舍入调整","Rounding")})[preview.excess.disposition]} · {activityName(preview.excess.activityId)}</p>}{preview.allocations.map(a=><p key={a.debtKey} className="text-sm">{activityName(snapshot.debt.obligations.find(d=>d.key===a.debtKey)?.activityId)} · {a.debtKey.split(":").at(-1)} · {v3Money(a.minor)}</p>)}<button type="button" className={btn} disabled={!onSubmit||disabled||busy} onClick={submit}>{pending.current?t("重试同一操作","Retry exact operation"):t("确认 TEST 结算","Confirm TEST settlement")}</button></div>}
 {error&&<p role="status" className="text-sm">{error}</p>}
 </section>;
}

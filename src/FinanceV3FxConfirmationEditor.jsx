import React,{useState,useRef} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {buildV3FxConfirmation} from "./financeV3FxConfirmation.js";
import {verifyV3FxSplitPayload,V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {parseV3DraftMinor,draftMinorText} from "./financeV3SplitDraft.js";
import {v3Money} from "./financeV3Reports.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm",btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold disabled:opacity-40";
export default function FinanceV3FxConfirmationEditor({snapshot,onSubmit,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [choice,setChoice]=useState(""),[date,setDate]=useState(snapshot.asOfDate),[debit,setDebit]=useState(""),[fee,setFee]=useState(""),[feeIncluded,setIncluded]=useState(""),[mode,setMode]=useState(""),[contact,setContact]=useState(""),[manual,setManual]=useState({});
 const [preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");const pending=useRef(null),locked=disabled||busy||!!pending.current;
 const confirmed=new Set((snapshot.fxConfirmations??[]).map(r=>r.payload.splitId+":"+r.payload.paymentId));
 const options=snapshot.splits.filter(s=>s.payload.fx&&s.date<=snapshot.asOfDate).flatMap(s=>verifyV3FxSplitPayload(s.payload).details.filter(d=>d.status==="estimated"&&!confirmed.has(s.id+":"+d.paymentId)).map(d=>({key:s.id+":"+d.paymentId,split:s,detail:d})));
 const selected=options.find(o=>o.key===choice),bearers=selected?.detail.referenceShares??[];
 const label=id=>id==="self"?t("本人","Self"):snapshot.contacts.find(c=>c.id===id)?.name??id;
 function edit(fn){if(locked)return;fn();setPreview(null);setMessage("");}
 function make(){
  if(!selected||locked)return;
  try{
   const rule=mode==="manual"?{mode,allocations:bearers.map(a=>({participantId:a.participantId,minor:parseV3DraftMinor(manual[a.participantId]??"")}))}:mode==="contact"?{mode,contactId:contact}:{mode};
   const command=buildV3FxConfirmation({ownerId:snapshot.ownerId,operationId:crypto.randomUUID(),confirmationId:crypto.randomUUID(),splitId:selected.split.id,paymentId:selected.detail.paymentId,date,actualDebitMinor:parseV3DraftMinor(debit,{allowZero:false}),feeMinor:parseV3DraftMinor(fee||"0"),feeIncluded:feeIncluded===""?null:feeIncluded==="true",rule},snapshot);
   setPreview(command);setMessage("");
  }catch(e){setPreview(null);setMessage(e.message||String(e));}
 }
 async function submit(){
  if(!preview||!onSubmit||disabled||busy)return;
  pending.current=pending.current??preview.payload;setBusy(true);setMessage("");
  try{const r=await onSubmit(pending.current);pending.current=null;setPreview(null);setChoice("");setDebit("");setFee("");setIncluded("");setMode("");setContact("");setManual({});setMessage(r?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally, awaiting sync."):t("扣款确认已保存并核对。","Debit confirmation saved and verified."));}
  catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 return <section className="space-y-3 rounded-2xl border bg-white p-4">
 <h3 className="font-bold">{t("实际外币扣款确认","Confirm actual FX debit")}</h3>
 <p className="text-sm text-slate-600">{t("一次确认一笔暂估付款。个人消费差额归原消费日期；账户现金差额及新债务归本次确认日期。原参考汇率、原始分摊和已结算历史不会被覆盖。","Confirm one estimated payment at a time. Expense correction belongs to the original purchase date; cash difference and new debt belong to the confirmation date. Reference rate, original funding and settled history remain immutable.")}</p>
 {!options.length&&!preview&&<p>{t("没有待确认外币付款。","No estimated FX payments await confirmation.")}</p>}
 <fieldset disabled={locked} className="grid gap-2 sm:grid-cols-2">
 <label className="sm:col-span-2">{t("待确认付款","Estimated payment")}<select className={input} value={choice} onChange={e=>edit(()=>{setChoice(e.target.value);setDebit("");setFee("");setIncluded("");setMode("");setContact("");setManual({});})}><option value="">{t("请选择","Choose")}</option>{options.map(o=><option key={o.key} value={o.key}>{o.split.date} · {o.split.payload.category} · {label(o.detail.payerId)} · {o.split.payload.fx.currency} {draftMinorText(o.detail.originalMinor,V3_FX_DIGITS[o.split.payload.fx.currency])} · {v3Money(o.detail.referenceMinor)}</option>)}</select></label>
 {selected&&<><label>{t("实际扣款／确认日期","Actual debit / confirmation date")}<input className={input} type="date" min={selected.split.date} max={snapshot.asOfDate} value={date} onChange={e=>edit(()=>setDate(e.target.value))}/></label>
 <label>{t("实际扣款 RM","Actual debit RM")}<input className={input} inputMode="decimal" value={debit} onChange={e=>edit(()=>setDebit(e.target.value))}/></label>
 <label>{t("手续费 RM","Fee RM")}<input className={input} inputMode="decimal" value={fee} placeholder="0.00" onChange={e=>edit(()=>setFee(e.target.value))}/></label>
 <label>{t("手续费处理","Fee treatment")}<select className={input} value={feeIncluded} onChange={e=>edit(()=>setIncluded(e.target.value))}><option value="">{t("请选择","Choose")}</option><option value="true">{t("已含在实际扣款内","Included in debit")}</option><option value="false">{t("另收手续费","Separate fee")}</option></select></label>
 <label>{t("差额分配规则","Difference allocation")}<select className={input} value={mode} onChange={e=>edit(()=>{setMode(e.target.value);setContact("");setManual({});})}><option value="">{t("请选择","Choose")}</option>{[["proportional",t("按原比例","Proportional")],["self",t("本人承担","Self")],["contact",t("指定联系人","Contact")],["equal",t("平均","Equal")],["manual",t("手动最终 MYR 份额","Manual final MYR shares")]].map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 {mode==="contact"&&<label>{t("联系人","Contact")}<select className={input} value={contact} onChange={e=>edit(()=>setContact(e.target.value))}><option value="">{t("请选择","Choose")}</option>{bearers.filter(a=>a.participantId!=="self").map(a=><option key={a.participantId} value={a.participantId}>{label(a.participantId)}</option>)}</select></label>}
 {mode==="manual"&&bearers.map(a=><label key={a.participantId}><span data-i18n-ignore>{label(a.participantId)}</span> · {t("原暂估","Estimate")} {v3Money(a.minor)}<input className={input} inputMode="decimal" value={manual[a.participantId]??""} onChange={e=>edit(()=>setManual(x=>({...x,[a.participantId]:e.target.value})))} placeholder="RM"/></label>)}</>}
 </fieldset>
 <button type="button" className={btn} disabled={locked||!selected||snapshot.fxConfirmationAuthority!==1} onClick={make}>{t("核对并预览","Validate and preview")}</button>
 {preview&&<div className="space-y-2 rounded-xl bg-amber-50 p-3"><b>{t("成本由","Cost from")} {v3Money(preview.computed.referenceMinor)} → {v3Money(preview.computed.actualMinor)}</b><p>{t("个人消费差额","Expense correction")} {v3Money(preview.computed.personalExpenseMinor)} · {t("现金变化","Cash change")} {v3Money(preview.computed.cashMinor)}</p>{preview.computed.deltaShares.map(a=><p key={a.participantId}>{label(a.participantId)} · {v3Money(a.minor)}</p>)}{preview.computed.obligations.map(d=><p key={d.contactId+d.direction}>{label(d.contactId)} · {d.direction==="receivable"?t("新增应收","New receivable"):t("新增应付","New payable")} {v3Money(d.minor)}</p>)}<button type="button" className={btn} disabled={disabled||busy||!onSubmit} onClick={submit}>{pending.current?t("重试同一确认","Retry exact confirmation"):t("确认 TEST 扣款","Confirm TEST debit")}</button></div>}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </section>;
}

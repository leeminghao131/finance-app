import {activeV3Splits} from "./financeV3SplitChange.js";
import React,{useState,useRef} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {buildV3RefundCommand,computeV3Refund,v3RefundCapacity} from "./financeV3Refund.js";
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {draftMinorText} from "./financeV3SplitDraft.js";
import {v3Money} from "./financeV3Reports.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold disabled:opacity-40";
export default function FinanceV3RefundEditor({snapshot,methods,onSubmit,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [splitId,setSplitId]=useState(""),[recipient,setRecipient]=useState(""),[method,setMethod]=useState(""),[date,setDate]=useState(snapshot.asOfDate),[shares,setShares]=useState({}),[note,setNote]=useState("");
 const [foreignShares,setForeignShares]=useState({}),[actualMyr,setActualMyr]=useState("");
 const [preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const pending=useRef(null),locked=disabled||busy||!!pending.current;
 const split=snapshot.splits.find(s=>s.id===splitId);
 const label=id=>id==="self"?t("本人","Self"):snapshot.contacts.find(c=>c.id===id)?.name??id;
 const currency=split?.payload.fx?.currency;let remain=[],capacityError="";
 try{if(split)remain=v3RefundCapacity(split,(snapshot.refunds??[]).filter(r=>r.payload.splitId===split.id),snapshot.fxConfirmations??[],date);}catch(e){capacityError=e.message;}
 const computed=preview?computeV3Refund(preview):null;
 const walletReceipt=recipient==="self"&&Boolean(currency)&&!methods.includes("WALLET:"+currency)&&method==="WALLET:"+currency;
 function edit(fn){if(locked)return;fn();setPreview(null);setMessage("");}
 function prepare(){
  if(locked)return;
  try{
   const p=buildV3RefundCommand({snapshot,splitId,refundId:crypto.randomUUID(),operationId:crypto.randomUUID(),date,recipientId:recipient,method,walletReceipt,shares:remain.map(a=>({participantId:a.participantId,amount:shares[a.participantId]||"0"})),...(currency?{foreignShares:remain.map(a=>({participantId:a.participantId,amount:foreignShares[a.participantId]||"0"})),actualMyrAmount:actualMyr}:{}),note});
   setPreview(p);setMessage("");
  }catch(e){setMessage(e.message);setPreview(null);}
 }
 async function confirm(){
  if(disabled||busy||!preview||!onSubmit)return;
  pending.current=pending.current??preview;setBusy(true);setMessage("");
  try{const result=await onSubmit(pending.current);pending.current=null;setPreview(null);setShares({});setForeignShares({});setActualMyr("");setNote("");setMessage(result?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally, awaiting sync."):t("退款已保存并核对。","Refund saved and verified."));}
  catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 return <section className="space-y-3 rounded-2xl border bg-white p-4 text-slate-900">
 <h3 className="font-bold">{t("商家退款","Merchant refund")}</h3>
 <p className="text-xs text-slate-600">{t("仅 TEST。输入真实接收退款的人、账户及各人消费减少额。原账单和已还款记录不变。若形成反向欠款，可到债务结算明确抵消。外币账单须先确认全部实际成本；可以退至 MYR 账户或原币钱包，原币及 MYR 账面份额均需明确输入。","TEST only. Enter the actual recipient, account and each person's cost reduction. Original bills and repayments remain unchanged. Explicitly offset any opposite debts in settlement. FX bills require all actual costs confirmed first; Choose a MYR account or receive the original currency in its wallet; enter original and MYR book shares.")}</p>
 <fieldset disabled={locked} className="grid gap-2 sm:grid-cols-2">
 <label className="sm:col-span-2">{t("原分账","Original split")}<select className={input} value={splitId} onChange={e=>edit(()=>{setSplitId(e.target.value);setRecipient("");setShares({});setForeignShares({});setActualMyr("");setMethod("");})}><option value="">{t("请选择","Choose")}</option>{activeV3Splits(snapshot).filter(s=>s.date<=snapshot.asOfDate).map(s=><option key={s.id} value={s.id}>{s.date} · {s.payload.category} · {v3Money(s.payload.totalMinor)} · {s.payload.note}</option>)}</select></label>
 <label>{t("实际接收退款人","Actual refund recipient")}<select className={input} value={recipient} onChange={e=>edit(()=>setRecipient(e.target.value))}><option value="">{t("请选择","Choose")}</option>{split?.payload.participantIds.map(id=><option key={id} value={id}>{label(id)}</option>)}</select></label>
 {recipient==="self"&&<label>{t("实际收款账户","Actual receiving account")}<select className={input} value={method} onChange={e=>edit(()=>setMethod(e.target.value))}><option value="">{t("请选择","Choose")}</option>{methods.map(m=><option key={m}>{m}</option>)}{currency&&snapshot.walletAuthority===1&&!methods.includes("WALLET:"+currency)&&<option value={"WALLET:"+currency}>{currency} · {t("外币钱包","Foreign wallet")}</option>}</select></label>}
 <label>{t("退款实际日期","Actual refund date")}<input className={input} type="date" min={split?.date} max={snapshot.asOfDate} value={date} onChange={e=>edit(()=>setDate(e.target.value))}/></label>
 <label>{t("备注","Note")}<input className={input} maxLength={1000} value={note} onChange={e=>edit(()=>setNote(e.target.value))}/></label>
 {capacityError&&<p role="alert" className="sm:col-span-2 text-sm text-amber-900">{capacityError}</p>}
 {currency&&<label>{walletReceipt?t("退款账面成本 RM（非银行到账）","Refund book cost MYR (not bank cash)"):t("实际兑换到账总金额 RM（含手续费后的净额）","Actual net converted refund MYR")}<input className={input} inputMode="decimal" value={actualMyr} onChange={e=>edit(()=>setActualMyr(e.target.value))}/></label>}
 <div className="sm:col-span-2 space-y-2"><b>{t("逐人消费减少金额 RM","Explicit cost reduction per participant (RM)")}</b>
 {remain.map(a=><label key={a.participantId} className="block rounded-xl border p-2"><span data-i18n-ignore>{label(a.participantId)}</span> · {t("最多可退","Remaining refundable")} {v3Money(a.remaining)}<input className={input} inputMode="decimal" disabled={a.remaining===0} value={shares[a.participantId]??""} onChange={e=>edit(()=>setShares(s=>({...s,[a.participantId]:e.target.value})))} placeholder="0.00"/>{currency&&<><span className="text-sm">{t("原币最多可退","Remaining original currency")} {currency} {draftMinorText(a.foreignRemaining,V3_FX_DIGITS[currency])}</span><input className={input} inputMode="decimal" disabled={!a.foreignRemaining} value={foreignShares[a.participantId]??""} onChange={e=>edit(()=>setForeignShares(s=>({...s,[a.participantId]:e.target.value})))} placeholder={currency}/></>}</label>)}
 {!currency&&remain.length>0&&<button type="button" className={btn} onClick={()=>edit(()=>setShares(Object.fromEntries(remain.map(a=>[a.participantId,(a.remaining/100).toFixed(2)]))))}>{t("填写所有剩余可退金额","Fill all remaining refundable shares")}</button>}</div>
 </fieldset>
 <button type="button" className={btn} disabled={locked||!split||!recipient||!!capacityError||snapshot.refundAuthority!==1} onClick={prepare}>{t("核对并预览","Validate and preview")}</button>
 {preview&&computed&&<div className="space-y-2 rounded-xl bg-slate-50 p-3"><b>{t("真实退款总额","Actual total refund")} {v3Money(preview.totalMinor)} {preview.fx&&" · "+preview.fx.currency+" "+draftMinorText(preview.originalMinor,V3_FX_DIGITS[preview.fx.currency])}</b><p>{t("个人消费变化","Personal expense change")} {v3Money(computed.personalExpenseMinor)}</p><p>{t("实际账户现金变化","Actual account cash change")} {v3Money(preview.walletFunding?0:computed.cashMinor)}</p>{preview.walletFunding&&<p>{t("钱包增加","Wallet credit")} {preview.fx.currency} {draftMinorText(preview.originalMinor,V3_FX_DIGITS[preview.fx.currency])}</p>}{computed.obligations.map(d=><p key={d.contactId+":"+d.direction}>{label(d.contactId)} · {d.direction==="receivable"?t("新增应收","New receivable"):t("新增应付","New payable")} · {v3Money(d.minor)}</p>)}<button type="button" className={btn} disabled={disabled||busy||!onSubmit} onClick={confirm}>{pending.current?t("重试同一退款","Retry exact refund"):t("确认 TEST 退款","Confirm TEST refund")}</button></div>}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </section>;
}

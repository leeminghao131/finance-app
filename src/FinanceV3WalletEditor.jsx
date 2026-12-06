import React,{useState,useRef} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {buildV3WalletCommand,projectV3Wallet} from "./financeV3Wallet.js";
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {parseV3DraftMinor,draftMinorText} from "./financeV3SplitDraft.js";
import {v3Money} from "./financeV3Reports.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm",btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold disabled:opacity-40";
export default function FinanceV3WalletEditor({snapshot,methods,categories,onSubmit,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [kind,setKind]=useState(""),[currency,setCurrency]=useState(""),[quantity,setQuantity]=useState(""),[myr,setMyr]=useState(""),[method,setMethod]=useState(""),[category,setCategory]=useState(""),[note,setNote]=useState(""),[date,setDate]=useState(snapshot.asOfDate),[association,setAssociation]=useState("auto"),[activity,setActivity]=useState("");
 const [preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");const pending=useRef(null),locked=disabled||busy||!!pending.current;
 const ledger=projectV3Wallet(snapshot.walletEvents??[],{ownerId:snapshot.ownerId,asOfDate:snapshot.asOfDate,activities:snapshot.legacy.activities});
 const money=(n,c)=>c+" "+draftMinorText(n,V3_FX_DIGITS[c]);
 const selected=ledger.wallets.find(w=>w.currency===currency);
 function edit(fn){if(locked)return;fn();setPreview(null);setMessage("");}
 function prepare(){
  try{
   if(locked||!kind||!currency)return;
   setPreview(buildV3WalletCommand({ownerId:snapshot.ownerId,operationId:crypto.randomUUID(),kind,currency,date,foreignMinor:parseV3DraftMinor(quantity,{digits:V3_FX_DIGITS[currency],allowZero:false}),myrMinor:kind==="wallet.spend"?null:parseV3DraftMinor(myr,{allowZero:kind==="wallet.exchange-back"}),method:kind==="wallet.spend"?null:method,category:kind==="wallet.spend"?category:null,note,activitySelection:kind==="wallet.spend"?{mode:association,...(association==="explicit"?{activityId:activity}:{})}:undefined},snapshot));setMessage("");
  }catch(e){setPreview(null);setMessage(e.message||String(e));}
 }
 async function confirm(){
  if(!preview||disabled||busy||!onSubmit)return;
  pending.current=pending.current??preview.payload;setBusy(true);setMessage("");
  try{const r=await onSubmit(pending.current);pending.current=null;setPreview(null);setQuantity("");setMyr("");setNote("");setMessage(r?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally; awaiting sync."):t("操作已保存并核对。","Operation saved and verified."));}
  catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 return <section className="space-y-3 rounded-2xl border bg-white p-4">
 <h3 className="font-bold">{t("外币现金账户","Foreign cash accounts")}</h3>
 <p className="text-sm text-slate-600">{t("全局每币种一个现金账户，非独立旅行钱包。买入不是消费；实际使用外币才按加权平均账面成本计消费。换回 MYR 的实际差额单独记汇兑损益。银行直接外币扣款请使用外币分账，不在此重复记账。","One global cash account per currency, not separate travel wallets. Acquisition is not expense; spending uses weighted-average book cost. Exchange-back difference is separate FX gain/loss. Use FX split for direct bank payments; do not record twice.")}</p>
 <div className="space-y-1">{ledger.wallets.map(w=><div key={w.currency} className="rounded-xl border p-2"><b>{money(w.foreignMinor,w.currency)}</b> · {t("账面成本","Book cost")} {v3Money(w.costMinor)} · {t("版本","Revision")} {w.version}</div>)}</div>
 <fieldset disabled={locked} className="grid gap-2 sm:grid-cols-2">
 <label>{t("操作","Operation")}<select className={input} value={kind} onChange={e=>edit(()=>{setKind(e.target.value);setQuantity("");setMyr("");setCategory("");setMethod("");})}><option value="">{t("请选择","Choose")}</option><option value="wallet.acquire">{t("买入外币现金","Acquire foreign cash")}</option><option value="wallet.spend">{t("使用外币现金消费","Spend foreign cash")}</option><option value="wallet.exchange-back">{t("换回 MYR","Exchange back to MYR")}</option></select></label>
 <label>{t("币种","Currency")}<select className={input} value={currency} onChange={e=>edit(()=>{setCurrency(e.target.value);setQuantity("");setMyr("");})}><option value="">{t("请选择","Choose")}</option>{Object.keys(V3_FX_DIGITS).map(c=><option key={c}>{c}</option>)}</select></label>
 <label>{t("原币金额","Foreign amount")} {currency}<input className={input} inputMode="decimal" value={quantity} onChange={e=>edit(()=>setQuantity(e.target.value))}/></label>
 <label>{t("实际日期","Actual date")}<input className={input} type="date" min={selected?.lastDate??undefined} max={snapshot.asOfDate} value={date} onChange={e=>edit(()=>setDate(e.target.value))}/></label>
 {kind==="wallet.spend"?<><label>{t("消费分类","Expense category")}<select className={input} value={category} onChange={e=>edit(()=>setCategory(e.target.value))}><option value="">{t("请选择","Choose")}</option>{categories.map(c=><option key={c}>{c}</option>)}</select></label><label>{t("活动关联","Activity link")}<select className={input} value={association} onChange={e=>edit(()=>setAssociation(e.target.value))}><option value="auto">{t("自动关联正在进行的活动","Auto-link active Activity")}</option><option value="exclude">{t("不关联","Exclude")}</option><option value="explicit">{t("指定活动","Explicit Activity")}</option></select></label>{association==="explicit"&&<label>{t("指定活动","Activity")}<select className={input} value={activity} onChange={e=>edit(()=>setActivity(e.target.value))}><option value="">{t("请选择","Choose")}</option>{snapshot.legacy.activities.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select></label>}</>:kind&&<><label>{kind==="wallet.acquire"?t("实际 MYR 总支出（含手续费）","Actual total MYR paid (including fee)"):t("实际收到 MYR（扣除手续费）","Actual net MYR received")}<input className={input} inputMode="decimal" value={myr} onChange={e=>edit(()=>setMyr(e.target.value))}/></label><label>{t("MYR 账户","MYR account")}<select className={input} value={method} onChange={e=>edit(()=>setMethod(e.target.value))}><option value="">{t("请选择","Choose")}</option>{methods.map(m=><option key={m}>{m}</option>)}</select></label></>}
 <label className="sm:col-span-2">{t("备注","Note")}<input className={input} maxLength={1000} value={note} onChange={e=>edit(()=>setNote(e.target.value))}/></label>
 </fieldset>
 <button type="button" className={btn} disabled={locked||!kind||!currency||snapshot.walletAuthority!==1} onClick={prepare}>{t("核对并预览","Validate and preview")}</button>
 {preview&&<div className="space-y-2 rounded-xl bg-slate-50 p-3"><p>{t("原币余额","Foreign balance")} {money(preview.computed.before.foreignMinor,preview.payload.currency)} → {money(preview.computed.after.foreignMinor,preview.payload.currency)}</p><p>{t("MYR 账户变化","MYR cash change")} {v3Money(preview.computed.myrCashDeltaMinor)}</p><p>{t("消费","Personal expense")} {v3Money(preview.computed.personalExpenseMinor)} · {t("剩余账面成本","Remaining book cost")} {v3Money(preview.computed.after.costMinor)}</p><p>{t("汇兑损益","FX gain/loss")} {v3Money(preview.computed.realizedFxDeltaMinor)}</p><button type="button" className={btn} disabled={disabled||busy||!onSubmit} onClick={confirm}>{pending.current?t("重试同一操作","Retry exact operation"):t("确认 TEST 操作","Confirm TEST operation")}</button></div>}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </section>;
}

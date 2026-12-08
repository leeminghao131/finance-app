import React,{useState,useRef,useEffect,useMemo} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import FinanceActivitySplitFields,{previewActivitySplitForm} from "./FinanceActivitySplitFields.jsx";
import {effectiveActivitySplitEntries,canCorrectActivitySplit,buildActivitySplitCorrection} from "./financeActivitySplitService.js";
import {activitySplitPositions,splitMinorText,percentFromSavedShares,actualActivitySplitCashMinor,preserveOriginalSplitMethod,activitySplitPositionsOnDate} from "./financeActivitySplit.js";
import {parseEditedAmount} from "./financeData.js";
import {localDateMY} from "./financeCalendar.js";
const rm=n=>"RM "+splitMinorText(Math.abs(n));
const btn="min-h-10 rounded-xl border px-3 py-2 text-xs font-bold disabled:opacity-40";
export default function FinanceActivitySplitHistory({activity,entries,methods,categories=[],onSave,disabled,safetyEnabled=false,openSplitRequest,onOpenSplitHandled=()=>{}}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [selection,setSelection]=useState(null),[amount,setAmount]=useState(""),[method,setMethod]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const pending=useRef(false),editSection=useRef(null),trashTargetRef=useRef(null);
 const [trashTarget,setTrashTarget]=useState(null);
 const [paymentDate,setPaymentDate]=useState(localDateMY);
 const [paymentEdit,setPaymentEdit]=useState(null),[paymentDraft,setPaymentDraft]=useState(null);
 const [editing,setEditing]=useState(null),[editForm,setEditForm]=useState(null),[editDraft,setEditDraft]=useState(null);
 const ledger=useMemo(()=>effectiveActivitySplitEntries(entries).filter(e=>e.activityId===activity.id),[entries,activity.id]);
 const allBills=ledger.filter(e=>e.kind==="expense");
 const bills=allBills.filter(e=>!e.voided),removed=allBills.filter(e=>e.voided);
 const settlements=ledger.filter(e=>e.kind==="settlement"&&!e.voided),removedPayments=ledger.filter(e=>e.kind==="settlement"&&e.voided);
 const {positions}=useMemo(()=>activitySplitPositions(ledger.filter(e=>e.kind==="expense"&&!e.voided),ledger.filter(e=>e.kind==="settlement"&&!e.voided)),[ledger]);
 const payments=useMemo(()=>{try{return paymentDate&&paymentDate<=localDateMY()?activitySplitPositionsOnDate(bills,settlements,paymentDate).payments:[];}catch{return [];}},[ledger,paymentDate]);
 const name=id=>id==="self"?t("我","Me"):positions.find(p=>p.id===id)?.name??entries.flatMap(e=>e.kind==="expense"?e.shares:e.replacement?.shares??[]).find(p=>p.id===id)?.name??id;
 const total=bills.reduce((a,b)=>a+b.totalMinor,0),personal=bills.reduce((a,b)=>a+b.personalMinor,0);
 const due=selection?payments.find(p=>p.from===selection.from&&p.to===selection.to):null;
 const editConflict=editing&&(!allBills.some(b=>b.id===editing.id&&b.version===editing.version&&!b.voided));
 async function save(){
  if(disabled||pending.current||!due)return;
  setError("");pending.current=true;setBusy(true);
  try{
   if(!paymentDate||paymentDate>localDateMY())throw Error(t("请选择实际还款日期","Choose the actual repayment date"));
   const minor=Math.round(parseEditedAmount(amount)*100);
   if(minor>due.minor)throw Error(t("金额超过当前应结算金额","Amount exceeds current settlement"));
   const account=due.from==="self"||due.to==="self"?method:null;
   if(account!==null&&!methods.includes(account))throw Error(t("请选择实际收付款账户","Choose actual payment account"));
   await onSave("settlement",{activityId:activity.id,date:paymentDate,from:due.from,to:due.to,minor,method:account});
   setSelection(null);setAmount("");
  }catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}
 }
 function beginEdit(b){
  setPaymentEdit(null);setPaymentDraft(null);setError("");setSelection(null);setEditing(b);
  setEditForm({date:b.date,category:b.category,note:b.note,method:b.method??methods[0]??"",amount:splitMinorText(b.foreignMinor,b.foreignDigits),actualCash:b.actualCashMinor===undefined?"":splitMinorText(b.actualCashMinor)});
  setEditDraft({payerId:b.payerId,selectedIds:b.shares.map(p=>p.id),mode:b.percentBps&&safetyEnabled?"percent":"amount",values:b.percentBps&&safetyEnabled?Object.fromEntries(Object.entries(b.percentBps).map(([id,n])=>[id,splitMinorText(n)])):Object.fromEntries(b.shares.map(p=>[p.id,splitMinorText(p.foreignMinor,b.foreignDigits)])),remainderId:b.shares.length===2?b.shares.find(p=>p.id!=="self").id:b.shares.at(-1).id,added:[],keepOriginalMethod:true,savedPercent:b.mode==="percent"?percentFromSavedShares(b.shares):null});
 }
 useEffect(()=>{if(editing)editSection.current?.scrollIntoView({block:"nearest",behavior:"auto"});},[editing?.id]);
 const editQuote=editing&&editing.currency!=="MYR"?{currency:editing.currency,requestedDate:editing.date,date:editing.rateDate,rate:editing.rate,source:editing.rateSource}:null;
 const patchForm=(key,value)=>setEditForm(p=>({...p,[key]:value,...(key==="amount"&&value!==p.amount?{actualCash:""}:{})}));
 useEffect(()=>{if(!openSplitRequest||openSplitRequest.activityId!==activity.id)return;const b=allBills.find(x=>x.id===openSplitRequest.splitId);if(b?.voided){setEditing(null);setTrashTarget({id:b.id});}else if(b){setTrashTarget(null);beginEdit(b);}onOpenSplitHandled();},[openSplitRequest]);
 useEffect(()=>{if(trashTarget){trashTargetRef.current?.scrollIntoView({block:"nearest",behavior:"auto"});trashTargetRef.current?.focus({preventScroll:true});}},[trashTarget]);
 async function change(b,action,replacement=null){
  if(disabled||pending.current)return;
  setError("");
  try{
   const payload=buildActivitySplitCorrection(b,action,replacement,localDateMY(),entries);
   if(settlements.length&&!window.confirm(t("此活动已有实际还款。更正不会撤销还款，系统将重新计算剩余欠款或多付金额。继续？","Actual repayments are retained. The correction recalculates remaining debt or overpayment. Continue?")))return;
   if(action==="void"&&!window.confirm(t("移除此分账？个人支出、实际扣款和欠款会一起重新计算，可在此恢复。","Remove this split? Personal expense, actual cash and debts will be recalculated. You can restore it here.")))return;
   if(action==="restore"&&!window.confirm(t("恢复此分账及其所有金额？","Restore this split and its amounts?")))return;
   pending.current=true;setBusy(true);
   await onSave("correction",payload);setEditing(null);setSelection(null);
  }catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}
 }
 function beginPaymentEdit(p){setError("");setSelection(null);setEditing(null);setPaymentEdit(p);setPaymentDraft({date:p.date,from:p.from,to:p.to,minor:splitMinorText(p.minor),method:p.method??methods[0]??""});}
 const paymentConflict=paymentEdit&&!settlements.some(p=>p.id===paymentEdit.id&&p.version===paymentEdit.version);
 async function correctPayment(p,action){
  if(!safetyEnabled||disabled||pending.current)return;
  try{
   const replacement=action==="edit"?{activityId:activity.id,date:paymentDraft.date,from:paymentDraft.from,to:paymentDraft.to,minor:Math.round(parseEditedAmount(paymentDraft.minor)*100),method:paymentDraft.from==="self"||paymentDraft.to==="self"?paymentDraft.method:null}:null;
   if(replacement&&(!replacement.date||replacement.date>localDateMY()||replacement.from===replacement.to))throw Error(t("请核对日期和参与者","Check date and participants"));
   if(!window.confirm(t("确认更正已记录的实际还款？这不是新增现金交易，原历史保留，债务和账户余额将重新计算。","Correct the recorded actual payment? This is not a new cash transaction; history is retained and debt and account balances are recalculated.")))return;
   const cmd=buildActivitySplitCorrection(p,action,replacement,localDateMY(),entries);
   pending.current=true;setBusy(true);setError("");await onSave("correction",cmd);setPaymentEdit(null);setPaymentDraft(null);
  }catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}
 }
 async function saveEdit(){
  try{
   let p=previewActivitySplitForm({activity,form:editForm,currency:editing.currency,foreignAmount:editForm.amount,quote:editQuote,draft:editDraft,splits:entries,percentEvidence:safetyEnabled});
   p=preserveOriginalSplitMethod(editing,p,editDraft.keepOriginalMethod);
   if(p.percentBps&&!safetyEnabled)throw Error(t("需要新版服务器以保留原始百分比","Verified server required to preserve original percentages"));
   if(safetyEnabled&&p.currency!=="MYR"&&p.payerId==="self"&&editForm.actualCash.trim())p={...p,actualCashMinor:Math.round(parseEditedAmount(editForm.actualCash)*100)};
   if(editing.actualCashMinor!==undefined&&!safetyEnabled)throw Error(t("需要新版服务器才能更正已确认外币扣款","Verified server required for confirmed FX corrections"));
   await change(editing,"edit",p);
  }catch(e){setError(e.message);}
 }
 if(!allBills.length)return null;
 return <section className="space-y-3 rounded-xl border p-3">
 <h3 className="font-bold">{t("共同消费与结算","Split expenses and settlement")}</h3>
 <div className="grid grid-cols-2 gap-2 text-sm"><div>{t("共同消费","Group spending")} <b>{rm(total)}</b></div><div>{t("我的份额","My share")} <b>{rm(personal)}</b></div></div>
 <details open><summary className="cursor-pointer text-sm font-bold">{t("分账记录","Split history")} ({bills.length})</summary><div className="max-h-64 overflow-auto space-y-2">{bills.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(b=><div key={b.id} className="rounded-lg bg-slate-50 p-2 text-xs"><div>{b.date} · <span data-i18n-ignore>{b.category} {b.note}</span></div><b>{name(b.payerId)} {t("付款","paid")} {b.currency!=="MYR"?b.currency+" "+splitMinorText(b.foreignMinor,b.foreignDigits)+" / ":""}{rm(b.totalMinor)}</b>{b.currency!=="MYR"&&b.payerId==="self"&&<p>{b.actualCashMinor===undefined?t("参考扣款","Reference debit"):t("已确认银行扣款","Confirmed bank debit")} · {rm(actualActivitySplitCashMinor(b))}{b.actualCashMinor!==undefined&&<span> · {t("汇率差额","FX difference")} {b.actualCashMinor>=b.cashMinor?"+":"−"}{rm(b.actualCashMinor-b.cashMinor)}</span>}</p>}<div>{b.shares.map(p=><div key={p.id} className="flex justify-between gap-2"><span data-i18n-ignore>{name(p.id)}</span><span>{b.currency!=="MYR"?b.currency+" "+splitMinorText(p.foreignMinor,b.foreignDigits)+" / ":""}{rm(p.myrMinor)}</span></div>)}</div>
 {canCorrectActivitySplit(b,entries)?<div className="mt-2 flex flex-wrap gap-2"><button type="button" className={btn} disabled={disabled||busy} onClick={()=>beginEdit(b)}>{t("编辑","Edit")}</button><button type="button" className={btn+" text-red-700"} disabled={disabled||busy} onClick={()=>change(b,"void")}>{t("删除","Remove")}</button></div>:<p className="mt-2 text-amber-700">{t("涉及已记录还款，暂锁定","Locked by recorded settlement")}</p>}</div>)}</div></details>
 {editing&&editForm&&editDraft&&<section ref={editSection} className="space-y-2 rounded-lg border border-blue-300 p-3">
 <h4 className="text-sm font-bold">{t("编辑分账","Edit split expense")}</h4>
 <p className="text-xs">{t("保留原始账单历史。外币继续使用保存时的币种及汇率。","Original history is retained. Foreign bills keep their saved currency and exchange rate.")}</p>
 <fieldset disabled={disabled||busy} className="space-y-2">
 <label className="block text-sm">{t("日期","Date")}<input type="date" className="w-full rounded-lg border p-2" value={editForm.date} disabled={editing.currency!=="MYR"} onChange={e=>patchForm("date",e.target.value)}/></label>
 <label className="block text-sm">{t("共同消费总额","Bill total")} ({editing.currency})<input inputMode="decimal" className="w-full rounded-lg border p-2" value={editForm.amount} onChange={e=>patchForm("amount",e.target.value)}/></label>
 <label className="block text-sm">{t("分类","Category")}<select className="w-full rounded-lg border p-2" value={editForm.category} onChange={e=>patchForm("category",e.target.value)}>{[...new Set([editForm.category,...categories])].map(c=><option key={c}>{c}</option>)}</select></label>
 {editDraft.payerId==="self"&&<label className="block text-sm">{t("付款账户","Payment account")}<select className="w-full rounded-lg border p-2" value={editForm.method} onChange={e=>patchForm("method",e.target.value)}>{[...new Set([editForm.method,...methods])].map(m=><option key={m}>{m}</option>)}</select></label>}
 <label className="block text-sm">{t("备注","Note")}<input maxLength={1000} className="w-full rounded-lg border p-2" value={editForm.note} onChange={e=>patchForm("note",e.target.value)}/></label>
 {safetyEnabled&&editing.currency!=="MYR"&&editDraft.payerId==="self"&&<label className="block text-sm">{t("银行实际扣款 RM（留空使用参考金额）","Actual bank debit RM (blank uses reference)")}<input inputMode="decimal" className="w-full rounded-lg border p-2" value={editForm.actualCash} onChange={e=>patchForm("actualCash",e.target.value)}/><span className="text-xs text-slate-500">{t("只调整实际账户资金流；原日期、参考份额与朋友欠款不变。","Changes account cash only; original date, reference shares and debts stay locked.")}</span></label>}
 <FinanceActivitySplitFields activity={activity} form={editForm} currency={editing.currency} foreignAmount={editForm.amount} quote={editQuote} draft={editDraft} onChange={setEditDraft} splits={entries} disabled={disabled||busy}/>
 </fieldset>
 {editConflict&&<p role="alert" className="text-xs text-amber-700">{t("另一设备已更改此账单。当前草稿保留，请核对最新历史后重新打开编辑。","Another device changed this bill. Draft retained; review the latest history and reopen editing.")}</p>}
 {editing.mode==="percent"&&editDraft.mode==="amount"&&<p className="text-xs text-slate-500">{t("已保存的精确金额优先保留；选择百分比可按原份额估算比例。","Saved exact amounts are retained; select Percentages to estimate the original ratio from saved shares.")}</p>}
 <button type="button" className={btn} disabled={disabled||busy||editConflict||editForm.date>localDateMY()} onClick={saveEdit}>{t("保存更正","Save correction")}</button> <button type="button" className={btn+" text-red-700"} disabled={disabled||busy||editConflict} onClick={()=>change(editing,"void")}>{t("删除分账","Remove split")}</button> <button type="button" className={btn} disabled={busy} onClick={()=>setEditing(null)}>{t("取消","Cancel")}</button>
 </section>}
 {!!removed.length&&<details open><summary className="cursor-pointer text-sm font-bold">{t("分账回收站","Split recycle bin")} ({removed.length})</summary>{removed.map(b=><div key={b.id} ref={trashTarget?.id===b.id?trashTargetRef:null} tabIndex={trashTarget?.id===b.id?-1:undefined} className={"flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm"+(trashTarget?.id===b.id?" ring-2 ring-blue-500 rounded-lg":"")}><span data-i18n-ignore>{b.date} · {b.category} {b.note} · {rm(b.totalMinor)}</span><button type="button" className={btn} disabled={disabled||busy||!canCorrectActivitySplit(b,entries)} onClick={()=>change(b,"restore")}>{t("恢复","Restore")}</button></div>)}</details>}
 <div className="space-y-1">{positions.map(p=><div key={p.id} className="flex justify-between gap-2 text-sm"><span data-i18n-ignore>{name(p.id)}</span><b>{p.minor>0?"+":p.minor<0?"−":""}{rm(p.minor)}</b></div>)}</div>
 <h4 className="text-sm font-bold">{t("建议结算","Suggested payments")}</h4>
 <label className="block text-sm">{t("实际还款日期（按该日欠款计算）","Actual repayment date (debt as of this date)")}<input type="date" max={localDateMY()} className="w-full rounded-lg border p-2" value={paymentDate} disabled={busy} onChange={e=>{setPaymentDate(e.target.value);setSelection(null);setAmount("");}}/></label>
 {paymentDate!==localDateMY()&&<p className="text-xs text-slate-500">{t("上方余额为当前欠款；下方建议按所选历史日期计算。","Balances above are current; suggestions below use the selected historical date.")}</p>}
 {!payments.length&&<p className="text-sm text-slate-600">{paymentDate&&paymentDate<=localDateMY()?t("所选日期无待结算欠款","No debt to settle on selected date"):t("请选择有效日期","Choose a valid date")}</p>}
 {payments.map(p=><div key={p.from+":"+p.to} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm"><span data-i18n-ignore>{name(p.from)} → {name(p.to)} · {rm(p.minor)}</span><button className={btn} type="button" disabled={disabled||busy} onClick={()=>{setPaymentEdit(null);setPaymentDraft(null);setEditing(null);setSelection(p);setAmount(splitMinorText(p.minor));setMethod(methods[0]??"");setError("");}}>{t("确认实际还款","Record actual payment")}</button></div>)}
 {selection&&<div className="rounded-lg border p-2 space-y-2">{due?<><p>{name(due.from)} → {name(due.to)}</p><p className="text-xs">{t("实际还款日期","Actual repayment date")} · {paymentDate}</p><label className="block text-sm">{t("实际还款 RM","Actual repayment RM")}<input inputMode="decimal" className="w-full rounded-lg border p-2" disabled={busy} value={amount} onChange={e=>setAmount(e.target.value)}/></label>{(due.from==="self"||due.to==="self")&&<label className="block text-sm">{t("我的账户","My account")}<select className="w-full rounded-lg border p-2" value={method} disabled={busy} onChange={e=>setMethod(e.target.value)}>{methods.map(m=><option key={m}>{m}</option>)}</select></label>}<button type="button" className={btn} disabled={disabled||busy} onClick={save}>{t("保存已发生的还款","Save actual repayment")}</button></>:<p>{t("债务已改变，请重新选择","Debt changed; select again")}</p>}<button type="button" className={btn} disabled={busy} onClick={()=>setSelection(null)}>{t("取消","Cancel")}</button></div>}
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
 {paymentEdit&&paymentDraft&&safetyEnabled&&<section className="space-y-2 rounded-lg border p-3 text-sm"><b>{t("更正还款","Correct repayment")}</b>{paymentConflict&&<p role="alert">{t("另一设备已修改还款，请重新打开。","Payment changed on another device; reopen.")}</p>}<fieldset disabled={busy||disabled||paymentConflict} className="space-y-2"><label className="block">{t("日期","Date")}<input type="date" className="w-full rounded-lg border p-2" max={localDateMY()} value={paymentDraft.date} onChange={e=>setPaymentDraft(p=>({...p,date:e.target.value}))}/></label>{["from","to"].map(k=><label key={k} className="block">{k==="from"?t("付款人","Payer"):t("收款人","Recipient")}<select className="w-full rounded-lg border p-2" value={paymentDraft[k]} onChange={e=>setPaymentDraft(p=>({...p,[k]:e.target.value}))}>{[...new Set(entries.filter(e=>e.activityId===activity.id).flatMap(e=>e.kind==="expense"?e.shares.map(p=>p.id):e.replacement?.shares?.map(p=>p.id)??[]))].map(id=><option key={id} value={id}>{name(id)}</option>)}</select></label>)}<label className="block">RM<input inputMode="decimal" className="w-full rounded-lg border p-2" value={paymentDraft.minor} onChange={e=>setPaymentDraft(p=>({...p,minor:e.target.value}))}/></label>{(paymentDraft.from==="self"||paymentDraft.to==="self")&&<label className="block">{t("账户","Account")}<select className="w-full rounded-lg border p-2" value={paymentDraft.method} onChange={e=>setPaymentDraft(p=>({...p,method:e.target.value}))}>{[...new Set([paymentDraft.method,...methods])].map(m=><option key={m}>{m}</option>)}</select></label>}</fieldset><button type="button" className={btn} disabled={busy||disabled||paymentConflict} onClick={()=>correctPayment(paymentEdit,"edit")}>{t("保存更正","Save correction")}</button> <button type="button" className={btn} disabled={busy} onClick={()=>setPaymentEdit(null)}>{t("取消","Cancel")}</button></section>}
 {!!removedPayments.length&&<details><summary>{t("已撤销还款","Voided repayments")} ({removedPayments.length})</summary>{removedPayments.map(p=><div key={p.id} className="flex justify-between gap-2 text-xs"><span>{p.date} · {rm(p.minor)}</span>{safetyEnabled&&<button type="button" className={btn} disabled={busy||disabled} onClick={()=>correctPayment(p,"restore")}>{t("恢复","Restore")}</button>}</div>)}</details>}
 {!!settlements.length&&<details><summary className="cursor-pointer text-sm font-bold">{t("还款历史","Payment history")} ({settlements.length})</summary>{settlements.map(p=><p key={p.id} className="text-xs">{p.date} · <span data-i18n-ignore>{name(p.from)} → {name(p.to)}</span> · {rm(p.minor)}{p.method&&<span data-i18n-ignore> · {p.method}</span>}{safetyEnabled&&<span className="flex gap-2"><button type="button" className={btn} disabled={disabled||busy} onClick={()=>beginPaymentEdit(p)}>{t("编辑","Edit")}</button><button type="button" className={btn} disabled={disabled||busy} onClick={()=>correctPayment(p,"void")}>{t("撤销","Void")}</button></span>}</p>)}</details>}
 <p className="text-xs text-slate-500">{t("还款不计为收入或支出。修改或删除分账时，已发生还款保留，并重新计算应收应付。","Repayments are not income or expense. Editing or removing a split retains actual payments and recalculates debts.")}</p>
 </section>;
}

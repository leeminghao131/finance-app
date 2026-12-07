import React,{useState,useRef} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {activitySplitPositions,splitMinorText} from "./financeActivitySplit.js";
import {parseEditedAmount} from "./financeData.js";
import {localDateMY} from "./financeCalendar.js";
const rm=n=>"RM "+splitMinorText(Math.abs(n));
const btn="min-h-10 rounded-xl border px-3 py-2 text-xs font-bold disabled:opacity-40";
export default function FinanceActivitySplitHistory({activity,entries,methods,onSave,disabled}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [selection,setSelection]=useState(null),[amount,setAmount]=useState(""),[method,setMethod]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const pending=useRef(false);
 const bills=entries.filter(e=>e.activityId===activity.id&&e.kind==="expense");
 const settlements=entries.filter(e=>e.activityId===activity.id&&e.kind==="settlement");
 if(!bills.length)return null;
 const {positions,payments}=activitySplitPositions(bills,settlements);
 const name=id=>id==="self"?t("我","Me"):positions.find(p=>p.id===id)?.name??id;
 const total=bills.reduce((a,b)=>a+b.totalMinor,0),personal=bills.reduce((a,b)=>a+b.personalMinor,0);
 const due=selection?payments.find(p=>p.from===selection.from&&p.to===selection.to):null;
 async function save(){
  if(disabled||pending.current||!due)return;
  setError("");pending.current=true;setBusy(true);
  try{
   const minor=Math.round(parseEditedAmount(amount)*100);
   if(minor>due.minor)throw Error(t("金额超过当前应结算金额","Amount exceeds current settlement"));
   const account=due.from==="self"||due.to==="self"?method:null;
   if(account!==null&&!methods.includes(account))throw Error(t("请选择实际收付款账户","Choose actual payment account"));
   await onSave("settlement",{activityId:activity.id,date:localDateMY(),from:due.from,to:due.to,minor,method:account});
   setSelection(null);setAmount("");
  }catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}
 }
 return <section className="space-y-3 rounded-xl border p-3">
 <h3 className="font-bold">{t("共同消费与结算","Split expenses and settlement")}</h3>
 <div className="grid grid-cols-2 gap-2 text-sm"><div>{t("共同消费","Group spending")} <b>{rm(total)}</b></div><div>{t("我的份额","My share")} <b>{rm(personal)}</b></div></div>
 <details><summary className="cursor-pointer text-sm font-bold">{t("分账记录","Split history")} ({bills.length})</summary><div className="max-h-64 overflow-auto space-y-2">{bills.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(b=><div key={b.id} className="rounded-lg bg-slate-50 p-2 text-xs"><div>{b.date} · <span data-i18n-ignore>{b.category} {b.note}</span></div><b>{name(b.payerId)} {t("付款","paid")} {b.currency!=="MYR"?b.currency+" "+splitMinorText(b.foreignMinor,b.foreignDigits)+" / ":""}{rm(b.totalMinor)}</b><div>{b.shares.map(p=><div key={p.id} className="flex justify-between gap-2"><span data-i18n-ignore>{name(p.id)}</span><span>{rm(p.myrMinor)}</span></div>)}</div></div>)}</div></details>
 <div className="space-y-1">{positions.map(p=><div key={p.id} className="flex justify-between gap-2 text-sm"><span data-i18n-ignore>{name(p.id)}</span><b>{p.minor>0?"+":p.minor<0?"−":""}{rm(p.minor)}</b></div>)}</div>
 <h4 className="text-sm font-bold">{t("建议结算","Suggested payments")}</h4>
 {!payments.length&&<p className="text-sm text-emerald-700">{t("全部结清","All settled")}</p>}
 {payments.map(p=><div key={p.from+":"+p.to} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm"><span data-i18n-ignore>{name(p.from)} → {name(p.to)} · {rm(p.minor)}</span><button className={btn} type="button" disabled={disabled||busy} onClick={()=>{setSelection(p);setAmount(splitMinorText(p.minor));setMethod(methods[0]??"");setError("");}}>{t("确认实际还款","Record actual payment")}</button></div>)}
 {selection&&<div className="rounded-lg border p-2 space-y-2">{due?<><p>{name(due.from)} → {name(due.to)}</p><label className="block text-sm">{t("实际还款 RM","Actual repayment RM")}<input inputMode="decimal" className="w-full rounded-lg border p-2" disabled={busy} value={amount} onChange={e=>setAmount(e.target.value)}/></label>{(due.from==="self"||due.to==="self")&&<label className="block text-sm">{t("我的账户","My account")}<select className="w-full rounded-lg border p-2" value={method} disabled={busy} onChange={e=>setMethod(e.target.value)}>{methods.map(m=><option key={m}>{m}</option>)}</select></label>}<button type="button" className={btn} disabled={disabled||busy} onClick={save}>{t("保存已发生的还款","Save actual repayment")}</button></>:<p>{t("债务已改变，请重新选择","Debt changed; select again")}</p>}<button type="button" className={btn} disabled={busy} onClick={()=>setSelection(null)}>{t("取消","Cancel")}</button></div>}
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
 {!!settlements.length&&<details><summary className="cursor-pointer text-sm font-bold">{t("还款历史","Payment history")} ({settlements.length})</summary>{settlements.map(p=><p key={p.id} className="text-xs">{p.date} · <span data-i18n-ignore>{name(p.from)} → {name(p.to)}</span> · {rm(p.minor)}</p>)}</details>}
 <p className="text-xs text-slate-500">{t("还款不计为收入或支出；账单更正暂未开放。","Repayments are not income or expense; bill corrections are not enabled yet.")}</p>
 </section>;
}

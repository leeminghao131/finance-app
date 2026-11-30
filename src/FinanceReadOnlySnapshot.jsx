import React,{useMemo,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {financeReadOnlyView} from "./financeReadOnlyView.js";
const money=new Intl.NumberFormat("en-MY",{style:"currency",currency:"MYR"});
export default function FinanceReadOnlySnapshot({cached}){
  const {language}=useFinanceLanguage(),zh=language==="zh",t=(cn,en)=>zh?cn:en;
  const [limit,setLimit]=useState(20);
  const view=useMemo(()=>{try{return financeReadOnlyView(cached)}catch{return null}},[cached]);
  if(!view)return <p className="mh-readonly-notice">{t("快照不可验证，等待云端数据。","Snapshot cannot be displayed; waiting for cloud data.")}</p>;
  return <div className="mh-load-placeholder" data-i18n-ignore>
    <section className="mh-load-panel">
      <p className="mh-readonly-notice">{t("只读快照 · 并非当前余额","Read-only snapshot · NOT current balance")}<br/>{t("上次完整同步","Last verified sync")}: {new Date(cached.verifiedAt).toLocaleString("en-MY",{timeZone:"Asia/Kuala_Lumpur"})} MYT</p>
      <small>{t("当时总余额","Last verified balance")}</small><strong className="mh-readonly-amount">{money.format(view.total)}</strong>
      <p className="mh-readonly-notice">{t("验证完成前不能新增、编辑、删除或导入账目。","No adding, editing, deleting or importing until cloud verification succeeds.")}</p>
    </section>
    <div className="mh-load-grid">{[[t("收入","Income"),view.income],[t("支出","Expense"),view.expense],[t("待报销","Outstanding claims"),view.outstanding]].map(([name,n])=><section key={name} className="mh-load-panel"><small>{name}</small><strong className="mh-readonly-amount">{money.format(n)}</strong></section>)}</div>
    <section className="mh-load-panel"><small>{t("历史交易 · 只读","Transactions · read only")} ({view.records.length})</small>
      {view.records.slice(0,limit).map(r=><div key={r.id} className="mh-readonly-row"><span>{r.date} · {r.category} · {r.method}<br/>{r.note}</span><strong>{r.type==="expense"?"−":"+"}{money.format(r.amount)}</strong></div>)}
      {limit<view.records.length&&<div className="mh-load-actions"><button type="button" onClick={()=>setLimit(n=>n+50)}>{t("显示更多历史","Show more history")}</button></div>}
    </section>
  </div>;
}

import React from "react";
import {useFinanceLanguage,FinanceLanguageButton} from "./FinanceLanguageLayer.jsx";
import "./financeSmartLoading.css";
import FinanceReadOnlySnapshot from "./FinanceReadOnlySnapshot.jsx";

// Presentation only. No financial state, database calls, or write controls.
export default function FinanceLoadingScreen({phase="auth",status="",progress="",onRetry,onSignOut,isTestEnvironment=false,cached=null}){
  const {language}=useFinanceLanguage(),zh=language==="zh";
  const t=(cn,en)=>zh?cn:en;
  const waiting=phase==="waiting";
  return <main className="mh-smart-loading" aria-busy={!waiting}>
    <div className="mh-load-shell">
      <header className="mh-load-header">
        <div><small>MH FINANCE · COSMOS</small><h1>{t("记账可视化软件","Personal Finance Dashboard")}</h1></div>
        <FinanceLanguageButton compactOnMobile/>
      </header>
      {isTestEnvironment&&<p className="mh-load-test">TEST MODE · {t("仅限虚构测试记录","Fictional test records only")}</p>}
      <section className="mh-load-panel mh-load-status" role="status" aria-live="polite">
        <span className={"mh-load-orbit"+(waiting?" is-paused":"")} aria-hidden="true"/>
        <div><strong>{waiting?t("账本等待验证","Ledger verification pending"):phase==="auth"?t("正在确认登录身份","Checking your session"):t("正在安全同步账本","Verifying your ledger")}</strong>
          <p>{waiting?(status||t("请重试","Please retry")):t("完成验证后自动显示数据","Your data appears after verification")}</p>
          {!waiting&&progress&&<small data-i18n-ignore>{progress}</small>}
        </div>
      </section>
      {cached?<FinanceReadOnlySnapshot cached={cached}/>:<div aria-hidden="true" className="mh-load-placeholder">
        <section className="mh-load-panel"><small>{t("总资产","Overall Balance")}</small><i className="mh-load-bar mh-load-big"/><i className="mh-load-bar"/></section>
        <div className="mh-load-grid">{[t("收入","Income"),t("支出","Expense")].map(label=><section key={label} className="mh-load-panel"><small>{label}</small><i className="mh-load-bar mh-load-big"/></section>)}</div>
        <section className="mh-load-panel"><small>{t("账户余额","Account Balances")}</small><div className="mh-load-grid">{[0,1,2,3].map(i=><i key={i} className="mh-load-bar"/>)}</div></section>
        <section className="mh-load-panel"><small>{t("收支趋势","Cash Flow")}</small><div className="mh-load-chart">{[32,54,43,78,60,91,45,74,64,84].map((v,i)=><i key={i} style={{height:v+"%"}}/>)}</div></section>
        <section className="mh-load-panel"><small>{t("交易记录","Transaction Records")}</small>{[0,1,2,3].map(i=><i key={i} className="mh-load-bar"/>)}</section>
      </div>}
      <div className="mh-load-actions">
        {waiting&&onRetry&&<button type="button" onClick={onRetry}>{t("重新验证","Retry loading")}</button>}
        {onSignOut&&<button type="button" onClick={onSignOut}>{t("退出登录","Sign out")}</button>}
      </div>
    </div>
  </main>;
}

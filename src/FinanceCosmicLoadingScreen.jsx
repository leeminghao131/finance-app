import React from "react";
import FinanceInteractivePlanet from "./FinanceInteractivePlanet.jsx";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import "./financeCosmicLoadingScreen.css";

// Standalone presentation. This component has no auth, data, timer or storage logic.
// It is unmounted immediately when App's unchanged verification gate allows the dashboard.
const STARS=Array.from({length:75},(_,i)=>({
  left:((i*137.508+11)%100).toFixed(2)+"%",
  top:((i*53.173+7)%100).toFixed(2)+"%",
  size:i%17===0?2:1,
  opacity:.2+(i%7)*.09,
}));
function OrbitalArt({paused,zh}){
  return <div className="mh-planet-system">
    <svg className="mh-planet-orbits" viewBox="0 0 300 300" focusable="false" aria-hidden="true">
      <circle cx="150" cy="150" r="143" stroke="#577b8e" fill="none" strokeWidth=".5" strokeDasharray="1 8"/>
      <circle cx="150" cy="150" r="130" stroke="#a38b61" fill="none" strokeWidth=".4" strokeDasharray="40 90 4 10"/>
      <path d="M150 3v12M150 285v12M3 150h12M285 150h12" stroke="#bda477" strokeWidth=".7"/>
      <g transform="rotate(-24 150 150)" fill="none">
        <ellipse cx="150" cy="150" rx="138" ry="48" stroke="#95764c" strokeWidth="5" opacity=".8"/>
        <ellipse cx="150" cy="150" rx="145" ry="53" stroke="#9f8156" strokeWidth=".7"/>
        <ellipse cx="150" cy="150" rx="132" ry="43" stroke="#c8aa74" strokeWidth=".8" strokeDasharray="3 4"/>
        <ellipse cx="150" cy="150" rx="118" ry="36" stroke="#668d98" strokeWidth=".5"/>
      </g>
      <g className="mh-planet-ticks">
        <circle cx="150" cy="150" r="114" fill="none" stroke="#a58a61" strokeWidth="1.4" strokeDasharray="1 7" opacity=".55"/>
        <path d="M36 150h9M255 150h9M150 36v9M150 255v9" stroke="#d5bc8a" strokeWidth="1"/>
      </g>
    </svg>
    <FinanceInteractivePlanet paused={paused} zh={zh}>
      <svg className="mh-planet-map" viewBox="0 0 600 300" preserveAspectRatio="none" focusable="false" aria-hidden="true">
        <defs>
          <linearGradient id="mh-launch-ocean" x1="0" y1="0" x2=".4" y2="1">
            <stop stopColor="#92b4b7"/><stop offset=".28" stopColor="#396d7e"/><stop offset=".65" stopColor="#163e51"/><stop offset="1" stopColor="#467f88"/>
          </linearGradient>
          <pattern id="mh-launch-worldmap" width="300" height="300" patternUnits="userSpaceOnUse">
            <rect width="300" height="300" fill="url(#mh-launch-ocean)"/>
            <g fill="#75938a" opacity=".8">
              <path d="M2 21L31 9 60 18 78 39 66 59 92 69 79 99 58 112 42 104 34 128 14 116 0 97Z"/>
              <path d="M72 129L100 121 121 145 108 171 113 188 92 220 72 238 61 203 66 173 48 155Z"/>
              <path d="M141 22L174 12 203 27 216 12 249 25 274 57 290 45 300 58 300 93 274 99 264 124 231 108 211 131 191 104 180 121 150 98 129 69Z"/>
              <path d="M151 116L177 112 194 133 187 158 170 198 151 190 139 165 142 140Z"/>
              <path d="M229 191L267 181 290 199 277 225 243 231 219 216Z"/>
              <path d="M0 280Q67 260 120 282T230 275L300 280V300H0Z"/>
            </g>
            <g stroke="#c3d4ce" fill="none" strokeLinecap="round" opacity=".3">
              <path d="M-20 58Q45 23 112 59T222 60T330 47" strokeWidth="6"/>
              <path d="M-10 65Q50 32 110 68T224 70T310 60" strokeWidth="2"/>
              <path d="M-20 155Q45 116 115 151T220 150T330 138" strokeWidth="7"/>
              <path d="M-10 235Q80 202 135 235T240 224T310 235" strokeWidth="8"/>
            </g>
            <g fill="#ddc38f" opacity=".8">
              <circle cx="41" cy="56" r="1.8"/><circle cx="45" cy="62" r="1"/><circle cx="57" cy="81" r="1.5"/>
              <circle cx="167" cy="62" r="2"/><circle cx="172" cy="58" r="1"/><circle cx="233" cy="78" r="1.8"/><circle cx="242" cy="83" r="1.1"/><circle cx="255" cy="207" r="1.4"/>
            </g>
            <g stroke="#abcac8" strokeWidth=".4" opacity=".15"><path d="M0 50H300M0 100H300M0 150H300M0 200H300M0 250H300M50 0V300M100 0V300M150 0V300M200 0V300M250 0V300"/></g>
          </pattern>
        </defs>
        <rect width="600" height="300" fill="url(#mh-launch-worldmap)"/>
      </svg>
      <div className="mh-planet-shade" aria-hidden="true"/>
    </FinanceInteractivePlanet>
    <div className="mh-planet-atmosphere" aria-hidden="true"/>
    <svg className="mh-planet-orbits" viewBox="0 0 300 300" focusable="false" aria-hidden="true">
      <g transform="rotate(-24 150 150)" fill="none">
        <path d="M12 150A138 48 0 0 0 288 150" stroke="#624d34" strokeWidth="6"/>
        <path d="M12 150A138 48 0 0 0 288 150" stroke="#bf9c65" strokeWidth="3"/>
        <path d="M5 150A145 53 0 0 0 295 150" stroke="#d5b47b" strokeWidth=".8"/>
        <path d="M18 150A132 43 0 0 0 282 150" stroke="#e1c48f" strokeWidth=".6" strokeDasharray="2 5"/>
        <g fill="#a88a58" stroke="#e0c28f" strokeWidth=".6">
          <rect x="33" y="178" width="13" height="5" rx="1" transform="rotate(16 33 178)"/>
          <rect x="143" y="195" width="14" height="6" rx="1"/>
          <rect x="252" y="177" width="13" height="5" rx="1" transform="rotate(-16 252 177)"/>
        </g>
      </g>
      <g className="mh-planet-satellite"><circle cx="150" cy="36" r="4" fill="#a5b8b6" stroke="#ead0a1" strokeWidth=".8"/><circle cx="150" cy="36" r="8" fill="none" stroke="#a58c60" strokeWidth=".6"/></g>
      <g className="mh-planet-satellite mh-planet-satellite--outer"><circle cx="150" cy="8" r="2" fill="#c7e2e3"/><path d="M146 8h8M150 4v8" stroke="#b7dce3" strokeWidth=".5"/></g>
    </svg>
  </div>;
}

export default function FinanceCosmicLoadingScreen({phase="auth",status="",progress="",onRetry,onSignOut,isTestEnvironment=false}){
  const {language}=useFinanceLanguage(),zh=language==="zh";
  const t=(cn,en)=>zh?cn:en;
  const failure=phase==="waiting"&&/^Cloud sync failed:/i.test(status);
  const waiting=phase==="waiting";
  return <main className="mh-planet-launch" data-paused={failure?"true":"false"} aria-busy={!waiting}>
    <div className="mh-planet-stars" aria-hidden="true">{STARS.map((s,i)=><i key={i} style={{left:s.left,top:s.top,width:s.size,height:s.size,opacity:s.opacity}}/>)}</div>
    <div className="mh-planet-frame" aria-hidden="true"><i/><i/><i/><i/></div>
    <header className="mh-planet-brand" data-i18n-ignore>MH FINANCE<small>PERSONAL UNIVERSE</small></header>
    {isTestEnvironment&&<p className="mh-planet-test">{t("测试环境 · 仅限虚构记录","TEST MODE · Fictional records only")}</p>}
    <OrbitalArt paused={failure} zh={zh}/>
    <section className="mh-planet-copy" role="status" aria-live="polite">
      <h1 data-i18n-ignore>{failure?t("连接中断","CONNECTION INTERRUPTED"):waiting?t("等待安全验证","AWAITING VERIFICATION"):t("正在进入你的财务宇宙","ENTERING YOUR UNIVERSE")}</h1>
      <p data-i18n-ignore>{failure?t("云端验证未完成，请重试。","Cloud verification failed. Please retry."):phase==="auth"?t("正在确认登录身份","Checking your session"):waiting?t("尚未完成账本验证","Ledger not yet verified"):t("正在安全同步账本","Verifying your financial records securely")}</p>
      <div className="mh-planet-state" data-i18n-ignore><i/>{failure?t("尚未验证","SYNC NOT VERIFIED"):t("安全云端连接","SECURE CLOUD SYNC")}</div>
    </section>
    {(onRetry||onSignOut)&&<div className="mh-planet-actions">
      {onRetry&&<button type="button" onClick={onRetry}>{t("重新加载","Retry loading")}</button>}
      {onSignOut&&<button type="button" onClick={onSignOut}>{t("退出登录","Sign out")}</button>}
    </div>}
    {(status||progress)&&<details className="mh-planet-diagnostics" open={failure||undefined}>
      <summary>{t("同步详情","Sync details")}</summary>
      {status&&<p>{status}</p>}{progress&&<p data-i18n-ignore>{progress}</p>}
    </details>}
  </main>;
}

import React,{useEffect,useMemo,useRef,useState} from "react";
import FinanceActivitySplitHistory from "./FinanceActivitySplitHistory.jsx";
import {downloadActivityWorkbook} from "./financeActivityExcel.js";
import FinanceOverlay from "./FinanceOverlay.jsx";
import {activitySummary,activityRecords,activeActivity,visibleActivities,canRestoreActivity,activityRecoveryDeadline} from "./financeActivity.js";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";

const money=n=>new Intl.NumberFormat("en-MY",{style:"currency",currency:"MYR"}).format(n);
const input="w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const button="min-h-12 min-w-16 touch-manipulation rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold active:scale-[.98] disabled:opacity-40";
export default function FinanceActivityPanel({
  activities=[],links=[],records=[],personalRecords=records,personalLinks=links,splitEntries=[],splitEnabled=false,splitSafetyEnabled=false,splitBusy=false,splitMethods=[],splitCategories=[],onSaveSplit,onCreate,onUpdate,onLink,onUnlink,onTrash,
  disabled=false,dockButton=false,
  activityOpenRequest=0,openSplitRequest=null,onOpenSplitHandled=()=>{},activityStatusTriggerRef=null,onActivityOpenRequestHandled=()=>{},
}){
  const {language}=useFinanceLanguage(),zh=language==="zh",t=(a,b)=>zh?a:b;
  const [open,setOpen]=useState(false),[selectedId,setSelectedId]=useState("");
  const [title,setTitle]=useState(""),[budget,setBudget]=useState("");
  const [editing,setEditing]=useState(false),[draftTitle,setDraftTitle]=useState(""),[draftBudget,setDraftBudget]=useState("");
  const [search,setSearch]=useState(""),[recordId,setRecordId]=useState("");
  const [busy,setBusy]=useState(false),[busyAction,setBusyAction]=useState(""),[error,setError]=useState(""),[success,setSuccess]=useState("");
  const pendingRef=useRef(false);
  const triggerRef=useRef(null);
  const returnFocusRef=useRef(null);
  // Open the SAME Activity Mode panel from the active-activity banner.
  // The banner is a launcher only; the existing pause/resume/save logic stays here.
  useEffect(()=>{
    if(!activityOpenRequest||disabled)return;
    returnFocusRef.current=activityStatusTriggerRef?.current||triggerRef.current;
    if(openSplitRequest?.activityId)setSelectedId(openSplitRequest.activityId);
    setOpen(true);
    onActivityOpenRequestHandled();
  },[activityOpenRequest,disabled,openSplitRequest?.activityId]);
  const active=activeActivity(activities);
  const visible=visibleActivities(activities);
  const selected=visible.find(a=>a.id===selectedId)||active||visible[0]||null;
  const trash=activities.filter(a=>a.deletedAt);
  const summary=useMemo(()=>{
    if(!selected)return null;
    try{return activitySummary(selected,personalRecords,personalLinks);}
    catch(e){return {error:e.message};}
  },[selected,personalRecords,personalLinks]);
  const eligible=useMemo(()=>{
    const term=search.trim().toLocaleLowerCase();
    return records.filter(r=>r.type==="expense"&&!r.deleted_at &&
      !links.some(l=>l.recordId===String(r.id)&&!l.removedAt) &&
      (!term||[r.date,r.category,r.method,r.note,r.amount].some(v=>String(v||"").toLocaleLowerCase().includes(term))));
  },[records,links,search]);
  const run=async (action,fn)=>{
    if(pendingRef.current||disabled)return;
    pendingRef.current=true;
    setBusy(true);setBusyAction(action);setError("");setSuccess("");
    try{await fn();setSuccess(t("已安全保存到云端。","Saved to cloud."));}
    catch(e){setError(e.message||String(e));}
    finally{pendingRef.current=false;setBusy(false);setBusyAction("");}
  };
  const create=()=>run("create",async()=>{
    const created=await onCreate({title,budget});
    if(!created)throw Error(t("未确认保存，请刷新云端再重试。","Save not confirmed. Reload cloud first."));
    setTitle("");setBudget("");setSelectedId(created.id);
  });
  const trashActivity=(a,remove)=>{
    if(!window.confirm(remove?t("删除整个活动？所有消费、分账和还款原样保留，30 天内可恢复；活动暂时不能编辑。","Remove this Activity? All expenses, splits and repayments stay unchanged. Restore within 30 days; archived contents are read-only."):t("恢复活动及全部原始记录？","Restore this Activity with all original records?")))return;
    return run(remove?"trash":"restore",async()=>{
    const saved=await onTrash(a,remove);if(!saved)throw Error(t("操作未确认，请刷新。","Change unconfirmed; refresh."));
    setSelectedId(remove?"":saved.id);setEditing(false);
    });
  };
  const status=next=>{
    if(!selected||pendingRef.current||disabled)return;
    if(next==="finished"&&!window.confirm(t("结束后不会再自动关联新支出。结束的活动保留全部历史。确认结束？",
      "End this Activity? Its history stays, but no future Expenses are automatically linked.")))return;
    return run(next,async()=>{
      if(!await onUpdate(selected,{status:next}))
        throw Error(t("活动状态未保存，请先刷新。","Activity state was not saved. Refresh first."));
    });
  };
  const updateDetails=()=>run("edit",async()=>{
    if(!await onUpdate(selected,{title:draftTitle,budget:draftBudget}))
      throw Error(t("活动修改未保存，请刷新重试。","Activity edits were not saved."));
    setEditing(false);
  });
  const attach=()=>run("link",async()=>{
    if(!selected||!recordId)throw Error(t("请选择一笔 Expense。","Choose an Expense."));
    if(!await onLink(recordId,selected.id))
      throw Error(t("关联未确认，请刷新记录后重试。","Link not confirmed; refresh first."));
    setRecordId("");
  });
  const detach=link=>run("unlink",async()=>{
    if(!window.confirm(t("只移除活动关联，不删除原本的 Expense。确认？",
      "Remove only the Activity tag? The original Expense will remain.")))return;
    if(!await onUnlink(link))throw Error(t("解除关联未确认，请刷新后重试。","Unlink not confirmed; refresh."));
  });
  const linked=selected?activityRecords(personalRecords,personalLinks,selected.id):[];
  const exportActivity=()=>{
    if(!selected||disabled||busy||splitBusy||pendingRef.current)return;
    setError("");setSuccess("");
    try{
      const result=downloadActivityWorkbook({activity:selected,records,links,splitEntries,language});
      setSuccess(t("活动 Excel 已核对并导出：","Activity Excel verified and exported: ")+result.sheets+t(" 个工作表。"," worksheets."));
    }catch(e){setError(t("活动导出失败：","Activity export failed: ")+(e.message||String(e)));}
  };
  return <>
    <button type="button" disabled={disabled} ref={triggerRef} aria-haspopup="dialog"
      aria-expanded={open} onClick={()=>{returnFocusRef.current=triggerRef.current;setOpen(true);}}
      className={dockButton?"mh-insights-dock__button":"min-h-10 rounded-xl border px-3 py-2 text-sm font-semibold"}>
      <span className={dockButton?"mh-insights-dock__label":""}>{t("旅行／活动记账","Activity Mode")}{active?" ●":""}</span>
      <span className={dockButton?"mh-insights-dock__icon":""} aria-hidden="true">🎒</span>
    </button>
    <FinanceOverlay open={open} onClose={()=>{if(!busy)setOpen(false);}}
      title={t("旅行／活动记账","Travel & Activity Mode")} triggerRef={returnFocusRef} widthClass="max-w-5xl">
      
      {busyAction&&<p role="status" aria-live="polite" className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800">
        ⏳ {({create:t("正在新建活动…","Creating Activity…"),active:t("正在继续活动…","Resuming Activity…"),
          paused:t("正在暂停活动…","Pausing Activity…"),finished:t("正在结束活动…","Finishing Activity…"),trash:t("正在移入回收站…","Moving to recycle bin…"),restore:t("正在恢复活动…","Restoring Activity…"),
          edit:t("正在保存修改…","Saving changes…"),link:t("正在关联记录…","Linking Expense…"),
          unlink:t("正在取消关联…","Unlinking Expense…")})[busyAction]}
      </p>}
      {error&&<p role="alert" className="mt-2 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {success&&<p role="status" className="mt-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{success}</p>}
      <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <section className="rounded-xl border border-slate-200 p-3">
          <h3 className="font-bold">{t("新建活动","Start an Activity")}</h3>
          <label className="mt-2 block text-xs">{t("活动名称","Name")}
            <input className={"mt-1 "+input} maxLength={90} value={title}
              onChange={e=>setTitle(e.target.value)} placeholder={t("例如：成都旅行","E.g. Chengdu trip")}/>
          </label>
          <label className="mt-2 block text-xs">{t("活动预算（RM，可选）","Budget (RM, optional)")}
            <input className={"mt-1 "+input} inputMode="decimal" value={budget}
              onChange={e=>setBudget(e.target.value)}/>
          </label>
          <button type="button" onClick={create} disabled={busy||disabled||!!active||!title.trim()}
            className="mt-3 min-h-10 w-full rounded-xl bg-slate-900 px-3 py-2 text-sm font-bold text-white disabled:opacity-40">
            {t("＋ 开始活动","＋ Start Activity")}
          </button>
          {active&&<p className="mt-2 text-xs text-amber-800">
            {t("目前已有一个进行中的活动。请先暂停它，才能开启另一个活动。",
              "An Activity is currently active. Pause it before starting another.")}
          </p>}
          <h3 className="mt-4 text-sm font-bold">{t("我的活动","My Activities")}</h3>
          <div className="mt-2 max-h-56 space-y-1 overflow-y-auto">
            {visible.slice().sort((a,b)=>b.startedOn.localeCompare(a.startedOn)).map(a=>
              <button key={a.id} type="button" disabled={busy} onClick={()=>{setSelectedId(a.id);setEditing(false);}}
                className={"w-full rounded-lg border px-3 py-2 text-left text-sm "+
                  (selected?.id===a.id?"border-teal-500 bg-teal-50":"border-slate-200")}>
                <span className="block break-words font-semibold" data-i18n-ignore>{a.title}</span>
                <span className="text-xs text-slate-500">{a.startedOn} · {a.status==="active"?t("进行中","Active"):
                  a.status==="paused"?t("已暂停","Paused"):t("已结束","Finished")}</span>
              </button>)}
            {!visible.length&&<p className="text-xs text-slate-500">{t("尚无活动。","No activities yet.")}</p>}
          </div>
          {splitEnabled&&<details className="mt-4 rounded-xl border p-3"><summary className="cursor-pointer text-sm font-bold">{t("活动回收站","Activity recycle bin")} ({trash.filter(a=>canRestoreActivity(a)).length})</summary><p className="mt-2 text-xs">{t("30 天内可恢复；财务记录不会被清除。","Restore within 30 days. Financial records are never erased.")}</p>{trash.map(a=><div key={a.id} className="mt-2 rounded-lg border p-2 text-xs"><b data-i18n-ignore>{a.title}</b><p>{canRestoreActivity(a)?t("恢复期限：","Restore until: ")+new Date(activityRecoveryDeadline(a)).toLocaleString("en-MY",{timeZone:"Asia/Kuala_Lumpur"}):t("恢复期限已过，原始资料仍保留","Recovery expired; original data retained")}</p><button type="button" disabled={busy||disabled||splitBusy||!canRestoreActivity(a)} className={button} onClick={()=>trashActivity(a,false)}>{t("恢复活动","Restore Activity")}</button></div>)}</details>}
        </section>
        <section className="min-w-0 space-y-3">
          {selected&&summary&&!summary.error?<div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h3 className="break-words text-base font-bold" data-i18n-ignore>🎒 {selected.title}</h3>
                <p className="text-xs text-slate-500">{selected.startedOn}{selected.endedOn?" — "+selected.endedOn:""} · {selected.status}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {selected.status==="active"&&<button disabled={busy} type="button" onClick={()=>status("paused")} className={button}>{busyAction==="paused"?t("暂停中…","Pausing…"):t("暂停","Pause")}</button>}
                {selected.status==="paused"&&<button disabled={busy||!!active} type="button" onClick={()=>status("active")} className={button}>{busyAction==="active"?t("继续中…","Resuming…"):t("继续","Resume")}</button>}
                <button type="button" disabled={busy||disabled||splitBusy} onClick={exportActivity} className={button}>{t("导出此活动 Excel","Export Activity Excel")}</button>
                {!splitEnabled&&selected.status!=="finished"&&<button disabled={busy} type="button" onClick={()=>status("finished")} className={button}>{busyAction==="finished"?t("结束中…","Finishing…"):t("结束","Finish")}</button>}
                {splitEnabled&&<button type="button" disabled={busy||disabled||splitBusy} onClick={()=>trashActivity(selected,true)} className={button+" text-red-700"}>{t("删除活动","Delete Activity")}</button>}
                <button type="button" disabled={busy} onClick={()=>{
                  setDraftTitle(selected.title);setDraftBudget(selected.budget===null?"":String(selected.budget));
                  setEditing(v=>!v);
                }} className={button}>{t("编辑","Edit")}</button>
              </div>
            </div>
            {editing&&<div className="grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
              <label className="text-xs">{t("名称","Name")}<input value={draftTitle} className={"mt-1 "+input} maxLength={90} onChange={e=>setDraftTitle(e.target.value)}/></label>
              <label className="text-xs">{t("预算 RM","Budget RM")}<input value={draftBudget} className={"mt-1 "+input} onChange={e=>setDraftBudget(e.target.value)}/></label>
              <button type="button" disabled={busy} onClick={updateDetails} className="min-h-10 rounded-xl bg-teal-700 px-3 text-sm font-bold text-white">{t("保存修改","Save Changes")}</button>
            </div>}
            <div className="grid gap-2 sm:grid-cols-3">
              {[[t("总支出","Total spent"),money(summary.total)],
                [t("关联笔数","Expenses"),String(summary.count)],
                [t("日均花费","Daily average"),money(summary.average)]].map(([k,v])=>
                <div key={k} className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{k}</p><b className="mt-1 block break-words text-lg">{v}</b></div>)}
            </div>
            {summary.budget&&<div className="rounded-xl bg-slate-50 p-3 text-xs">
              <div className="flex justify-between gap-2"><b>{t("活动预算进度","Budget progress")}</b><b>{summary.budget.percent}%</b></div>
              <div className="mt-2 h-2 rounded-full bg-slate-200"><div className={"h-full rounded-full "+(summary.budget.percent>=100?"bg-red-600":"bg-teal-600")}
                style={{width:Math.min(100,summary.budget.percent)+"%"}}/></div>
              <p className="mt-2">{t("预算","Budget")}：{money(summary.budget.limit)} · {t("剩余","Remaining")}：{money(summary.budget.remaining)}</p>
            </div>}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border p-3"><h4 className="text-sm font-bold">{t("消费分类","Categories")}</h4>
                {summary.categories.map(c=><p key={c.name} className="mt-2 flex justify-between gap-2 text-xs"><span data-i18n-ignore>{c.name}</span><b>{money(c.value)}</b></p>)}
                {!summary.categories.length&&<p className="text-xs text-slate-500">{t("暂无支出","No expenses")}</p>}
              </div>
              <div className="rounded-xl border p-3"><h4 className="text-sm font-bold">{t("每日支出","Daily spending")}</h4>
                <div className="max-h-36 overflow-auto">
                  {summary.daily.map(d=><p key={d.date} className="mt-2 flex justify-between gap-2 text-xs"><span>{d.date}</span><b>{money(d.expense)}</b></p>)}
                  {!summary.daily.length&&<p className="text-xs text-slate-500">{t("暂无支出","No expenses")}</p>}
                </div>
              </div>
            </div>
            {splitEnabled&&<FinanceActivitySplitHistory key={selected.id} activity={selected} entries={splitEntries} methods={splitMethods} categories={splitCategories} openSplitRequest={openSplitRequest} onOpenSplitHandled={onOpenSplitHandled} onSave={onSaveSplit} safetyEnabled={splitSafetyEnabled} disabled={busy||disabled||splitBusy}/>}
            <details className="rounded-xl border p-3">
              <summary className="cursor-pointer text-sm font-bold">{t("活动支出记录","Activity Expenses")} ({linked.length})</summary>
              <div className="mt-3 max-h-52 space-y-1 overflow-y-auto">
                {linked.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(r=>{
                  const l=links.find(x=>x.recordId===String(r.id)&&!x.removedAt);
                  return <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-2 text-xs">
                    <span className="min-w-0 break-words">{r.date} · <span data-i18n-ignore>{r.category} / {r.note}</span> · <b>{money(r.amount)}</b></span>
                    {r.source==="activity-split"&&<span className="font-semibold">{t("分账 · 我的份额","Split · My share")}</span>}
                    {r.source!=="activity-split"&&l&&<button disabled={busy} type="button" onClick={()=>detach(l)} className={button}>{t("取消关联","Unlink")}</button>}
                  </div>;
                })}
              </div>
            </details>
            <div className="rounded-xl border p-3">
              <h4 className="text-sm font-bold">{t("手动关联历史 Expense","Link a Past Expense")}</h4>
              
              <input className={"mt-2 "+input} placeholder={t("搜索日期、分类、备注或金额","Search date, category, note or RM")}
                value={search} onChange={e=>setSearch(e.target.value)}/>
              <select className={"mt-2 "+input} value={recordId} onChange={e=>setRecordId(e.target.value)}>
                <option value="">{t("选择尚未关联的 Expense","Choose an unlinked Expense")} ({eligible.length})</option>
                {eligible.slice(0,120).map(r=><option key={r.id} value={String(r.id)}>
                  {r.date} · {r.category} · {money(r.amount)} · {String(r.note||"").slice(0,24)}
                </option>)}
              </select>
              {eligible.length>120&&<p className="mt-1 text-xs text-slate-500">{t("结果过多，请使用搜索定位记录。","Too many results; use search to locate a record.")}</p>}
              <button disabled={busy||disabled||!recordId} type="button" onClick={attach} className="mt-2 min-h-10 rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{t("关联所选 Expense","Link Expense")}</button>
            </div>
          </div>:<div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
            {summary?.error||t("请选择或创建一个活动。","Choose or create an Activity.")}
          </div>}
        </section>
      </div>
    </FinanceOverlay>
  </>;
}

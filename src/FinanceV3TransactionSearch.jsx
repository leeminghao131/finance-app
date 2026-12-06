import React,{useMemo,useState,useRef} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {builtInFinanceCategory} from "./financeLanguage.js";
import {v3SearchTransactions} from "./financeV3Analytics.js";
import {buildV3SettingsOperation} from "./financeV3SettingsService.js";
import {validateSavedFilters} from "./financeStage1Analytics.js";
import {v3Money} from "./financeV3Reports.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const btn="min-h-11 rounded-xl border px-3 py-2 font-semibold disabled:opacity-40";
export default function FinanceV3TransactionSearch({ctx,first,last,onSelect,onRangeChange,onSettingsSubmit,settingsDisabled=true}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [query,setQuery]=useState(""),[sourceType,setSource]=useState("all"),[type,setType]=useState("all"),[method,setMethod]=useState([]),[category,setCategory]=useState([]),[activity,setActivity]=useState("all"),[min,setMin]=useState(""),[max,setMax]=useState(""),[sort,setSort]=useState("newest"),[page,setPage]=useState(0);
 const PAGE=50;
 const [filterName,setFilterName]=useState(""),[saveBusy,setSaveBusy]=useState(false),[saveMessage,setSaveMessage]=useState("");
 const pending=useRef(null),saved=validateSavedFilters(ctx.snapshot.legacy.settingsRow?.saved_filters??[]);
 const canSave=!!onSettingsSubmit&&!settingsDisabled&&ctx.snapshot.settingsAuthority===1;
 function applySaved(id){const f=saved.find(r=>r.id===id)?.filters;if(!f)return;setQuery(f.keyword);setType(f.type);setMethod(f.methods);setCategory(f.categories);setMin(f.min);setMax(f.max);setSort(f.sort);setSource("all");setActivity("all");setPage(0);onRangeChange?.(f.from||"1900-01-01",f.to&&f.to<ctx.model.asOfDate?f.to:ctx.model.asOfDate);}
 async function saveFilters(removeId=null){if(!canSave||saveBusy)return;setSaveBusy(true);setSaveMessage("");try{const value=removeId?saved.filter(r=>r.id!==removeId):[...saved,{id:crypto.randomUUID(),name:filterName,filters:{from:first,to:last,type,methods:method,categories:category,min,max,keyword:query,sort}}];const p=pending.current??buildV3SettingsOperation({snapshot:ctx.snapshot,kind:"filters.saved",operationId:crypto.randomUUID(),value});pending.current=p;const r=await onSettingsSubmit(p);pending.current=null;setFilterName("");setSaveMessage(r?.status==="pending"?t("等待同步","Awaiting sync"):t("已保存","Saved"));}catch(e){setSaveMessage(e.message);}finally{setSaveBusy(false);}}
 const results=useMemo(()=>{
  try{return {rows:v3SearchTransactions(ctx,{from:first,to:last,keyword:query,sourceType,type,methods:method,categories:category,activityId:activity==="all"?undefined:activity==="ordinary"?null:activity,min,max,sort})};}
  catch(e){return {error:e.message,rows:[]};}
 },[ctx,first,last,query,sourceType,type,method,category,activity,min,max,sort]);
 const methods=[...new Set([...ctx.model.accounts.map(a=>a.method),...ctx.model.wallet.wallets.map(w=>w.currency+" CASH"),...method])],categories=[...new Set([...ctx.model.personalEntries.map(r=>r.category),...ctx.model.splitTransactions.map(r=>r.category),...category])];
 const pages=Math.max(1,Math.ceil(results.rows.length/PAGE)),current=Math.min(page,pages-1);
 function edit(set,v){set(v);setPage(0);}
 return <div className="space-y-3 rounded-2xl border bg-white p-4">
 <h3 className="font-bold">{t("统一交易查询","Unified transaction search")}</h3><p className="text-xs text-slate-600">{t("按个人金额筛选；付款方式指本人实际使用的账户。零个人消费的分账仍可查询。","Amounts filter personal shares; method filters the owner's actual payment accounts. Zero-share splits remain searchable.")}</p>
 <input className={input} aria-label={t("搜索","Search")} maxLength={160} placeholder={t("日期、分类、备注、联系人或活动","Date, category, note, contact or Activity")} value={query} onChange={e=>edit(setQuery,e.target.value)}/>
 <div className="grid gap-2 sm:grid-cols-3">
 <label>{t("来源","Source")}<select className={input} value={sourceType} onChange={e=>edit(setSource,e.target.value)}><option value="all">{t("全部","All")}</option><option value="record">{t("普通","Ordinary")}</option><option value="split">{t("分账","Split")}</option><option value="refund">{t("退款","Refund")}</option><option value="settlement-adjustment">{t("结算调整","Settlement adjustment")}</option><option value="wallet">{t("外币现金消费","Foreign cash expense")}</option><option value="fx-confirmation">{t("外币成本确认","FX confirmation")}</option></select></label>
 <label>{t("收支","Type")}<select className={input} value={type} onChange={e=>edit(setType,e.target.value)}><option value="all">{t("全部","All")}</option><option value="income">{t("收入","Income")}</option><option value="expense">{t("支出","Expense")}</option></select></label>
 <label>{t("分类","Category")}<select className={input} multiple value={category} onChange={e=>edit(setCategory,Array.from(e.target.selectedOptions,o=>o.value))}>{categories.map(c=><option value={c} key={c}>{builtInFinanceCategory(c,language)}</option>)}</select></label>
 <label>{t("账户","Account")}<select className={input} multiple value={method} onChange={e=>edit(setMethod,Array.from(e.target.selectedOptions,o=>o.value))}>{methods.map(m=><option key={m} value={m}>{m}</option>)}</select></label>
 <label>{t("活动","Activity")}<select className={input} value={activity} onChange={e=>edit(setActivity,e.target.value)}><option value="all">{t("全部","All")}</option><option value="ordinary">{t("无关联","Unassociated")}</option>{ctx.snapshot.legacy.activities.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select></label>
 <label>{t("排序","Sort")}<select className={input} value={sort} onChange={e=>edit(setSort,e.target.value)}>{[["newest",t("最新","Newest")],["oldest",t("最早","Oldest")],["amountHigh",t("金额高至低","Amount high to low")],["amountLow",t("金额低至高","Amount low to high")]].map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
 <label>{t("最低个人金额","Min personal amount")}<input className={input} inputMode="decimal" value={min} onChange={e=>edit(setMin,e.target.value)}/></label>
 <label>{t("最高个人金额","Max personal amount")}<input className={input} inputMode="decimal" value={max} onChange={e=>edit(setMax,e.target.value)}/></label>
 </div>
 <section className="rounded-xl border p-3 space-y-2"><b>{t("保存筛选条件","Saved filters")}</b><p className="text-xs">{t("保存日期、收支、分类、账户、金额、关键词和排序；来源及活动筛选不保存。分类和账户可多选，无选择代表全部。","Saves dates, type, categories, accounts, amount, keyword and sorting; source and Activity are not saved. Multiple selections allowed; no selection means all.")}</p>{saved.map(r=><div key={r.id} className="flex flex-wrap gap-2"><button type="button" className={btn} onClick={()=>applySaved(r.id)} data-i18n-ignore>{r.name}</button><button type="button" className={btn} disabled={!canSave||saveBusy||!!pending.current} onClick={()=>{if(window.confirm(t("移除此筛选？","Remove saved filter?")))saveFilters(r.id);}}>{t("移除","Remove")}</button></div>)}<div className="flex gap-2"><input className={input} maxLength={60} placeholder={t("筛选名称","Filter name")} value={filterName} disabled={!!pending.current} onChange={e=>setFilterName(e.target.value)}/><button type="button" className={btn} disabled={!canSave||saveBusy||(!pending.current&&(!filterName.trim()||saved.length>=20))} onClick={()=>saveFilters()}>{pending.current?t("重试","Retry"):t("保存","Save")}</button></div>{saveMessage&&<p role="status">{saveMessage}</p>}</section>
 {results.error?<p role="alert" className="text-sm text-red-800">{results.error}</p>:<>
 <p className="text-xs">{results.rows.length} {t("笔交易","transactions")} · {current+1}/{pages}</p>
 {results.rows.slice(current*PAGE,(current+1)*PAGE).map(r=><div className="rounded-xl border p-3" key={r.key}>
 <div className="flex flex-wrap justify-between gap-2"><b>{builtInFinanceCategory(r.category,language)} · {r.date}</b><b>{r.kind==="income"?"+":"−"} {v3Money(r.personalMinor)}</b></div>
 <p className="text-xs">{r.sourceType==="wallet"?t("外币现金消费","Foreign cash expense"):r.sourceType==="fx-confirmation"?t("外币成本确认","FX confirmation"):r.sourceType==="settlement-adjustment"?t("结算调整","Settlement adjustment"):r.sourceType==="refund"?t("商家退款","Merchant refund"):r.sourceType==="split"?t("分账","Split"):t("普通","Ordinary")} · {r.methods.join(", ")||t("无本人付款账户","No owner payment account")}</p>
 {["split","refund"].includes(r.sourceType)&&<p className="text-xs">{t("本人商家付款","Owner merchant payment")} {v3Money(r.merchantMinor)} · {t("总账单","Bill")} {v3Money(r.billMinor)}</p>}
 {r.note&&<p data-i18n-ignore className="break-words text-sm">{r.note}</p>}
 {onSelect&&<button type="button" className={btn} onClick={()=>onSelect(r)}>{t("查看详情","View details")}</button>}
 </div>)}
 <div className="flex justify-between"><button type="button" className={btn} disabled={current===0} onClick={()=>setPage(current-1)}>{t("上一页","Previous")}</button><button type="button" className={btn} disabled={current===pages-1} onClick={()=>setPage(current+1)}>{t("下一页","Next")}</button></div>
 </>}
 </div>;
}

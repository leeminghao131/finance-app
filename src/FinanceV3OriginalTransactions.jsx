// TEST-only original-entity editor. All writes use frozen encrypted commands;
// no direct Supabase table writes and no synthetic legacy IDs.
import React,{useEffect,useMemo,useRef,useState} from "react";
import {useFinanceLanguage,localizedFinanceConfirm} from "./FinanceLanguageLayer.jsx";
import {builtInFinanceCategory} from "./financeLanguage.js";
import {buildV3LegacyOperation} from "./financeV3LegacyService.js";
import {parseV3DraftMinor,draftMinorText} from "./financeV3SplitDraft.js";
import {v3Money} from "./financeV3Reports.js";
import {cents} from "./financeStage1Analytics.js";
import FinanceOverlay from "./FinanceOverlay.jsx";
import FinanceCalculatorKeypad from "./FinanceCalculatorKeypad.jsx";
import FinanceCurrencyInput from "./FinanceCurrencyInput.jsx";
import {makeFxSnapshot} from "./financeFx.js";
import {nextCalculatorText} from "./financeCalculatorKeypad.js";
import {calculateV3Entry} from "./financeV3LegacyParity.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-40";
const baseMethods=["TNG","CASH","BANK","GRAB PAY"],baseExpense=["饮食","教育","住房","日用","交通","娱乐","运动","医疗","美容"],baseIncome=["Salary","Allowance","Part-time","Gift","Others"];
const strings=v=>Array.isArray(v)?v.filter(s=>typeof s==="string"&&s.trim()===s&&s.length):[];
const unique=(...items)=>[...new Set(items.flat().filter(Boolean))];
export function OriginalEditor({opening,onSubmit,onClose,disabled,requestedType,fxEnabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const {snapshot,source,action,row}=opening,options=snapshot.legacy.settingsRow?.custom_options??{};
 const initialType=row?.type??opening.initialType??"expense";
 const categoriesFor=type=>type==="income"?unique(baseIncome,strings(options.incomeCategories)):unique(baseExpense,strings(options.expenseCategories));
 const methodsFor=type=>unique(baseMethods,strings(type==="income"?options.incomeMethods:options.expenseMethods));
 const accountMethods=unique(baseMethods,strings(options.incomeMethods),strings(options.expenseMethods));
 const [draft,setDraft]=useState(()=>({type:initialType,category:row?.category??categoriesFor(initialType)[0],method:row?.method??baseMethods[0],amount:row?(row.amount).toFixed(2):"",date:row?.date??snapshot.asOfDate,note:row?.note??"",fromMethod:row?.fromMethod??"BANK",toMethod:row?.toMethod??"TNG",...(opening.prefill??{})}));
 const [fxCurrency,setFxCurrency]=useState(row?.fx_currency??"MYR"),[fxForeign,setFxForeign]=useState(row?.fx_amount??""),[fxQuote,setFxQuote]=useState(null);
 const [amountMode,setAmountMode]=useState("rm"),[association,setAssociation]=useState(action==="relink"?"":"auto"),[activity,setActivity]=useState("");
 const [preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const pending=useRef(null),locked=disabled||busy||!!pending.current;
 const calcTrigger=useRef(null),[calcOpen,setCalcOpen]=useState(false),[expression,setExpression]=useState(""),[calcResult,setCalcResult]=useState(null),[calcError,setCalcError]=useState("");
 function calculate(fill=false){try{const n=calculateV3Entry(expression);setCalcResult(n/100);setCalcError("");if(fill&&!locked){patch({amount:amountMode==="cents"?String(n):draftMinorText(n)});setCalcOpen(false);}}catch(e){setCalcError(t("计算式无效","Invalid calculation"));}}
 useEffect(()=>{if(!requestedType||source!=="record"||action!=="create"||pending.current||busy)return;setDraft(d=>d.type===requestedType?d:{...d,type:requestedType,category:categoriesFor(requestedType)[0],method:methodsFor(requestedType)[0]});setPreview(null);setError("");},[requestedType]);
 function clearFxPreview(){setPreview(null);setError("");}
 const kind=source+"."+action,financialEdit=action==="create"||action==="edit";
 function patch(p){if(locked)return;setDraft(d=>({...d,...p}));setPreview(null);setError("");}
 function switchMode(next){
  if(locked||amountMode===next)return;
  try{
   const n=draft.amount===""?null:parseV3DraftMinor(draft.amount,{digits:amountMode==="cents"?0:2});
   patch({amount:n===null?"":next==="cents"?String(n):draftMinorText(n)});
   setAmountMode(next);
  }catch(e){setError(e.message);}
 }
 function prepare(){
  if(locked)return;
  try{
   if(financialEdit&&fxCurrency!=="MYR"&&!fxEnabled)throw Error(t("外币交易需要联网并启用已核对的 TEST 外币协议。","Foreign transactions require online verified TEST FX support."));
   const fxSnapshot=financialEdit&&fxCurrency!=="MYR"?makeFxSnapshot({currency:fxCurrency,foreignAmount:fxForeign,quote:fxQuote,recordDate:draft.date}):null;
   const command=buildV3LegacyOperation({snapshot,kind,operationId:crypto.randomUUID(),entityId:row?String(row.id):null,draft,amountMode,activitySelection:{mode:association,activityId:activity},fxSnapshot});
   setPreview(command);setError("");
  }catch(e){setError(e.message||String(e));setPreview(null);}
 }
 async function confirm(){
  if(!preview||disabled||busy||!onSubmit)return;
  if(preview.value?.fx&&!fxEnabled){setError(t("外币写入尚未启用或已离线，请联网后重试原操作。","FX write unavailable or offline. Reconnect to retry the exact operation."));return;}
  pending.current=pending.current??preview;setBusy(true);setError("");
  try{
   const result=await onSubmit(pending.current);pending.current=null;setPreview(null);
   onClose(result?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally, awaiting sync."):t("已保存并核对云端账本。","Saved and verified against cloud ledger."));
  }catch(e){setError(e.message||String(e));}finally{setBusy(false);}
 }
 const categoryChoices=unique(categoriesFor(draft.type),draft.category),methodChoices=unique(methodsFor(draft.type),draft.method);
 const selectedActivity=preview?.activityId?snapshot.legacy.activities.find(a=>a.id===preview.activityId):null;
 const title=source==="record"?t("普通交易","Ordinary transaction"):t("账户转账","Account transfer");
 return <div className="space-y-3 text-slate-900">
 <b>{title} · {action==="create"?t("新增","New"):action==="edit"?t("编辑","Edit"):action==="trash"?t("移入回收站","Move to Recycle Bin"):action==="relink"?t("调整关联活动","Change Activity link"):t("恢复","Restore")}</b>
 {row&&<p className="text-xs">{t("原始 ID","Original ID")} {String(row.id)} · {t("版本","Revision")} {row.version}</p>}
 {!financialEdit?<div className="rounded-xl border p-3"><p>{row.date} · {v3Money(cents(row.amount))}</p><p>{source==="record"?builtInFinanceCategory(row.category,language)+" · "+row.method:row.fromMethod+" → "+row.toMethod}</p><p data-i18n-ignore>{row.note}</p><p className="text-xs">{action==="relink"?t("只调整活动关联，不改金额、日期、币种或原始 ID。","Only the Activity link changes; amount, date, currency and original ID are preserved."):t("只改变软删除状态，不改金额、日期或原始 ID。","Only the soft-deletion state changes; amount, date and original ID are preserved.")}</p></div>:<>
 <fieldset disabled={locked} className="grid gap-2 sm:grid-cols-2">
 {source==="record"?<>
 <label>{t("类型","Type")}<select className={input} value={draft.type} disabled={action==="edit"} onChange={e=>patch({type:e.target.value,category:categoriesFor(e.target.value)[0],method:methodsFor(e.target.value)[0]})}><option value="expense">{t("支出","Expense")}</option><option value="income">{t("收入","Income")}</option></select></label>
 <label>{t("分类","Category")}<select className={input} value={draft.category} onChange={e=>patch({category:e.target.value})}>{categoryChoices.map(c=><option value={c} key={c}>{builtInFinanceCategory(c,language)}</option>)}</select></label>
 <label>{t("账户","Account")}<select className={input} value={draft.method} onChange={e=>patch({method:e.target.value})}>{methodChoices.map(m=><option value={m} key={m}>{m}</option>)}</select></label>
 </>:<>
 <label>{t("转出账户","From account")}<select className={input} value={draft.fromMethod} onChange={e=>patch({fromMethod:e.target.value})}>{unique(accountMethods,draft.fromMethod).map(m=><option value={m} key={m}>{m}</option>)}</select></label>
 <label>{t("转入账户","To account")}<select className={input} value={draft.toMethod} onChange={e=>patch({toMethod:e.target.value})}>{unique(accountMethods,draft.toMethod).map(m=><option value={m} key={m}>{m}</option>)}</select></label>
 </>}
 <label>{t("实际日期","Actual date")}<input type="date" className={input} value={draft.date} onChange={e=>patch({date:e.target.value})}/></label>
 {source==="record"&&(action==="create"||row?.fx_currency)&&<div className="sm:col-span-2 mh-entry-currency">{fxEnabled?<FinanceCurrencyInput date={draft.date} currency={fxCurrency} foreignAmount={fxForeign} quote={fxQuote} originalRecord={row?.fx_currency?row:null} foreignOnly={!!row?.fx_currency} compact disabled={locked} onCurrency={value=>{if(!locked){setFxCurrency(value);setFxQuote(null);setFxForeign("");clearFxPreview();}}} onForeignAmount={value=>{if(!locked){setFxForeign(value);clearFxPreview();}}} onQuote={setFxQuote}/>:<p className="text-xs">{t("外币新增及编辑等待 TEST 服务器验证，暂不允许写入。","Foreign create/edit requires the verified TEST server capability; disabled for now.")}</p>}</div>}
 {fxCurrency==="MYR"&&<div className="sm:col-span-2"><div className="flex gap-2"><button type="button" className={btn+(amountMode==="rm"?" ring-2 ring-blue-500":"")} onClick={()=>switchMode("rm")}>{t("普通 RM","Normal RM")}</button><button type="button" className={btn+(amountMode==="cents"?" ring-2 ring-blue-500":"")} onClick={()=>switchMode("cents")}>{t("Cents 键盘","Cents keypad")}</button></div>
 <label className="block">{amountMode==="rm"?t("金额 RM（100 = RM100.00）","Amount RM (100 = RM100.00)"):t("金额 sen（2455 = RM24.55）","Amount sen (2455 = RM24.55)")}<input className={input} inputMode={amountMode==="rm"?"decimal":"numeric"} value={draft.amount} onChange={e=>patch({amount:e.target.value})}/></label>
 <button type="button" ref={calcTrigger} className={btn} onClick={()=>setCalcOpen(true)} aria-haspopup="dialog">▦ {t("小计算器","Calculator")}</button>
 {amountMode==="cents"&&<div className="grid grid-cols-3 gap-1 mt-2">{["1","2","3","4","5","6","7","8","9","AC","0","⌫"].map(k=><button type="button" key={k} className={btn} onClick={()=>patch({amount:k==="AC"?"":k==="⌫"?draft.amount.slice(0,-1):(draft.amount+k).replace(/^0+(?=\d)/,"")})}>{k}</button>)}</div>}</div>}
 <label className="sm:col-span-2">{t("备注","Note")}<textarea className={input} maxLength={1000} value={draft.note} onChange={e=>patch({note:e.target.value})}/></label>
 {source==="record"&&action==="create"&&draft.type==="expense"&&<label className="sm:col-span-2">{t("Activity 关联","Activity association")}<select className={input} value={association} onChange={e=>{setAssociation(e.target.value);setPreview(null);}}><option value="auto">{t("自动关联进行中的活动","Auto-link active Activity")}</option><option value="exclude">{t("不关联活动","Exclude from Activity")}</option><option value="explicit">{t("指定活动／预付款","Choose Activity / prepayment")}</option></select>{association==="explicit"&&<select className={input} value={activity} onChange={e=>{setActivity(e.target.value);setPreview(null);}}><option value="">{t("请选择","Choose")}</option>{snapshot.legacy.activities.map(a=><option value={a.id} key={a.id}>{a.title} · {a.status}</option>)}</select>}</label>}
 </fieldset>
 {source==="record"&&action==="edit"&&<p className="text-xs">{t("保持原有交易类型及 Activity 关联。外币原始金额与 MYR 换算结果一起保存。","Original type and Activity link are retained. Foreign amount and MYR conversion are saved together.")}</p>}
 </>}
 {action==="relink"&&<fieldset disabled={locked} className="space-y-2"><p>{t("原关联活动","Current Activity")}: <span data-i18n-ignore>{snapshot.legacy.activities.find(a=>a.id===snapshot.legacy.activityLinks.find(l=>l.recordId===String(row.id)&&!l.removedAt)?.activityId)?.title??t("无","None")}</span></p><label>{t("明确选择关联操作","Choose link operation explicitly")}<select className={input} value={association} onChange={e=>{setAssociation(e.target.value);setActivity("");setPreview(null);}}><option value="">{t("请选择","Choose")}</option><option value="explicit">{t("关联／移动到指定活动","Link / move to Activity")}</option><option value="exclude">{t("解除关联","Unlink")}</option></select></label>{association==="explicit"&&<select className={input} value={activity} onChange={e=>{setActivity(e.target.value);setPreview(null);}}><option value="">{t("请选择","Choose")}</option>{snapshot.legacy.activities.map(a=><option value={a.id} key={a.id}>{a.title} · {a.status}</option>)}</select>}</fieldset>}
 <button type="button" className={btn} disabled={locked} onClick={prepare}>{t("核对并预览","Validate and preview")}</button>
 {preview&&<div className="space-y-2 rounded-xl bg-slate-50 p-3"><b>{v3Money(preview.value?.amountMinor??cents(row.amount))}</b><p>{preview.value?.date??row.date} · {t("预期版本","Expected revision")} {preview.expectedVersion}</p>{financialEdit&&preview.value&&<p>{source==="record"?preview.value.category+" · "+preview.value.method:preview.value.fromMethod+" → "+preview.value.toMethod}</p>}{preview.value?.fx&&<p data-i18n-ignore>{preview.value.fx.currency} {preview.value.fx.foreignAmount} · 1 {preview.value.fx.currency} = RM {preview.value.fx.rate} · {preview.value.fx.rateDate}</p>}{preview.activityMode!==null&&<p>{t("关联活动","Activity")}: <span data-i18n-ignore>{selectedActivity?.title??t("无","None")}</span></p>}
 <button type="button" className={btn} disabled={disabled||busy||!onSubmit||!!preview.value?.fx&&!fxEnabled} onClick={confirm}>{pending.current?t("重试原操作","Retry exact operation"):t("确认 TEST 操作","Confirm TEST operation")}</button></div>}
 <FinanceOverlay open={calcOpen} title={t("小计算器","Calculator")} triggerRef={calcTrigger} widthClass="max-w-sm" onClose={()=>setCalcOpen(false)}><FinanceCalculatorKeypad expression={expression} result={calcResult} onKey={key=>{setExpression(v=>nextCalculatorText(v,key));setCalcResult(null);setCalcError("");}} onEquals={()=>calculate()} onFill={()=>calculate(true)} isChinese={language==="zh"}/>{calcError&&<p role="alert">{calcError}</p>}</FinanceOverlay>
 {error&&<p role="alert" className="text-sm text-red-800">{error}</p>}
 </div>;
}
export default function FinanceV3OriginalTransactions({snapshot,onSubmit,disabled=false,createDisabled=disabled,fxEnabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [scope,setScope]=useState("records"),[query,setQuery]=useState(""),[page,setPage]=useState(0),[editor,setEditor]=useState(null),[message,setMessage]=useState("");
 const trigger=useRef(null),PAGE=40;
 const rows=useMemo(()=>{
  const l=snapshot.legacy,raw=scope==="trash"?[...l.deletedRecords.map(row=>({source:"record",row})),...l.deletedTransfers.map(row=>({source:"transfer",row}))]:scope==="transfers"?l.transfers.map(row=>({source:"transfer",row})):l.records.map(row=>({source:"record",row}));
  const needle=query.trim().toLocaleLowerCase();
  return raw.filter(({row})=>!needle||[row.date,row.category,row.method,row.fromMethod,row.toMethod,row.note,String(row.id)].some(s=>String(s??"").toLocaleLowerCase().includes(needle))).sort((a,b)=>b.row.date.localeCompare(a.row.date)||String(a.row.id).localeCompare(String(b.row.id)));
 },[snapshot,scope,query]);
 const pages=Math.max(1,Math.ceil(rows.length/PAGE)),current=Math.min(page,pages-1);
 function open(e,source,action,row){
  if((action==="create"?createDisabled:disabled)||snapshot.legacyOperationAuthority!==1||action==="edit"&&row?.fx_currency&&!fxEnabled)return;
  trigger.current=e.currentTarget;setEditor({snapshot,source,action,row:row?structuredClone(row):null});setMessage("");
 }
 const close=message=>{setEditor(null);if(message)setMessage(message);};
 return <div className="space-y-3 rounded-2xl border bg-white p-4 text-slate-900">
 <h3 className="font-bold">{t("普通记账、转账与回收站","Ordinary records, transfers and Recycle Bin")}</h3>
 <p className="text-xs text-slate-600">{t("此处使用原本的交易及转账资料表。分账不写入普通交易；转账不计入收入或支出。仅 TEST。外币编辑需已核对的服务器能力。","Uses the original record and transfer tables. Splits never become ordinary records, and transfers do not count as income or expense. TEST only; FX editing requires verified server support.")}</p>
 <div className="flex flex-wrap gap-2"><button type="button" className={btn} disabled={createDisabled||snapshot.legacyOperationAuthority!==1} onClick={e=>open(e,"record","create",null)}>{t("新增收入／支出","New income / expense")}</button><button type="button" className={btn} disabled={createDisabled||snapshot.legacyOperationAuthority!==1} onClick={e=>open(e,"transfer","create",null)}>{t("新增转账","New transfer")}</button></div>
 <div className="flex flex-wrap gap-2">{[["records",t("普通交易","Ordinary records")],["transfers",t("转账历史","Transfer history")],["trash",t("回收站／撤销删除","Recycle Bin / Undo delete")]].map(([k,v])=><button type="button" key={k} className={btn+(scope===k?" ring-2 ring-blue-500":"")} onClick={()=>{setScope(k);setPage(0);}}>{v}</button>)}</div>
 <input className={input} placeholder={t("搜索日期、分类、账户、备注","Search date, category, account or note")} value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
 <p className="text-xs">{rows.length} · {current+1}/{pages}</p>
 {rows.slice(current*PAGE,(current+1)*PAGE).map(({source,row})=><div key={source+":"+String(row.id)} className="space-y-1 rounded-xl border p-3"><div className="flex flex-wrap justify-between gap-2"><b>{row.date} · {source==="record"?builtInFinanceCategory(row.category,language):row.fromMethod+" → "+row.toMethod}</b><b>{source==="record"?(row.type==="income"?"+":"−"):""} {v3Money(cents(row.amount))}</b></div>
 {source==="record"&&<p className="text-xs">{row.method}{row.fx_currency?" · "+row.fx_currency+" "+row.fx_amount:""}</p>}{row.note&&<p className="break-words text-sm" data-i18n-ignore>{row.note}</p>}
 <div className="flex flex-wrap gap-2">{scope==="trash"?<button type="button" className={btn} disabled={disabled} onClick={e=>open(e,source,"restore",row)}>{t("恢复／Undo","Restore / Undo")}</button>:<><button type="button" className={btn} disabled={disabled||!!row.fx_currency&&!fxEnabled} onClick={e=>open(e,source,"edit",row)}>{t("编辑","Edit")}</button>{source==="record"&&row.type==="expense"&&<button type="button" className={btn} disabled={disabled} onClick={e=>open(e,source,"relink",row)}>{t("调整活动","Change Activity")}</button>}<button type="button" className={btn} disabled={disabled} onClick={e=>open(e,source,"trash",row)}>{t("移入回收站","Move to Recycle Bin")}</button></>}</div></div>)}
 <div className="flex justify-between"><button type="button" className={btn} disabled={current===0} onClick={()=>setPage(current-1)}>{t("上一页","Previous")}</button><button type="button" className={btn} disabled={current===pages-1} onClick={()=>setPage(current+1)}>{t("下一页","Next")}</button></div>
 <FinanceOverlay open={!!editor} title={t("交易操作","Transaction operation")} triggerRef={trigger} widthClass="max-w-2xl" onClose={()=>close("")}>{editor&&<OriginalEditor opening={editor} fxEnabled={fxEnabled} onSubmit={onSubmit} onClose={close} disabled={editor.action==="create"?createDisabled:disabled}/>}</FinanceOverlay>
 {message&&<p role="status" className="rounded-xl bg-slate-50 p-2 text-sm">{message}</p>}
 </div>;
}

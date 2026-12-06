import {activeV3Splits} from "./financeV3SplitChange.js";
import React,{useRef,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {buildV3SplitMove,canV3MoveSplit,projectV3SplitMoves} from "./financeV3SplitMove.js";
import {v3Money} from "./financeV3Reports.js";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm",btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold disabled:opacity-40";
export default function FinanceV3SplitMoveEditor({snapshot,onSubmit,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [choice,setChoice]=useState(""),[destination,setDestination]=useState(""),[preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const pending=useRef(null),locked=disabled||busy||!!pending.current;
 const states=projectV3SplitMoves(snapshot.splitMoves??[],{...snapshot,activities:snapshot.legacy.activities}),selected=snapshot.splits.find(s=>s.id===choice),state=states.get(choice);
 const movable=!!selected&&canV3MoveSplit(snapshot,choice);
 const title=id=>snapshot.legacy.activities.find(a=>a.id===id)?.title??t("无关联","Unlinked");
 function edit(fn){if(locked)return;fn();setPreview(null);setMessage("");}
 function prepare(){
  if(!movable||locked||!destination)return;
  try{setPreview(buildV3SplitMove({snapshot,operationId:crypto.randomUUID(),splitId:choice,activityId:destination==="none"?null:destination}));setMessage("");}catch(e){setPreview(null);setMessage(e.message||String(e));}
 }
 async function submit(){
  if(!preview||!onSubmit||disabled||busy)return;
  pending.current=pending.current??preview;setBusy(true);setMessage("");
  try{const r=await onSubmit(pending.current);pending.current=null;setPreview(null);setChoice("");setDestination("");setMessage(r?.status==="pending"?t("已加密保存，等待同步。","Encrypted locally, awaiting sync."):t("关联调整已保存并核对。","Association saved and verified."));}
  catch(e){setMessage(e.message||String(e));}finally{setBusy(false);}
 }
 return <section className="space-y-3 rounded-2xl border bg-white p-4">
 <h3 className="font-bold">{t("调整分账活动关联","Change split Activity")}</h3>
 <p className="text-sm text-slate-600">{t("仅调整活动关联及债务所属范围，不修改原始交易、金额、付款或欠款。已有结算、抵消或撤销历史的分账暂不允许移动。","Changes only Activity association and debt scope, never original transactions, amounts, payments or principal. Splits with settlement, offset or reversal history cannot yet be moved.")}</p>
 <fieldset disabled={locked} className="space-y-2">
 <label>{t("选择分账","Select split")}<select className={input} value={choice} onChange={e=>edit(()=>{setChoice(e.target.value);setDestination("");})}><option value="">{t("请选择","Choose")}</option>{activeV3Splits(snapshot).map(s=><option key={s.id} value={s.id}>{s.date} · {s.payload.category} · {v3Money(s.payload.totalMinor)} · {title(states.get(s.id)?.activityId)}</option>)}</select></label>
 {selected&&<><p>{t("当前活动","Current Activity")}: <span data-i18n-ignore>{title(state.activityId)}</span> · {t("关联版本","Association revision")} {state.version}</p>{!movable?<p className="text-sm text-amber-900">{t("此分账存在结算历史，关联已锁定。","This split has settlement history; association is locked.")}</p>:<label>{t("选择目标活动或解除关联","Choose destination or unlink")}<select className={input} value={destination} onChange={e=>edit(()=>setDestination(e.target.value))}><option value="">{t("请选择","Choose")}</option>{state.activityId!==null&&<option value="none">{t("解除关联","Unlink")}</option>}{snapshot.legacy.activities.filter(a=>a.id!==state.activityId).map(a=><option key={a.id} value={a.id}>{a.title} · {a.status}</option>)}</select></label>}</>}
 </fieldset>
 <button type="button" className={btn} disabled={locked||!movable||!destination||snapshot.splitMoveAuthority!==1} onClick={prepare}>{t("核对并预览","Validate and preview")}</button>
 {preview&&<div className="space-y-2 rounded-xl bg-slate-50 p-3"><p><span data-i18n-ignore>{title(preview.fromActivityId)}</span> → <span data-i18n-ignore>{title(preview.activityId)}</span></p><p>{t("个人消费、现金变化与债务本金不变。待结算债务将更新关联版本。","Personal expense, cash and debt principal stay unchanged. Outstanding debt association revisions will advance.")}</p><button type="button" className={btn} disabled={disabled||busy||!onSubmit} onClick={submit}>{pending.current?t("重试同一操作","Retry exact operation"):t("确认 TEST 关联调整","Confirm TEST reassociation")}</button></div>}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </section>;
}

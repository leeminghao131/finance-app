import React,{useMemo,useRef,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {V3_SPLIT_MODES} from "./financeV3SplitCore.js";
import {v3DraftAllocations,suggestV3DraftFunding,buildV3DraftPreview} from "./financeV3SplitDraft.js";
import {v3Money} from "./financeV3Reports.js";
const control="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const button="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800 disabled:opacity-40";
const section="space-y-3 rounded-2xl border border-slate-200 bg-white p-3";
const newId=()=>globalThis.crypto.randomUUID();
function Field({label,children}){return <label className="block min-w-0 text-sm font-semibold text-slate-700">{label}{children}</label>;}
const modes={equal:["平均分摊","Equal"],custom:["指定金额","Custom amount"],percentage:["百分比","Percentage"],weighted:["权重","Weighted"],itemized:["按商品","Itemized"],individual:["指定个人","Individual"]};
const kinds={item:["商品","Item"],tax:["税费","Tax"],service:["服务费","Service"],discount:["折扣","Discount"],fee:["手续费","Fee"],tip:["小费","Tip"]};
function RuleEditor({rule,change,people,labelFor,t,allowItems=true}){
 const selected=rule.mode??"";
 const opts=V3_SPLIT_MODES.filter(x=>allowItems||x!=="itemized");
 return <div className="space-y-2">
  <Field label={t("分摊方式","Split method")}><select className={control} value={selected} onChange={e=>change({mode:e.target.value,values:{},lines:[],participantId:""})}>
   <option value="">{t("请选择，不设默认","Choose explicitly")}</option>
   {opts.map(m=><option key={m} value={m}>{t(...modes[m])}</option>)}
  </select></Field>
  {["custom","percentage","weighted"].includes(selected)&&<div className="grid gap-2 sm:grid-cols-2">
   {people.map(id=><Field key={id} label={labelFor(id)}><input className={control} inputMode={selected==="weighted"?"numeric":"decimal"} placeholder={selected==="percentage"?"%":selected==="weighted"?"1":"0.00"} value={rule.values?.[id]??""} onChange={e=>change({...rule,values:{...rule.values,[id]:e.target.value}})}/></Field>)}
  </div>}
  {selected==="individual"&&<Field label={t("由谁承担","Cost bearer")}><select className={control} value={rule.participantId??""} onChange={e=>change({...rule,participantId:e.target.value})}>
   <option value="">{t("选择","Choose")}</option>{people.map(id=><option key={id} value={id}>{labelFor(id)}</option>)}
  </select></Field>}
  {selected==="itemized"&&allowItems&&<div className="space-y-2">
   {(rule.lines??[]).map((line,i)=>{
    const edit=patch=>change({...rule,lines:rule.lines.map((l,j)=>j===i?{...l,...patch}:l)});
    return <div key={line.id} className="space-y-2 rounded-xl border border-slate-200 p-2">
     <div className="flex items-center justify-between"><b>{t("明细","Line")} {i+1}</b><button type="button" className={button} onClick={()=>change({...rule,lines:rule.lines.filter((_,j)=>j!==i)})}>{t("移除","Remove")}</button></div>
     <div className="grid gap-2 sm:grid-cols-2">
      <Field label={t("类型","Type")}><select className={control} value={line.kind} onChange={e=>edit({kind:e.target.value})}>{Object.keys(kinds).map(k=><option key={k} value={k}>{t(...kinds[k])}</option>)}</select></Field>
      <Field label={t("名称","Description")}><input className={control} value={line.description} onChange={e=>edit({description:e.target.value})}/></Field>
      {line.kind==="item"&&<Field label={t("数量","Quantity")}><input className={control} inputMode="numeric" value={line.quantity} onChange={e=>edit({quantity:e.target.value})}/></Field>}
      <Field label={line.kind==="item"?t("单价 RM","Unit price RM"):t("金额 RM","Amount RM")}><input className={control} inputMode="decimal" value={line.amount} onChange={e=>edit({amount:e.target.value})}/></Field>
     </div>
     <RuleEditor rule={line.rule} change={r=>edit({rule:r})} people={people} labelFor={labelFor} t={t} allowItems={false}/>
    </div>;
   })}
   <button type="button" className={button} onClick={()=>change({...rule,lines:[...(rule.lines??[]),{id:newId(),kind:"item",description:"",quantity:"1",amount:"",rule:{mode:""}}]})}>{t("＋ 添加商品或费用","＋ Add item or adjustment")}</button>
  </div>}
 </div>;
}
// In the existing Expense entry. No network calls from this component.
// Commit is intentionally gated by the parent until every reader is integrated.
export default function FinanceV3SplitEditor({snapshot,form,categories,methods,onConfirm,writeEnabled=false,onClose,disabled=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [draft,setDraft]=useState(()=>({ownerId:snapshot.ownerId,splitId:newId(),operationId:newId(),date:form.date||snapshot.asOfDate,currency:"MYR",category:form.category||categories[0]||"",note:form.note||"",amount:String(form.amount||""),participantIds:["self"],rule:{mode:""},payments:[],funding:{},fundingReviewed:false,activitySelection:{mode:"auto"}}));
 const [preview,setPreview]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const pending=useRef(null);
 const contacts=snapshot.contacts.filter(c=>!c.archivedAt),activities=snapshot.legacy.activities;
 const names=new Map(snapshot.contacts.map(c=>[c.id,c.name]));
 const labelFor=id=>id==="self"?t("我","Me"):names.get(id)||id;
 const context={ownerId:snapshot.ownerId,contactRows:snapshot.contacts,methodIds:methods,categoryIds:categories,activities,asOfDate:snapshot.asOfDate};
 function patch(p,resetFunding=true){
  if(disabled||busy||pending.current)return;
  setDraft(d=>({...d,...p,...(resetFunding?{funding:{},fundingReviewed:false}:{})}));setPreview(null);setError("");
 }
 function toggle(id){
  const people=draft.participantIds.includes(id)?draft.participantIds.filter(x=>x!==id):[...draft.participantIds,id];
  patch({participantIds:people,payments:draft.payments.filter(p=>people.includes(p.payerId)),rule:{mode:""}});
 }
 const allocation=useMemo(()=>{try{return v3DraftAllocations(draft);}catch{return null;}},[draft.amount,draft.participantIds,draft.rule]);
 function suggest(){if(disabled||busy||pending.current)return;try{patch({funding:suggestV3DraftFunding(draft),fundingReviewed:false},false);}catch(e){setError(e.message);}}
 function makePreview(){if(disabled||busy||pending.current)return;try{setPreview(buildV3DraftPreview(draft,context));setError("");}catch(e){setPreview(null);setError(e.message);}}
 async function confirm(){
  if(!writeEnabled||!onConfirm||!preview||busy||disabled)return;
  pending.current=pending.current??preview;
  setBusy(true);try{await onConfirm(pending.current);pending.current=null;onClose?.();}catch(e){setError(e?.message||String(e));}finally{setBusy(false);}
 }
 const setPayment=(id,p)=>patch({payments:draft.payments.map(r=>r.id===id?{...r,...p}:r)});
 return <div className="space-y-4">
  <div className="rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-950">{writeEnabled?t("核对后确认保存。","Verify before committing."):t("内部测试预览：不写入账本。完整读取与写入整合验证后才开放保存。","Internal preview only. Saving stays disabled until all financial consumers are verified.")}</div>
  <div className={section}>
   <div className="grid gap-2 sm:grid-cols-2">
    <Field label={t("账单总额 RM","Bill total (MYR)")}><input className={control} inputMode="decimal" value={draft.amount} onChange={e=>patch({amount:e.target.value})}/></Field>
    <Field label={t("消费日期","Expense date")}><input className={control} type="date" max={snapshot.asOfDate} value={draft.date} onChange={e=>patch({date:e.target.value},false)}/></Field>
    <Field label={t("分类","Category")}><select className={control} value={draft.category} onChange={e=>patch({category:e.target.value},false)}>{categories.map(c=><option key={c} value={c}>{c}</option>)}</select></Field>
    <Field label={t("活动关联","Activity association")}><select className={control} value={draft.activitySelection.mode==="explicit"?draft.activitySelection.activityId:draft.activitySelection.mode} onChange={e=>patch({activitySelection:["auto","exclude"].includes(e.target.value)?{mode:e.target.value}:{mode:"explicit",activityId:e.target.value}},false)}>
     <option value="auto">{t("自动关联当前活动","Auto-link active Activity")}</option><option value="exclude">{t("不关联","Exclude")}</option>
     {activities.map(a=><option key={a.id} value={a.id}>{a.title} · {a.status}</option>)}
    </select></Field>
   </div>
   <Field label={t("备注","Note")}><textarea className={control} value={draft.note} onChange={e=>patch({note:e.target.value},false)}/></Field>
  </div>
  <div className={section}>
   <h3 className="font-bold">{t("参与者","Participants")}</h3>
   <div className="flex flex-wrap gap-2">
    <span className="rounded-xl bg-slate-100 px-3 py-2 font-bold">{labelFor("self")}</span>
    {contacts.map(c=><label key={c.id} className="flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-sm"><input type="checkbox" checked={draft.participantIds.includes(c.id)} onChange={()=>toggle(c.id)}/><span data-i18n-ignore>{c.name}</span></label>)}
   </div>
   {!contacts.length&&<p className="text-sm text-slate-500">{t("先从联系人管理添加朋友。","Add a friend in Contacts first.")}</p>}
   <RuleEditor rule={draft.rule} change={rule=>patch({rule})} people={draft.participantIds} labelFor={labelFor} t={t}/>
   {allocation&&<div className="rounded-xl bg-slate-50 p-2 text-sm">{allocation.allocations.map(a=><div key={a.participantId} className="flex justify-between"><span data-i18n-ignore>{labelFor(a.participantId)}</span><b>{v3Money(a.minor)}</b></div>)}</div>}
  </div>
  <div className={section}>
   <h3 className="font-bold">{t("实际商家付款","Actual merchant payments")}</h3>
   {draft.payments.map(p=><div key={p.id} className="grid items-end gap-2 rounded-xl border p-2 sm:grid-cols-4">
    <Field label={t("付款人","Payer")}><select className={control} value={p.payerId} onChange={e=>setPayment(p.id,{payerId:e.target.value,methodId:""})}>{draft.participantIds.map(id=><option key={id} value={id}>{labelFor(id)}</option>)}</select></Field>
    <Field label={t("付款账户","Account")}><select className={control} disabled={p.payerId!=="self"} value={p.methodId||""} onChange={e=>setPayment(p.id,{methodId:e.target.value})}><option value="">{p.payerId==="self"?t("选择","Choose"):t("朋友账户","Friend's account")}</option>{p.payerId==="self"&&methods.map(m=><option key={m} value={m}>{m}</option>)}</select></Field>
    <Field label={t("金额 RM","Amount RM")}><input className={control} value={p.amount} inputMode="decimal" onChange={e=>setPayment(p.id,{amount:e.target.value})}/></Field>
    <button className={button} type="button" onClick={()=>patch({payments:draft.payments.filter(r=>r.id!==p.id)})}>{t("移除","Remove")}</button>
   </div>)}
   <button type="button" className={button} onClick={()=>patch({payments:[...draft.payments,{id:newId(),payerId:"self",methodId:"",amount:""}]})}>{t("＋ 添加付款","＋ Add payment")}</button>
  </div>
  <div className={section}>
   <h3 className="font-bold">{t("资金归属","Payment funding")}</h3>
   <p className="text-xs text-slate-600">{t("明确每笔付款替谁支付。自动建议只是草稿，需手动核对。","Specify who each payment covered. Suggestions are editable and must be reviewed.")}</p>
   <button type="button" className={button} onClick={suggest}>{t("生成资金归属建议","Suggest allocations")}</button>
   {draft.payments.map((p,i)=><div key={p.id} className="rounded-xl border p-2"><b className="text-sm">{i+1}. {labelFor(p.payerId)} · RM {p.amount||"—"}</b>
    <div className="grid gap-2 sm:grid-cols-2">{draft.participantIds.map(id=><Field key={id} label={labelFor(id)}><input className={control} placeholder="0.00" inputMode="decimal" value={draft.funding[p.id]?.[id]??""} onChange={e=>patch({funding:{...draft.funding,[p.id]:{...draft.funding[p.id],[id]:e.target.value||"0"}},fundingReviewed:false},false)}/></Field>)}</div>
   </div>)}
   <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.fundingReviewed} onChange={e=>patch({fundingReviewed:e.target.checked},false)}/>{t("已核对实际付款及分配","I verified each payment and funding allocation")}</label>
   <button type="button" className={button} onClick={makePreview}>{t("核对并预览","Validate and preview")}</button>
  </div>
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-900">{error}</p>}
  {preview&&<div className={section} role="status">
   <h3 className="font-bold">{t("确认财务结果","Financial preview")}</h3>
   <div className="grid grid-cols-2 gap-2 text-sm">{[
    [t("个人消费","Personal expense"),preview.computed.personalExpenseMinor],
    [t("本人实际付款","Owner cash paid"),preview.computed.selfMerchantPaidMinor],
    [t("应收","Receivable"),preview.computed.receivableMinor],
    [t("应付","Payable"),preview.computed.payableMinor]
   ].map(([name,n])=><div className="rounded-xl bg-slate-50 p-3" key={name}><p>{name}</p><b className="text-lg">{v3Money(n)}</b></div>)}</div>
   {preview.computed.obligations.map(d=><p className="text-sm" key={d.contactId+d.direction}>{labelFor(d.contactId)} · {d.direction==="receivable"?t("应收","Receivable"):t("应付","Payable")} · {v3Money(d.minor)}</p>)}
   <button type="button" disabled={!writeEnabled||busy||!onConfirm||disabled} className="min-h-11 rounded-xl bg-emerald-700 px-4 py-2 font-bold text-white disabled:opacity-40" onClick={confirm}>{pending.current?t("重试同一分账","Retry exact split"):t("确认保存分账","Confirm split")}</button>
  </div>}
 </div>;
}

import React,{useMemo,useRef,useState} from "react";
import {useFinanceLanguage} from "./FinanceLanguageLayer.jsx";
import {V3_SPLIT_MODES} from "./financeV3SplitCore.js";
import {v3DraftAllocations,suggestV3DraftFunding,buildV3DraftPreview,draftMinorText} from "./financeV3SplitDraft.js";
import {v3Money} from "./financeV3Reports.js";
import {V3_FX_DIGITS} from "./financeV3FxSplit.js";
import {getReferenceFxRate} from "./financeFx.js";
const control="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const button="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800 disabled:opacity-40";
const section="space-y-3 rounded-2xl border border-slate-200 bg-white p-3";
const newId=()=>globalThis.crypto.randomUUID();
function Field({label,children}){return <label className="block min-w-0 text-sm font-semibold text-slate-700">{label}{children}</label>;}
const modes={equal:["平均分摊","Equal"],custom:["指定金额","Custom amount"],percentage:["百分比","Percentage"],weighted:["权重","Weighted"],itemized:["按商品","Itemized"],individual:["指定个人","Individual"]};
const kinds={item:["商品","Item"],tax:["税费","Tax"],service:["服务费","Service"],discount:["折扣","Discount"],fee:["手续费","Fee"],tip:["小费","Tip"]};
function RuleEditor({rule,change,people,labelFor,t,currency="MYR",allowItems=true}){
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
      <Field label={line.kind==="item"?t("单价","Unit price")+" "+currency:t("金额","Amount")+" "+currency}><input className={control} inputMode="decimal" value={line.amount} onChange={e=>edit({amount:e.target.value})}/></Field>
     </div>
     <RuleEditor rule={line.rule} change={r=>edit({rule:r})} people={people} labelFor={labelFor} t={t} currency={currency} allowItems={false}/>
    </div>;
   })}
   <button type="button" className={button} onClick={()=>change({...rule,lines:[...(rule.lines??[]),{id:newId(),kind:"item",description:"",quantity:"1",amount:"",rule:{mode:""}}]})}>{t("＋ 添加商品或费用","＋ Add item or adjustment")}</button>
  </div>}
 </div>;
}
// In the existing Expense entry. No network calls from this component.
// Commit is intentionally gated by the parent until every reader is integrated.
export default function FinanceV3SplitEditor({snapshot,form,categories,methods,onConfirm,writeEnabled=false,onClose,disabled=false,initialSplit=null,myrOnly=false}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [draft,setDraft]=useState(()=>{if(initialSplit){const p=initialSplit.payload,ids=new Map(p.payments.map(x=>[x.id,newId()]));return {ownerId:snapshot.ownerId,splitId:newId(),operationId:newId(),date:p.date,currency:"MYR",fx:{source:"",rate:"",rateDate:"",costs:{}},category:p.category,note:p.note,amount:draftMinorText(p.totalMinor),participantIds:p.participantIds.slice(),rule:{mode:"custom",values:Object.fromEntries(initialSplit.computed.allocations.map(a=>[a.participantId,draftMinorText(a.minor)]))},payments:p.payments.map(x=>({id:ids.get(x.id),payerId:x.payerId,methodId:x.methodId??"",amount:draftMinorText(x.minor)})),funding:Object.fromEntries(p.payments.map(x=>[ids.get(x.id),Object.fromEntries(p.participantIds.map(id=>[id,draftMinorText(p.funding.find(a=>a.paymentId===x.id&&a.participantId===id)?.minor??0)]))])),fundingReviewed:false,activitySelection:p.activityId?{mode:"explicit",activityId:p.activityId}:{mode:"exclude"}};}return {ownerId:snapshot.ownerId,splitId:newId(),operationId:newId(),date:form.date||snapshot.asOfDate,currency:!form.amount&&Object.hasOwn(V3_FX_DIGITS,snapshot.legacy.activities.find(a=>a.status==="active")?.defaultCurrency)?snapshot.legacy.activities.find(a=>a.status==="active").defaultCurrency:"MYR",fx:{source:"",rate:"",rateDate:"",costs:{}},category:form.category||categories[0]||"",note:form.note||"",amount:String(form.amount||""),participantIds:["self"],rule:{mode:""},payments:[],funding:{},fundingReviewed:false,activitySelection:{mode:"auto"}};});
 const [preview,setPreview]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const pending=useRef(null),quoteRequest=useRef(0);
 const [quoteLoading,setQuoteLoading]=useState(false);
 const contacts=snapshot.contacts.filter(c=>!c.archivedAt),activities=snapshot.legacy.activities;
 const names=new Map(snapshot.contacts.map(c=>[c.id,c.name]));
 const labelFor=id=>id==="self"?t("我","Me"):names.get(id)||id;
 const context={ownerId:snapshot.ownerId,contactRows:snapshot.contacts,methodIds:methods,categoryIds:categories,activities,asOfDate:snapshot.asOfDate,snapshot};
 function patch(p,resetFunding=true){
  if(disabled||busy||pending.current)return;
  if(Object.hasOwn(p,"date")||Object.hasOwn(p,"currency")||Object.hasOwn(p,"fx")){quoteRequest.current++;setQuoteLoading(false);}
  setDraft(d=>({...d,...p,...(resetFunding?{funding:{},fundingReviewed:false}:{})}));setPreview(null);setError("");
 }
 function toggle(id){
  const people=draft.participantIds.includes(id)?draft.participantIds.filter(x=>x!==id):[...draft.participantIds,id];
  patch({participantIds:people,payments:draft.payments.filter(p=>people.includes(p.payerId)),rule:{mode:""}});
 }
 const allocation=useMemo(()=>{try{return v3DraftAllocations(draft);}catch{return null;}},[draft.amount,draft.participantIds,draft.rule,draft.currency]);
 const fxEnabled=draft.currency!=="MYR",digits=fxEnabled?V3_FX_DIGITS[draft.currency]:2;
 const originalMoney=n=>draft.currency+" "+draftMinorText(n,digits);
 function changeCurrency(currency){patch({currency,amount:"",payments:[],rule:{mode:""},fx:{source:"",rate:"",rateDate:"",costs:{}}});}
 function changeDate(date){patch({date,fx:{...draft.fx,source:"",rate:"",rateDate:""}},false);}
 function editFx(p){patch({fx:{...draft.fx,...p}},false);}
 function editCost(id,p){editFx({costs:{...draft.fx.costs,[id]:{...draft.fx.costs[id],...p}}});}
 async function fetchQuote(){if(disabled||busy||pending.current||!fxEnabled)return;const token=++quoteRequest.current;setQuoteLoading(true);setPreview(null);setError("");try{const q=await getReferenceFxRate(draft.currency,draft.date);if(token!==quoteRequest.current)return;setDraft(d=>({...d,fx:{...d.fx,source:q.source,rate:q.rate,rateDate:q.date}}));}catch(e){if(token===quoteRequest.current)setError(e.message||String(e));}finally{if(token===quoteRequest.current)setQuoteLoading(false);}}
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
    <Field label={t("账单币种（切换会清空金额及分摊草稿）","Bill currency (changing resets amount and allocation draft)")}><select className={control} value={draft.currency} onChange={e=>changeCurrency(e.target.value)}>{(myrOnly?["MYR"]:["MYR",...Object.keys(V3_FX_DIGITS)]).map(c=><option key={c}>{c}</option>)}</select></Field>
    <Field label={t("账单总额","Bill total")+" ("+draft.currency+")"}><input className={control} inputMode="decimal" value={draft.amount} onChange={e=>patch({amount:e.target.value})}/></Field>
    <Field label={t("消费日期","Expense date")}><input className={control} type="date" max={snapshot.asOfDate} value={draft.date} onChange={e=>changeDate(e.target.value)}/></Field>
    <Field label={t("分类","Category")}><select className={control} value={draft.category} onChange={e=>patch({category:e.target.value},false)}>{categories.map(c=><option key={c} value={c}>{c}</option>)}</select></Field>
    <Field label={t("活动关联","Activity association")}><select className={control} value={draft.activitySelection.mode==="explicit"?draft.activitySelection.activityId:draft.activitySelection.mode} onChange={e=>patch({activitySelection:["auto","exclude"].includes(e.target.value)?{mode:e.target.value}:{mode:"explicit",activityId:e.target.value}},false)}>
     <option value="auto">{t("自动关联当前活动","Auto-link active Activity")}</option><option value="exclude">{t("不关联","Exclude")}</option>
     {activities.map(a=><option key={a.id} value={a.id}>{a.title} · {a.status}</option>)}
    </select></Field>
   </div>
   {fxEnabled&&<div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3"><b>{t("参考汇率（每单位原币折合 MYR）","Reference rate (MYR per original unit)")}</b><div className="flex flex-wrap gap-2"><button type="button" className={button} disabled={quoteLoading||disabled||busy||!!pending.current} onClick={fetchQuote}>{quoteLoading?t("读取中","Fetching"):t("读取历史参考汇率","Fetch historical reference rate")}</button><button type="button" className={button} onClick={()=>editFx({source:"manual",rate:"",rateDate:draft.date})}>{t("手动汇率","Manual rate")}</button></div><Field label={t("来源","Source")}><span className="block text-sm">{draft.fx.source||t("未选择","Not selected")}</span></Field><Field label={t("汇率","Rate")}><input className={control} inputMode="decimal" readOnly={draft.fx.source!=="manual"} value={draft.fx.rate} onChange={e=>editFx({rate:e.target.value})}/></Field><Field label={t("汇率日期","Rate date")}><input className={control} type="date" max={draft.date} readOnly={draft.fx.source!=="manual"} value={draft.fx.rateDate} onChange={e=>editFx({rateDate:e.target.value})}/></Field></div>}
   <Field label={t("备注","Note")}><textarea className={control} value={draft.note} onChange={e=>patch({note:e.target.value},false)}/></Field>
  </div>
  <div className={section}>
   <h3 className="font-bold">{t("参与者","Participants")}</h3>
   <div className="flex flex-wrap gap-2">
    <span className="rounded-xl bg-slate-100 px-3 py-2 font-bold">{labelFor("self")}</span>
    {contacts.map(c=><label key={c.id} className="flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-sm"><input type="checkbox" checked={draft.participantIds.includes(c.id)} onChange={()=>toggle(c.id)}/><span data-i18n-ignore>{c.name}</span></label>)}
   </div>
   {!contacts.length&&<p className="text-sm text-slate-500">{t("先从联系人管理添加朋友。","Add a friend in Contacts first.")}</p>}
   <RuleEditor rule={draft.rule} change={rule=>patch({rule})} people={draft.participantIds} labelFor={labelFor} t={t} currency={draft.currency}/>
   {allocation&&<div className="rounded-xl bg-slate-50 p-2 text-sm">{allocation.allocations.map(a=><div key={a.participantId} className="flex justify-between"><span data-i18n-ignore>{labelFor(a.participantId)}</span><b>{originalMoney(a.minor)}</b></div>)}</div>}
  </div>
  <div className={section}>
   <h3 className="font-bold">{t("实际商家付款","Actual merchant payments")}</h3>
   {draft.payments.map(p=><div key={p.id} className="grid items-end gap-2 rounded-xl border p-2 sm:grid-cols-4">
    <Field label={t("付款人","Payer")}><select className={control} value={p.payerId} onChange={e=>setPayment(p.id,{payerId:e.target.value,methodId:""})}>{draft.participantIds.map(id=><option key={id} value={id}>{labelFor(id)}</option>)}</select></Field>
    <Field label={t("付款账户","Account")}><select className={control} disabled={p.payerId!=="self"} value={p.methodId||""} onChange={e=>setPayment(p.id,{methodId:e.target.value})}><option value="">{p.payerId==="self"?t("选择","Choose"):t("朋友账户","Friend's account")}</option>{p.payerId==="self"&&methods.map(m=><option key={m} value={m}>{m}</option>)}{p.payerId==="self"&&fxEnabled&&snapshot.walletAuthority===1&&!methods.includes("WALLET:"+draft.currency)&&<option value={"WALLET:"+draft.currency}>{draft.currency} · {t("外币钱包","Foreign wallet")}</option>}</select></Field>
    <Field label={t("金额","Amount")+" "+draft.currency}><input className={control} value={p.amount} inputMode="decimal" onChange={e=>setPayment(p.id,{amount:e.target.value})}/></Field>
    <button className={button} type="button" onClick={()=>patch({payments:draft.payments.filter(r=>r.id!==p.id)})}>{t("移除","Remove")}</button>
    {fxEnabled&&!methods.includes("WALLET:"+draft.currency)&&p.methodId==="WALLET:"+draft.currency&&<p className="sm:col-span-4 text-sm">{t("钱包加权账面成本自动按原币付款份额分摊，不额外扣 MYR 账户。每张账单限一笔钱包付款。","Weighted wallet book cost is allocated proportionally to the original payment shares, without MYR debit. One wallet payment per bill.")}</p>}{fxEnabled&&(methods.includes("WALLET:"+draft.currency)||p.methodId!=="WALLET:"+draft.currency)&&(()=>{const c=draft.fx.costs[p.id]??{},bearers=draft.participantIds.filter(id=>Number(draft.funding[p.id]?.[id]??0)>0);return <div className="space-y-2 rounded-xl bg-slate-50 p-2 sm:col-span-4"><Field label={t("MYR 成本状态","MYR cost status")}><select className={control} value={c.status??""} onChange={e=>editCost(p.id,{status:e.target.value,actualDebit:"",fee:"",feeIncluded:null,rule:{mode:""}})}><option value="">{t("请选择","Choose")}</option><option value="estimated">{t("按参考汇率暂估","Estimated at reference rate")}</option><option value="actual">{t("实际 MYR 扣款已确认","Actual MYR debit confirmed")}</option></select></Field>{c.status==="actual"&&<><div className="grid gap-2 sm:grid-cols-2"><Field label={t("实际扣款 RM","Actual debit RM")}><input className={control} inputMode="decimal" value={c.actualDebit??""} onChange={e=>editCost(p.id,{actualDebit:e.target.value})}/></Field><Field label={t("实际手续费 RM","Actual fee RM")}><input className={control} inputMode="decimal" placeholder="0.00" value={c.fee??""} onChange={e=>editCost(p.id,{fee:e.target.value})}/></Field><Field label={t("手续费处理","Fee treatment")}><select className={control} value={c.feeIncluded==null?"":String(c.feeIncluded)} onChange={e=>editCost(p.id,{feeIncluded:e.target.value===""?null:e.target.value==="true"})}><option value="">{t("请选择","Choose")}</option><option value="true">{t("已含在扣款内","Included in debit")}</option><option value="false">{t("另收手续费","Separate fee")}</option></select></Field><Field label={t("差额分配","Cost difference allocation")}><select className={control} value={c.rule?.mode??""} onChange={e=>editCost(p.id,{rule:{mode:e.target.value}})}><option value="">{t("请选择","Choose")}</option>{[["proportional",t("按比例","Proportional")],["self",t("本人承担","Self")],["contact",t("指定联系人","Contact")],["equal",t("平均","Equal")],["manual",t("手动最终 MYR 份额","Manual final MYR shares")]].map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></Field></div>{c.rule?.mode==="contact"&&<Field label={t("指定联系人","Difference bearer")}><select className={control} value={c.rule.contactId??""} onChange={e=>editCost(p.id,{rule:{mode:"contact",contactId:e.target.value}})}><option value="">{t("先完成资金归属后选择","Complete funding first")}</option>{bearers.filter(id=>id!=="self").map(id=><option key={id} value={id}>{labelFor(id)}</option>)}</select></Field>}{c.rule?.mode==="manual"&&bearers.map(id=><Field key={id} label={labelFor(id)+" · RM"}><input className={control} inputMode="decimal" value={c.rule.values?.[id]??""} onChange={e=>editCost(p.id,{rule:{...c.rule,values:{...c.rule.values,[id]:e.target.value}}})}/></Field>)}</>}</div>;})()}
   </div>)}
   <button type="button" className={button} onClick={()=>patch({payments:[...draft.payments,{id:newId(),payerId:"self",methodId:"",amount:""}]})}>{t("＋ 添加付款","＋ Add payment")}</button>
  </div>
  <div className={section}>
   <h3 className="font-bold">{t("资金归属","Payment funding")}</h3>
   <p className="text-xs text-slate-600">{t("明确每笔付款替谁支付。自动建议只是草稿，需手动核对。","Specify who each payment covered. Suggestions are editable and must be reviewed.")}</p>
   <button type="button" className={button} onClick={suggest}>{t("生成资金归属建议","Suggest allocations")}</button>
   {draft.payments.map((p,i)=><div key={p.id} className="rounded-xl border p-2"><b className="text-sm">{i+1}. {labelFor(p.payerId)} · {draft.currency} {p.amount||"—"}</b>
    <div className="grid gap-2 sm:grid-cols-2">{draft.participantIds.map(id=><Field key={id} label={labelFor(id)}><input className={control} placeholder="0.00" inputMode="decimal" value={draft.funding[p.id]?.[id]??""} onChange={e=>patch({funding:{...draft.funding,[p.id]:{...draft.funding[p.id],[id]:e.target.value||"0"}},fundingReviewed:false},false)}/></Field>)}</div>
   </div>)}
   <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.fundingReviewed} onChange={e=>patch({fundingReviewed:e.target.checked},false)}/>{t("已核对实际付款及分配","I verified each payment and funding allocation")}</label>
   <button type="button" className={button} onClick={makePreview}>{t("核对并预览","Validate and preview")}</button>
  </div>
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-900">{error}</p>}
  {preview&&<div className={section} role="status">
   <h3 className="font-bold">{t("确认财务结果","Financial preview")}</h3>
   {preview.payload.walletFunding&&<p className="text-sm font-semibold">{t("外币钱包扣款","Foreign wallet debit")} {originalMoney(preview.payload.fx.payments.find(p=>p.id===preview.payload.walletFunding.paymentId).minor)} · {t("该笔钱包付款不额外扣 MYR 账户","No additional MYR debit for this wallet payment")}</p>}{preview.fxPreview&&<div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3"><b>{originalMoney(preview.payload.fx.totalMinor)} · {preview.fxPreview.estimated?t("含暂估成本","Includes estimated cost"):t("已确认成本","Confirmed cost")}</b>{preview.fxPreview.details.map(p=><div key={p.paymentId} className="text-sm"><span data-i18n-ignore>{labelFor(p.payerId)}</span> · {originalMoney(p.originalMinor)} · {t("参考","Reference")} {v3Money(p.referenceMinor)} · {t("入账","Recognized")} {v3Money(p.recognizedMinor)} · {p.status==="estimated"?t("暂估","Estimated"):t("实际","Actual")}<p>{t("手续费","Fee")} {v3Money(p.feeMinor)} · {t("差额","Difference")} {v3Money(p.differenceMinor)}</p></div>)}{preview.fxPreview.estimated&&<p className="text-xs text-amber-950">{t("内部 TEST：暂估余额不等于核实银行余额。待银行扣款确定后，在实际扣款确认入口核对差额。","Internal TEST: estimated balance is not verified bank cash. Use Confirm FX debit when the actual bank cost is known.")}</p>}</div>}
   <div className="grid grid-cols-2 gap-2 text-sm">{[
    [t("个人消费","Personal expense"),preview.computed.personalExpenseMinor],
    [preview.payload.walletFunding?t("本人付款（含钱包成本）","Owner payment incl. wallet cost"):preview.fxPreview?.estimatedOwnerMinor?t("本人暂估付款","Estimated owner payment"):t("本人实际付款","Owner cash paid"),preview.computed.selfMerchantPaidMinor],
    [t("应收","Receivable"),preview.computed.receivableMinor],
    [t("应付","Payable"),preview.computed.payableMinor]
   ].map(([name,n])=><div className="rounded-xl bg-slate-50 p-3" key={name}><p>{name}</p><b className="text-lg">{v3Money(n)}</b></div>)}</div>
   {preview.computed.obligations.map(d=><p className="text-sm" key={d.contactId+d.direction}>{labelFor(d.contactId)} · {d.direction==="receivable"?t("应收","Receivable"):t("应付","Payable")} · {v3Money(d.minor)}</p>)}
   <button type="button" disabled={!writeEnabled||busy||!onConfirm||disabled} className="min-h-11 rounded-xl bg-emerald-700 px-4 py-2 font-bold text-white disabled:opacity-40" onClick={confirm}>{pending.current?t("重试同一分账","Retry exact split"):t("确认保存分账","Confirm split")}</button>
  </div>}
 </div>;
}

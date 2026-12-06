import React,{useEffect,useRef,useState} from "react";
import {useFinanceLanguage,localizedFinanceConfirm} from "./FinanceLanguageLayer.jsx";
import {prepareV3ReceiptImage} from "./financeV3Receipts.js";
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800 disabled:opacity-40";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
export default function FinanceV3ReceiptPanel({snapshot,actions,disabled=false,ownerIsCurrent}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [query,setQuery]=useState(""),[source,setSource]=useState(""),[prepared,setPrepared]=useState(null),[preview,setPreview]=useState(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[archived,setArchived]=useState(false);
 const uploadIntent=useRef(null),activeRef=useRef(true),urlRef=useRef(null);
 useEffect(()=>{activeRef.current=true;return()=>{activeRef.current=false;if(urlRef.current)URL.revokeObjectURL(urlRef.current);};},[]);
 const safe=()=>activeRef.current&&ownerIsCurrent?.();
 function show(blob,title){
  if(!safe())return;
  if(urlRef.current)URL.revokeObjectURL(urlRef.current);
  urlRef.current=URL.createObjectURL(blob);setPreview({url:urlRef.current,title});
 }
 const allSources=[
  ...snapshot.legacy.records.map(r=>({key:"record:"+r.id,sourceType:"record",sourceId:String(r.id),date:r.date,category:r.category})),
  ...snapshot.splits.map(r=>({key:"split:"+r.id,sourceType:"split",sourceId:r.id,date:r.date,category:r.payload.category}))
 ].sort((a,b)=>b.date.localeCompare(a.date)||a.key.localeCompare(b.key));
 const needle=query.trim().toLowerCase();
 const matches=allSources.filter(r=>!needle||[r.date,r.category,r.sourceId].some(v=>String(v).toLowerCase().includes(needle)));
 const selected=allSources.find(r=>r.key===source);
 const list=snapshot.receipts.filter(r=>r.sourceType===selected?.sourceType&&r.sourceId===selected?.sourceId&&(archived||r.status!=="archived"));
 async function pick(file){
  if(!file||disabled||busy||!safe())return;
  if(uploadIntent.current){setMessage(t("有未确认的上传，请先重试同一照片。","A receipt upload awaits confirmation; retry the same image first."));return;}
  setBusy(true);setMessage("");
  try{const p=await prepareV3ReceiptImage(file);if(!safe())return;setPrepared(p);show(p.blob,t("本地压缩预览","Compressed local preview"));}
  catch(e){if(safe())setMessage(e.message);}finally{if(safe())setBusy(false);}
 }
 async function upload(){
  if(!selected||!prepared||disabled||busy||!actions?.upload||!safe())return;
  setBusy(true);setMessage("");
  const prior=uploadIntent.current;
  const intent=prior??{id:globalThis.crypto.randomUUID(),sourceType:selected.sourceType,sourceId:selected.sourceId,prepared};
  if(intent.sourceType!==selected.sourceType||intent.sourceId!==selected.sourceId){setBusy(false);setMessage(t("必须重试原交易的照片。","Retry the original transaction attachment."));return;}
  uploadIntent.current=intent;
  try{await actions.upload(intent);if(!safe())return;uploadIntent.current=null;setPrepared(null);setMessage(t("收据已上传并核对。","Receipt uploaded and verified."));}
  catch(e){if(safe())setMessage(t("上传未确认，保留本次照片并允许重试：","Upload unconfirmed; same image retained for retry: ")+(e.message||String(e)));}
  finally{if(safe())setBusy(false);}
 }
 async function view(receipt){
  if(disabled||busy||!actions?.download||!safe())return;
  setBusy(true);setMessage("");
  try{const blob=await actions.download(receipt);if(safe())show(blob,t("已核对的私人收据","Verified private receipt"));}
  catch(e){if(safe())setMessage(e.message);}finally{if(safe())setBusy(false);}
 }
 async function archive(receipt,removeBlob=false){
  if(disabled||busy||!actions?.archive||!safe())return;
  if(!localizedFinanceConfirm(removeBlob?t("永久删除这张已归档照片？原交易及附件历史保留。","Permanently remove this archived image? The transaction and attachment history remain."):t("归档这张收据？不会删除原交易。","Archive this receipt? The original transaction is unchanged.")))return;
  setBusy(true);setMessage("");
  try{const r=await actions.archive(receipt,removeBlob);if(!safe())return;setMessage(r?.removalError?t("附件已归档，但照片移除未确认，可重试。","Archived; image removal unconfirmed. You may retry."):t("已处理附件，原交易不变。","Attachment updated; transaction unchanged."));}
  catch(e){if(safe())setMessage(e.message);}finally{if(safe())setBusy(false);}
 }
 return <div className="space-y-3 rounded-2xl border bg-white p-4 text-slate-900">
  <h3 className="font-bold">{t("私人收据及付款截图","Private receipts and payment screenshots")}</h3>
  <p className="text-xs text-slate-600">{t("内部 TEST 功能。照片压缩为 JPEG（最大 4 MB）；不进行 OCR。上传需联网，目前离线照片持久队列尚未接入。","Internal TEST feature. Images are compressed to JPEG (up to 4 MB), no OCR. Upload needs network; persistent offline image queue is not integrated yet.")}</p>
  <input className={input} value={query} placeholder={t("搜索日期、分类或交易 ID","Search date, category or transaction ID")} onChange={e=>setQuery(e.target.value)}/>
  <select className={input} value={source} disabled={busy||!!uploadIntent.current} onChange={e=>{setSource(e.target.value);setPrepared(null);setMessage("");}}>
   <option value="">{t("选择已确认交易","Choose confirmed transaction")}</option>
   {matches.slice(0,200).map(r=><option key={r.key} value={r.key}>{r.date} · {r.category} · {r.sourceType==="split"?t("分账","Split"):t("普通","Ordinary")} · {r.sourceId}</option>)}
  </select>
  {matches.length>200&&<p className="text-xs">{t("仅显示前 200 项，请缩小搜索。","Showing first 200 results; refine search.")}</p>}
  {selected&&<><div className="grid gap-2 sm:grid-cols-2">
   <label className="text-sm font-semibold">{t("选择图片","Choose image")}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||disabled||!!uploadIntent.current} className="block w-full text-xs" onChange={e=>{pick(e.target.files?.[0]);e.target.value="";}}/></label>
   <label className="text-sm font-semibold">{t("拍摄收据","Capture receipt")}<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={busy||disabled||!!uploadIntent.current} className="block w-full text-xs" onChange={e=>{pick(e.target.files?.[0]);e.target.value="";}}/></label>
  </div>
  {prepared&&<div className="flex flex-wrap gap-2"><span className="text-sm">{Math.ceil(prepared.sizeBytes/1024)} KB</span><button type="button" className={btn} disabled={busy||disabled||!actions?.upload} onClick={upload}>{uploadIntent.current?t("重试同一照片","Retry same image"):t("上传并验证","Upload and verify")}</button></div>}
  <label className="flex gap-2 text-sm"><input type="checkbox" checked={archived} onChange={e=>setArchived(e.target.checked)}/>{t("显示已归档","Include archived")}</label>
  {list.map(r=><div key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl border p-2"><span className="min-w-0 flex-1 text-sm">{r.status==="ready"?t("已确认","Ready"):r.status==="pending"?t("待上传确认","Pending upload"):t("已归档","Archived")} · {Math.ceil(r.sizeBytes/1024)} KB</span>
   {r.status==="ready"&&<button type="button" className={btn} disabled={busy||disabled||!actions?.download} onClick={()=>view(r)}>{t("预览","View")}</button>}
   {r.status!=="archived"?<button type="button" className={btn} disabled={busy||disabled||!actions?.archive} onClick={()=>archive(r)}>{t("归档","Archive")}</button>:<button type="button" className={btn} disabled={busy||disabled||!actions?.archive} onClick={()=>archive(r,true)}>{t("删除照片文件","Remove image file")}</button>}
  </div>)}</>}
  {preview&&<div className="space-y-2"><p className="text-sm font-bold">{preview.title}</p><img src={preview.url} alt={preview.title} className="mx-auto max-h-[70vh] max-w-full object-contain"/></div>}
  {message&&<p role="status" className="rounded-xl bg-slate-50 p-3 text-sm">{message}</p>}
 </div>;
}

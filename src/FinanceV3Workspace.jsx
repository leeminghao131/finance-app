import React,{useEffect,useRef,useState} from "react";
import {useFinanceLanguage,localizedFinanceConfirm} from "./FinanceLanguageLayer.jsx";
import {createBrowserV3Workspace} from "./financeV3Workspace.js";
import FinanceV3ReviewPanel from "./FinanceV3ReviewPanel.jsx";
import {localDateMY} from "./financeCalendar.js";
import {canStageIndependentV3Creates,isV3IndependentCreate,projectV3PendingCreates,V3_OFFLINE_CREATE_LIMIT} from "./financeV3PendingCreates.js";
import {v3Money} from "./financeV3Reports.js";
const SplitEditor=React.lazy(()=>import("./FinanceV3SplitEditor.jsx"));
const ActivityEditor=React.lazy(()=>import("./FinanceV3ActivityEditor.jsx"));
const SettlementEditor=React.lazy(()=>import("./FinanceV3SettlementEditor.jsx"));
const RefundEditor=React.lazy(()=>import("./FinanceV3RefundEditor.jsx"));
const WalletEditor=React.lazy(()=>import("./FinanceV3WalletEditor.jsx"));
const SplitChangeEditor=React.lazy(()=>import("./FinanceV3SplitChangeEditor.jsx"));
const SplitMoveEditor=React.lazy(()=>import("./FinanceV3SplitMoveEditor.jsx"));
const FxConfirmationEditor=React.lazy(()=>import("./FinanceV3FxConfirmationEditor.jsx"));
const OriginalTransactions=React.lazy(()=>import("./FinanceV3OriginalTransactions.jsx"));
const btn="min-h-11 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-900 disabled:opacity-40";
const input="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
export default function FinanceV3Workspace({client,ownerId,cloudSnapshot,ownerIsCurrent,onRefresh,onSignOut,disabled=false,categories,methods,selectedDebtKey,debtOpenRequest,onCreateContact,onChangeContact,receiptActions,balanceLimit=1500}){
 const {language}=useFinanceLanguage(),t=(cn,en)=>language==="zh"?cn:en;
 const [passphrase,setPassphrase]=useState(""),[unlocked,setUnlocked]=useState(false),[queue,setQueue]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[mode,setMode]=useState("review"),[splitRevision,setSplitRevision]=useState(0);
 const [cachedSnapshot,setCachedSnapshot]=useState(null),[leaseExpiresAt,setLeaseExpiresAt]=useState(null),[online,setOnline]=useState(()=>navigator.onLine);
 const controller=useRef(null),alive=useRef(true),ownerRef=useRef(ownerIsCurrent);
 const offline=!cloudSnapshot||!online;
 const snapshot=offline?cachedSnapshot:cloudSnapshot;
 // Draft dates may use the current Malaysia calendar day; historical confirmed
 // reporting keeps the original as-of date and never projects pending entries.
 const today=localDateMY();
 const draftSnapshot=offline&&snapshot&&today>snapshot.asOfDate?{...snapshot,asOfDate:today}:snapshot;
 // Never use the parent\u2019s potentially stale account options offline.
 const options=snapshot?.legacy.settingsRow?.custom_options??{};
 const safeStrings=v=>Array.isArray(v)?v.filter(x=>typeof x==="string"&&x.trim()===x&&x.length>0):[];
 const usableCategories=offline?[...new Set(["饮食","教育","住房","日用","交通","娱乐","运动","医疗","美容",...safeStrings(options.expenseCategories)])]:categories;
 const usableMethods=offline?[...new Set(["TNG","CASH","BANK","GRAB PAY",...safeStrings(options.expenseMethods),...safeStrings(options.incomeMethods)])]:methods;
 ownerRef.current=ownerIsCurrent;
 const safe=()=>alive.current&&ownerRef.current();
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;controller.current?.lock();controller.current=null;};},[]);
 useEffect(()=>{if(debtOpenRequest)setMode("review");},[debtOpenRequest]);
 useEffect(()=>{const change=()=>setOnline(navigator.onLine);window.addEventListener("online",change);window.addEventListener("offline",change);return()=>{window.removeEventListener("online",change);window.removeEventListener("offline",change);};},[]);
 useEffect(()=>{if(!unlocked||!leaseExpiresAt)return;const check=()=>{if(Date.now()>=leaseExpiresAt){controller.current?.lock();controller.current=null;setUnlocked(false);setCachedSnapshot(null);setQueue(null);setMessage(t("本机离线授权已过期，请联网验证后解锁。","Local offline authorization expired; verify online before unlocking."));}};check();const id=window.setInterval(check,15000);window.addEventListener("focus",check);return()=>{window.clearInterval(id);window.removeEventListener("focus",check);};},[unlocked,leaseExpiresAt,language]);
 const baseBlocked=disabled||busy||!unlocked||!snapshot||!queue||(offline&&online);
 const blocked=baseBlocked||queue?.hasUnconfirmed!==false;
 const createBlocked=baseBlocked||(queue?.hasUnconfirmed!==false&&!(offline&&!online&&canStageIndependentV3Creates(queue)));
 let pendingEstimate=null,pendingEstimateError="";
 try{if(queue?.hasUnconfirmed)pendingEstimate=projectV3PendingCreates(queue,{ownerId,asOfDate:today});}catch(e){pendingEstimateError=e.message;}
 const pendingRef=useRef(false),autoAttemptRef=useRef(null);
 async function unlock(){
  if(busy||disabled||!safe()||passphrase.length<12)return;
  setBusy(true);setMessage("");
  try{
   if(!controller.current)controller.current=createBrowserV3Workspace({client,target:"test",ownerId,ownerIsCurrent:safe});
   let local;
   if(!offline){await controller.current.unlock({passphrase,snapshot:cloudSnapshot});local=await controller.current.readConfirmed();}
   else local=await controller.current.unlockOffline({passphrase});
   if(!safe())return;setQueue(local.queue);setCachedSnapshot(local.snapshot);setLeaseExpiresAt(local.expiresAt);setUnlocked(true);setPassphrase("");
  }catch(e){if(safe())setMessage(e.message||String(e));}finally{if(safe())setBusy(false);}
 }
 async function refresh(){
  const next=await onRefresh();
  if(!safe()||next?.ownerId!==ownerId)throw Error("Fresh verified cloud snapshot unavailable");
  const q=await controller.current.update(next);const local=await controller.current.readConfirmed();if(safe()){setQueue(q);setCachedSnapshot(local.snapshot);setLeaseExpiresAt(local.expiresAt);}return q;
 }
 async function synchronize(){
  // First look for an already committed operation in a new verified snapshot.
  let q=await refresh();
  // Drain independent operations in order. Verify each receipt against a
  // complete fresh snapshot before issuing the next RPC. Never skip a conflict.
  for(let step=0;q.hasUnconfirmed&&step<V3_OFFLINE_CREATE_LIMIT;step++){
   if(q.failedCount||q.conflictCount)throw Error("Resolve the rejected operation before continuing synchronization");
   const result=await controller.current.sync();
   if(!safe())throw Error("Workspace owner changed");
   setQueue(result.queue);
   if(result.status==="synced"||result.status==="idle")q=await refresh();
   else q=result.queue;
   if(q.hasUnconfirmed&&result.status!=="synced")throw Error("Operation remains "+result.status+"; encrypted intent retained. Use Synchronize after checking connectivity.");
  }
  if(q.hasUnconfirmed)throw Error("More pending operations remain. Synchronize again.");
  return q;
 }
 async function submit(kind,id,intent){
  if((isV3IndependentCreate(kind)?createBlocked:blocked)||pendingRef.current||!safe()||!controller.current)throw Error("Unlock and resolve existing operations first");
  pendingRef.current=true;setBusy(true);setMessage("");
  try{
   const q=offline?await controller.current.enqueueOffline({kind,id,intent}):await controller.current.enqueue({kind,id,intent,snapshot});if(!safe())throw Error("Workspace owner changed");setQueue(q);
   if(offline){setMessage(t("已加密保存至本机，尚未写入云端；已确认余额不包含这笔操作。","Encrypted locally, not committed to cloud. Confirmed balances exclude this operation."));return {status:"pending"};}
   await synchronize();if(safe())setMessage(t("已写入并核对完整云端快照。","Committed and verified against the full cloud snapshot."));return {status:"confirmed"};
  }catch(e){
   if(safe()){try{setQueue(await controller.current.inspect());}catch{}setMessage(e.message||String(e));}
   throw e;
  }finally{pendingRef.current=false;if(safe())setBusy(false);}
 }
 async function manualSync(){
  if(disabled||busy||pendingRef.current||!unlocked||!safe()||!online)return;
  pendingRef.current=true;setBusy(true);setMessage("");
  try{await synchronize();if(safe()){setMessage(t("同步核对完成。","Synchronization verified."));setMode("review");setSplitRevision(n=>n+1);}}
  catch(e){if(safe())setMessage(e.message||String(e));}finally{pendingRef.current=false;if(safe())setBusy(false);}
 }
 // Only one automatic attempt for a pending operation on verified reconnect;
 // transport failures remain pending for an explicit retry, never a tight loop.
 useEffect(()=>{if(!online){autoAttemptRef.current=null;return;}if(!unlocked||!cloudSnapshot||disabled||busy||pendingRef.current||queue?.failedCount||queue?.conflictCount)return;const op=queue?.outstanding[0]?.status==="pending"?queue.outstanding[0]:null;if(!op||autoAttemptRef.current===op.id)return;autoAttemptRef.current=op.id;void manualSync();},[online,unlocked,cloudSnapshot,disabled,busy,queue]);
 async function retryFailed(id){
  if(disabled||busy||!unlocked||!safe()||!online)return;
  setBusy(true);
  try{setQueue(await controller.current.retryFailed(id));await synchronize();if(safe()){setMode("review");setSplitRevision(n=>n+1);}}
  catch(e){if(safe())setMessage(e.message||String(e));}finally{if(safe())setBusy(false);}
 }
 async function keepCloud(op){
  if(disabled||busy||!unlocked||!safe()||!online||!["failed","conflict"].includes(op.status))return;
  if(!localizedFinanceConfirm(t("保留云端版本并放弃这次已拒绝的本地操作？原操作内容及拒绝历史会保留，已保存交易不会被删除。","Keep the cloud version and abandon this rejected local operation? Its intent and rejection history remain; saved transactions are not deleted.")))return;
  setBusy(true);setMessage("");
  try{
   const next=await onRefresh();
   if(!safe()||next?.ownerId!==ownerId)throw Error("Fresh verified cloud snapshot unavailable");
   const q=await controller.current.keepCloud(op.id,next,true);
   if(safe()){const local=await controller.current.readConfirmed();if(!safe())return;setCachedSnapshot(local.snapshot);setLeaseExpiresAt(local.expiresAt);setQueue(q);setMode("review");setSplitRevision(n=>n+1);setMessage(t("已保留云端版本，可创建新的更正操作。","Cloud version retained. You may create a new corrected operation."));}
  }catch(e){if(safe())setMessage(e.message||String(e));}finally{if(safe())setBusy(false);}
 }
 async function signOut(){
  if(busy||disabled)return;
  if((!unlocked||queue?.hasUnconfirmed)&&!localizedFinanceConfirm(t("本机可能仍有未同步操作。退出会锁定加密资料，不会清除队列。确定退出？","This device may have unsynchronized operations. Sign out locks encrypted data without clearing the queue. Continue?")))return;
  controller.current?.lock();setCachedSnapshot(null);setQueue(null);setPassphrase("");setUnlocked(false);await onSignOut();
 }
 return <div className="space-y-4">
 <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><b>TEST · {t("独立内部开发工作区","Isolated internal development workspace")}</b><p>{t("仅使用虚构数据。旧版写入界面被隔离，本工作区普通记账、转账、分账、结算、预算和 Activity 操作先加密持久化再发送。不是正式验收版本，完整离线启动、跨币种结算／退款、外币钱包及旧功能整合仍待完成。","Use fictional data only. Legacy writers are isolated. Workspace ordinary records, transfers, splits, settlements, budgets and Activity operations are encrypted before dispatch. Not the acceptance build; full offline startup, cross-currency settlement/refund, foreign wallets and legacy integration remain unfinished.")}</p></div>
 {offline&&<div role="status" className="rounded-xl border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950"><b>{t("离线／云端暂不可核对","Offline / cloud verification unavailable")}</b><p>{t("仅显示已解锁的本机历史快照。待同步操作不会计入已确认余额。","Only the unlocked local historical snapshot is shown. Pending operations are excluded from confirmed balances.")} {snapshot?.asOfDate??""}</p>{online&&<p>{t("网络已连接但云端尚未核对，禁止创建新操作。","Network connected but cloud unverified; new operations blocked.")}</p>}</div>}
 <div className="flex flex-wrap items-center gap-2"><button type="button" className={btn} disabled={busy||disabled} onClick={signOut}>{t("安全退出登录","Sign out safely")}</button></div>
 {!unlocked?<div className="space-y-2 rounded-xl border bg-white p-3"><b>{t("加密操作队列","Encrypted operation queue")}</b><p className="text-xs">{t("输入本机专用密码（至少 12 个字符）。首次创建或解锁已有队列；不会重置或覆盖已有资料。不是 Supabase 登录密码。","Use a device-only passphrase of at least 12 characters. Initialize or unlock existing queue; never reset or overwrite. Not your Supabase password.")}</p><input type="password" className={input} value={passphrase} onChange={e=>setPassphrase(e.target.value)} autoComplete="off" minLength={12} maxLength={256}/><button type="button" className={btn} disabled={busy||disabled||passphrase.length<12} onClick={unlock}>{offline?t("离线解锁已有队列","Unlock existing offline vault"):t("创建／解锁","Initialize / unlock")}</button></div>:<div className="space-y-2 rounded-xl border bg-white p-3"><b>{t("已解锁加密队列","Encrypted queue unlocked")}</b><p>{t("待同步","Pending")}: {queue?.pendingCount??0} · {t("失败","Failed")}: {queue?.failedCount??0} · {t("冲突","Conflict")}: {queue?.conflictCount??0} · {t("等待读取核对","Awaiting snapshot")}: {queue?.awaitingSnapshotCount??0} · {t("已放弃（留存历史）","Abandoned (audit retained)")}: {queue?.abandonedCount??0}</p><button type="button" className={btn} disabled={busy||disabled||!online} onClick={manualSync}>{t("同步并重新核对","Synchronize and verify")}</button>
 {queue?.outstanding.map(op=><div key={op.id} className="rounded-xl bg-slate-50 p-2 text-xs"><b>{op.kind} · {op.status}</b><p>{op.id}</p>{op.lastError&&<p>{op.lastError}</p>}{op.status==="failed"&&<button type="button" className={btn} disabled={busy||disabled||!online} onClick={()=>retryFailed(op.id)}>{t("重试原操作","Retry original")}</button>}{["failed","conflict"].includes(op.status)&&<button type="button" className={btn} disabled={busy||disabled||!online} onClick={()=>keepCloud(op)}>{t("核对并保留云端版本","Verify and keep cloud")}</button>}</div>)}
 {pendingEstimate&&<div className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><b>{t("待同步新增交易的预计影响（不是已确认金额）","Estimated impact of pending creates (not confirmed money)")}</b><p>{pendingEstimate.count} · {pendingEstimate.asOfDate} · {t("未来日期暂不计入","Future-dated excluded")}: {pendingEstimate.futureCount}</p><p>{t("预计个人收入","Estimated income")}: {v3Money(pendingEstimate.incomeMinor)} · {t("预计个人消费","Estimated expense")}: {v3Money(pendingEstimate.expenseMinor)}</p><p>{t("预计现金净变化","Estimated cash change")}: {v3Money(pendingEstimate.cashMinor)} · {t("预计新增应收／应付","Estimated new receivable / payable")}: {v3Money(pendingEstimate.receivableMinor)} / {v3Money(pendingEstimate.payableMinor)}</p>{pendingEstimate.accounts.map(a=><p className="text-xs" key={a.method}>{a.method}: {v3Money(a.minor)}</p>)}<p className="text-xs">{t("仅假设这些操作全部获云端接受，不代表已记账；未确认回执或云端版本冲突可能改变结果。","Assumes all listed operations are accepted. Unverified acknowledgements or cloud conflicts may change the result.")}</p></div>}
 {pendingEstimateError&&<p role="alert" className="text-xs text-red-800">{pendingEstimateError}</p>}
 {queue?.conflictCount>0&&<p className="text-xs text-red-800">{t("冲突需人工核对，原操作不会被自动覆盖或删除。新写入暂时阻止。","Conflict requires review; original intent is never automatically overwritten or discarded. New writes blocked.")}</p>}</div>}
 {snapshot&&<><div className="flex flex-wrap gap-2">{[["review",t("核对与资料","Review and data")],["ordinary",t("普通记账与转账","Ordinary records and transfers")],["split",t("新增分账","New split")],["activity",t("活动管理","Manage Activities")],...(snapshot.splitChangeAuthority===1?[["split-change",t("编辑分账／回收站","Edit splits / recycle bin")]]:[]),["split-move",t("分账活动关联","Split Activity link")],["debt",t("债务结算","Settle debts")],["refund",t("商家退款","Merchant refund")],["fx",t("实际扣款确认","Confirm FX debit")],["wallet",t("外币现金","Foreign cash")]].map(([k,v])=><button key={k} type="button" className={btn+(mode===k?" ring-2 ring-blue-500":"")} disabled={busy||disabled} onClick={()=>setMode(k)}>{v}</button>)}</div>
 <div hidden={disabled||mode!=="review"}><FinanceV3ReviewPanel onSettingsSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)} settingsDisabled={blocked} balanceLimit={balanceLimit} snapshot={snapshot} guarded disabled={blocked||offline} ownerIsCurrent={safe} selectedDebtKey={selectedDebtKey} debtOpenRequest={debtOpenRequest} onCreateContact={onCreateContact} onChangeContact={onChangeContact} onChangeDebtState={(debtKey,patch)=>import("./financeV3DebtState.js").then(({buildV3DebtStateCommand})=>{const command=buildV3DebtStateCommand({snapshot,debtKey,operationId:crypto.randomUUID(),...patch});return submit("debt.state",command.operationId,command);})} receiptActions={receiptActions}/></div>
 <React.Suspense fallback={<p role="status">Loading...</p>}>
 {mode==="ordinary"&&<OriginalTransactions key={splitRevision} snapshot={draftSnapshot} disabled={blocked} createDisabled={createBlocked} onSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)}/>}
 {mode==="split"&&<SplitEditor key={splitRevision} snapshot={draftSnapshot} form={{date:draftSnapshot.asOfDate,category:usableCategories[0],note:"",amount:""}} categories={usableCategories} methods={usableMethods} disabled={createBlocked} writeEnabled={true} onConfirm={cmd=>submit("split.create",cmd.operationId,cmd.payload)} onClose={()=>{setMode("review");setSplitRevision(n=>n+1);}}/>}
 {mode==="activity"&&<ActivityEditor snapshot={draftSnapshot} disabled={blocked} onSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)}/>}
 {mode==="split-change"&&<SplitChangeEditor snapshot={draftSnapshot} disabled={blocked} categories={usableCategories} methods={usableMethods} onSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)}/>}
 {mode==="split-move"&&<SplitMoveEditor snapshot={draftSnapshot} disabled={blocked} onSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)}/>}
 {mode==="wallet"&&<WalletEditor snapshot={draftSnapshot} disabled={blocked} methods={usableMethods} categories={usableCategories} onSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)}/>}
 {mode==="fx"&&<FxConfirmationEditor snapshot={draftSnapshot} disabled={blocked} onSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)}/>}
 {mode==="refund"&&<RefundEditor snapshot={draftSnapshot} methods={usableMethods} disabled={blocked} onSubmit={cmd=>submit(cmd.kind,cmd.operationId,cmd)}/>}
 {mode==="debt"&&<SettlementEditor snapshot={draftSnapshot} methods={usableMethods} disabled={blocked} onSubmit={e=>submit("debt.append",e.operationId,e)}/>}
 </React.Suspense></>}
 {message&&<p role="status" className="rounded-xl bg-slate-100 p-3 text-sm">{message}</p>}
 </div>;
}

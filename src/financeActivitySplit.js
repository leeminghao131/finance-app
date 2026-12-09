// Activity-only split arithmetic. No database, global state or legacy record writes.
import {currencyDigits,makeFxSnapshot,normalizeFxInput} from "./financeFx.js";
import {requireCalendarDate} from "./financeCalendar.js";
const MAX=99999999999999;
const SELF="self";
const integer=(n)=>Number.isSafeInteger(n)&&n>=0&&n<=MAX;
const exact=(n)=>{if(!integer(n))throw Error("Split exceeds safe money range");return n;};
function minor(text,digits,zero=false){
 const s=String(text??"").trim(),m=s.match(/^(\d+)(?:\.(\d+))?$/);
 if(!m||(m[2]??"").length>digits)throw Error("Invalid amount or decimal places");
 const n=Number(BigInt(m[1])*10n**BigInt(digits)+BigInt((m[2]??"").padEnd(digits,"0")||"0"));
 if(!integer(n)||(!zero&&n===0))throw Error("Amount outside safe range");
 return n;
}
const nonempty=(v,max)=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const validId=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export function splitMinorText(n,digits=2){exact(n);const scale=10**digits;return digits?Math.floor(n/scale)+"."+String(n%scale).padStart(digits,"0"):String(n);}
// Largest remainder, stable input order for equal remainders. Conserves every minor unit.
export function allocateSplitMinor(total,weights){
 exact(total);if(!Array.isArray(weights)||!weights.length||weights.some(w=>!integer(w)))throw Error("Invalid split weights");
 const sum=weights.reduce((a,w)=>a+BigInt(w),0n);
 if(sum===0n)throw Error("Choose at least one positive share");
 const parts=weights.map((w,i)=>{const n=BigInt(total)*BigInt(w);return {i,n:Number(n/sum),r:n%sum};});
 let left=total-parts.reduce((a,p)=>a+p.n,0);
 for(const p of parts.slice().sort((a,b)=>a.r===b.r?a.i-b.i:a.r>b.r?-1:1)){if(left===0)break;p.n++;left--;}
 return parts.map(p=>p.n);
}
// Exactly one automatically calculated remainder; preserve explicit zero and manual input.
export function completeSplitAmounts(amount,currency,ids,values,preferredId=null){
 const result={...values};
 const missing=ids.filter(id=>String(result[id]??"").trim()==="");
 const autoId=preferredId&&ids.includes(preferredId)?preferredId:missing.length===1?missing[0]:null;
 if(!autoId)return {values:result,autoId:null};
 try{
  const digits=currencyDigits(currency),total=minor(amount,digits);
  let rest=BigInt(total);
  for(const id of ids)if(id!==autoId)rest-=BigInt(minor(result[id],digits,true));
  if(rest<0n)throw Error("Shares exceed bill");
  result[autoId]=splitMinorText(Number(rest),digits);
 }catch{result[autoId]="";}
 return {values:result,autoId};
}
// In an existing two-person bill both amounts are populated. The last manually
// edited share is fixed; the other remains the live remainder when the total changes.
export function editSplitAmountDraft(draft,ids,id,value){
 const values={...draft.values,[id]:value};
 if(draft.mode!=="amount")return {...draft,values};
 if(ids.length===2){
  const other=ids.find(x=>x!==id);
  return {...draft,values:{...values,[other]:""},remainderId:other};
 }
 const previous=ids.includes(draft.remainderId)?draft.remainderId:null;
 const remainderId=previous===id?(ids.find(x=>x!==id&&String(values[x]??"").trim()==="")??ids.filter(x=>x!==id).at(-1)??null):previous;
 return {...draft,values,remainderId};
}
// Slider values use integer hundredths of a percent. The remaining shares
// are distributed proportionally, with deterministic rounding to exactly 100%.
export function splitPercentValues(ids,values={}){
 if(!ids.length)return {};
 let weights;
 try{
  weights=ids.map(id=>minor(values[id],2,true));
  if(weights.some(n=>n>10000)||weights.reduce((a,b)=>a+b,0)!==10000)throw Error("Incomplete percentages");
 }catch{weights=allocateSplitMinor(10000,ids.map(()=>1));}
 return Object.fromEntries(ids.map((id,i)=>[id,splitMinorText(weights[i])]));
}
export function adjustSplitPercent(ids,values,id,basisPoints){
 if(ids.length<2||!ids.includes(id)||!Number.isInteger(basisPoints)||basisPoints<0||basisPoints>10000)throw Error("Invalid percentage slider");
 const current=splitPercentValues(ids,values);
 const others=ids.filter(x=>x!==id);
 let weights=others.map(x=>minor(current[x],2,true));
 if(weights.every(x=>x===0))weights=others.map(()=>1);
 const rest=allocateSplitMinor(10000-basisPoints,weights);
 return Object.fromEntries(ids.map(x=>[x,splitMinorText(x===id?basisPoints:rest[others.indexOf(x)])]));
}
export function calculateActivitySplit({activityId,date,currency="MYR",amount,quote=null,category,note="",payerId,method=null,participants,mode,values={}}){
 if(!validId(activityId))throw Error("Select an active Activity");
 requireCalendarDate(date);
 if(!nonempty(category,100)||typeof note!=="string"||note.length>1000)throw Error("Invalid category or note");
 if(!Array.isArray(participants)||participants.length<2||participants.length>30||participants.some(p=>!(p.id===SELF||validId(p.id))||!nonempty(p.name,80)))throw Error("Choose two or more named participants");
 const ids=participants.map(p=>p.id);
 if(new Set(ids).size!==ids.length||new Set(participants.map(p=>p.name.toLowerCase())).size!==ids.length||!ids.includes(SELF)||!ids.includes(payerId))throw Error("Duplicate or missing participant");
 if(payerId===SELF?!nonempty(method,120):method!==null)throw Error("Select your actual payment account only when you pay");
 const digits=currencyDigits(currency),foreignMinor=minor(amount,digits);
 const fx=currency==="MYR"?null:makeFxSnapshot({currency,foreignAmount:normalizeFxInput(amount,currency),quote,recordDate:date});
 const totalMinor=currency==="MYR"?foreignMinor:minor(fx.amount,2);
 let weights;
 if(mode==="equal")weights=ids.map(()=>1);
 else if(mode==="amount"){weights=ids.map(id=>minor(values[id]??"",digits,true));if(weights.reduce((a,v)=>a+BigInt(v),0n)!==BigInt(foreignMinor))throw Error("Shares must exactly equal the bill");}
 else if(mode==="percent"){weights=ids.map(id=>minor(values[id]??"",2,true));if(weights.reduce((a,v)=>a+v,0)!==10000)throw Error("Percentages must total 100%");}
 else if(mode==="ratio")weights=ids.map(id=>minor(values[id]??"",2,true));
 else throw Error("Select a split method");
 const nominal=mode==="amount"?weights:allocateSplitMinor(foreignMinor,weights);
 const myr=allocateSplitMinor(totalMinor,nominal);
 const shares=participants.map((p,i)=>({id:p.id,name:p.name,foreignMinor:nominal[i],myrMinor:myr[i]}));
 const personalMinor=shares.find(p=>p.id===SELF).myrMinor;
 return {activityId,date,currency,foreignDigits:digits,foreignMinor,totalMinor,rate:fx?.fx_rate??null,rateDate:fx?.fx_rate_date??null,rateSource:fx?.fx_provider??null,category,note,payerId,method,mode,shares,personalMinor,cashMinor:payerId===SELF?totalMinor:0};
}
// The net position is positive for a creditor and negative for a debtor.
// Settlements reflect actual transfers between people, not new income/expense.
export function activitySplitPositions(splits,settlements=[]){
 const net=new Map(),names=new Map();
 const adjust=(id,delta)=>{const n=(net.get(id)??0)+delta;if(!Number.isSafeInteger(n)||Math.abs(n)>MAX)throw Error("Settlement exceeds safe range");net.set(id,n);};
 for(const s of splits){
  for(const p of s.shares){names.set(p.id,p.name);adjust(p.id,-exact(p.myrMinor));}
  adjust(s.payerId,exact(s.totalMinor));
 }
 for(const s of settlements){
  if(s.from===s.to||!(s.from===SELF||validId(s.from))||!(s.to===SELF||validId(s.to))||!integer(s.minor)||s.minor===0)throw Error("Invalid settlement");
  adjust(s.from,s.minor);adjust(s.to,-s.minor);
 }
 if([...net.values()].reduce((a,n)=>a+BigInt(n),0n)!==0n)throw Error("Split balances do not reconcile");
 const creditors=[...net].filter(([,n])=>n>0).map(([id,n])=>({id,n})).sort((a,b)=>b.n-a.n||a.id.localeCompare(b.id));
 const debtors=[...net].filter(([,n])=>n<0).map(([id,n])=>({id,n:-n})).sort((a,b)=>b.n-a.n||a.id.localeCompare(b.id));
 const payments=[];let i=0,j=0;
 while(i<debtors.length&&j<creditors.length){const d=debtors[i],c=creditors[j],minor=Math.min(d.n,c.n);payments.push({from:d.id,to:c.id,minor});d.n-=minor;c.n-=minor;if(!d.n)i++;if(!c.n)j++;}
 return {positions:[...net].map(([id,minor])=>({id,name:names.get(id),minor})),payments};
}
// Actual bank debit is optional evidence; locked reference shares and debt never change.
export function actualActivitySplitCashMinor(bill){
 if(!Object.hasOwn(bill,"actualCashMinor"))return exact(bill.cashMinor);
 if(bill.currency==="MYR"||bill.payerId!=="self"||!integer(bill.actualCashMinor)||bill.actualCashMinor===0)throw Error("Invalid actual FX debit");
 return bill.actualCashMinor;
}
export function splitPercentEvidence(bill,values){
 if(bill.mode!=="percent")throw Error("Percent evidence requires percent mode");
 const ids=bill.shares.map(p=>p.id);
 const weights=ids.map(id=>minor(values[id],2,true));
 if(weights.reduce((a,b)=>a+b,0)!==10000)throw Error("Percent evidence must total 100%");
 const allocated=allocateSplitMinor(bill.foreignMinor,weights);
 if(bill.shares.some((p,i)=>p.foreignMinor!==allocated[i]))throw Error("Percent share rounding mismatch");
 return Object.fromEntries(ids.map((id,i)=>[id,weights[i]]));
}
export function verifySplitPercentEvidence(bill){
 const v=bill.percentBps;
 if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==bill.shares.length||bill.shares.some(p=>!Object.hasOwn(v,p.id)||!Number.isSafeInteger(v[p.id])||v[p.id]<0||v[p.id]>10000))throw Error("Invalid percent evidence");
 return splitPercentEvidence(bill,Object.fromEntries(Object.entries(v).map(([id,n])=>[id,splitMinorText(n)])));
}
export function activitySplitTotals(splits,settlements=[],asOfDate){
 requireCalendarDate(asOfDate);
 let personalMinor=0,cashDeltaMinor=0;const movements=[];
 for(const s of splits){if(s.date>asOfDate)continue;personalMinor=exact(personalMinor+s.personalMinor);const cash=actualActivitySplitCashMinor(s);if(cash){cashDeltaMinor-=cash;movements.push({date:s.date,method:s.method,minor:-cash});}}
 for(const s of settlements){if(s.date>asOfDate)continue;const delta=s.from===SELF?-s.minor:s.to===SELF?s.minor:0;if(delta){if(!nonempty(s.method,120))throw Error("Actual settlement account required");cashDeltaMinor+=delta;movements.push({date:s.date,method:s.method,minor:delta});}}
 if(!Number.isSafeInteger(cashDeltaMinor)||Math.abs(cashDeltaMinor)>MAX)throw Error("Split cash exceeds safe range");
 return {personalMinor,cashDeltaMinor,movements};
}

// Changing a roster preserves existing relative shares; a newly selected
// person receives an equal-headcount starting share. Exact 100% always holds.
export function resizeSplitPercent(oldIds,newIds,values){
 if(!newIds.length)return {};
 const old=splitPercentValues(oldIds,values),retained=newIds.filter(id=>oldIds.includes(id)),added=newIds.filter(id=>!oldIds.includes(id));
 if(!retained.length)return splitPercentValues(newIds);
 const weights=retained.map(id=>minor(old[id],2,true));
 const fresh=added.length?allocateSplitMinor(Math.round(10000*added.length/newIds.length),added.map(()=>1)):[];
 const remaining=10000-fresh.reduce((a,b)=>a+b,0);
 const scaled=allocateSplitMinor(remaining,weights.some(Boolean)?weights:retained.map(()=>1));
 const result=new Map([...retained.map((id,i)=>[id,scaled[i]]),...added.map((id,i)=>[id,fresh[i]])]);
 return Object.fromEntries(newIds.map(id=>[id,splitMinorText(result.get(id))]));
}
export function percentFromSavedShares(shares){
 const weights=shares.map(p=>p.foreignMinor);
 if(!weights.some(Boolean))return splitPercentValues(shares.map(p=>p.id));
 const allocated=allocateSplitMinor(10000,weights);
 return Object.fromEntries(shares.map((p,i)=>[p.id,splitMinorText(allocated[i])]));
}

// Preserve the historical method label only when the exact allocation is
// unchanged and the user has not explicitly chosen another method.
export function preserveOriginalSplitMethod(original,next,keepOriginal){
 if(!keepOriginal||next.mode!=="amount"||original.foreignMinor!==next.foreignMinor||original.shares.length!==next.shares.length)return next;
 if(!original.shares.every((p,i)=>p.id===next.shares[i].id&&p.foreignMinor===next.shares[i].foreignMinor&&p.myrMinor===next.shares[i].myrMinor))return next;
 return {...next,mode:original.mode,...(original.percentBps?{percentBps:original.percentBps}:{})};
}
// Payment suggestions must use the same inclusive actual date as the server.
export function activitySplitPositionsOnDate(bills,settlements,date){
 requireCalendarDate(date);
 return activitySplitPositions(bills.filter(b=>b.date<=date&&!b.voided),settlements.filter(p=>p.date<=date&&!p.voided));
}

// Historical rounded shares take precedence over a reconstructed slider for
// unchanged allocation. An intentional allocation edit uses the new slider.
export function calculateActivitySplitWithHistory(input,original=null,percentEvidence=false){
 const candidate=calculateActivitySplit(input);
 if(candidate.mode!=="percent")return candidate;
 if(original?.mode==="percent"&&candidate.currency===original.currency&&candidate.foreignMinor===original.foreignMinor&&
 candidate.shares.length===original.shares.length&&candidate.shares.every((p,i)=>p.id===original.shares[i].id)&&
 original.shares.every(p=>input.values[p.id]===original.sliderValues[p.id])){
  const exactBill=calculateActivitySplit({...input,mode:"amount",values:Object.fromEntries(original.shares.map(p=>[p.id,splitMinorText(p.foreignMinor,original.foreignDigits)]))});
  const result={...exactBill,mode:"percent"};
  if(original.percentBps){verifySplitPercentEvidence({...result,percentBps:original.percentBps});return {...result,percentBps:original.percentBps};}
  return result;
 }
 return percentEvidence?{...candidate,percentBps:splitPercentEvidence(candidate,input.values)}:candidate;
}
export function percentEditHistory(bill){
 if(bill.mode!=="percent")return null;
 const sliderValues=bill.percentBps?Object.fromEntries(Object.entries(bill.percentBps).map(([id,n])=>[id,splitMinorText(n)])):percentFromSavedShares(bill.shares);
 return {mode:bill.mode,currency:bill.currency,foreignMinor:bill.foreignMinor,foreignDigits:bill.foreignDigits,shares:bill.shares,sliderValues,...(bill.percentBps?{percentBps:bill.percentBps}:{})};
}

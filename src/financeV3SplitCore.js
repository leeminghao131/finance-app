// V3 Phase 1 foundation. Pure functions only; not wired to the UI or database.
// All amounts are integer minor units in ONE explicitly selected bill currency.
// MYR recognition, actual FX debit, settlements and persistence are separate stages.
const MAX=99999999999999;
const fail=message=>{throw new Error(message);};
const amount=(value,label="Amount")=>{
  if(!Number.isSafeInteger(value)||value<0||value>MAX)fail(label+" must be a nonnegative safe integer in minor units");
  return value===0?0:value;
};
const signed=(value,label)=>{
  if(!Number.isSafeInteger(value)||Math.abs(value)>MAX)fail(label+" is outside supported minor-unit range");
  return value===0?0:value;
};
const id=value=>{
  if(typeof value!=="string"||!value.trim()||value!==value.trim()||value.length>128)fail("Invalid stable ID");
  return value;
};
const compareId=(a,b)=>a<b?-1:a>b?1:0;
const add=(a,b)=>signed(a+b,"Total");
const sum=values=>values.reduce(add,0);
const array=(value,label)=>{if(!Array.isArray(value))fail(label+" must be an array");return value;};
const ids=participants=>{
  const list=array(participants,"Participants").map(id);
  if(!list.length||list.length>200||new Set(list).size!==list.length)fail("Participants must be distinct and nonempty");
  return list;
};
const exactRows=(rows,people,field)=>{
  const map=new Map();
  for(const row of array(rows,"Allocations")){
    if(!people.includes(row.participantId)||map.has(row.participantId))fail("Unknown or duplicate participant");
    map.set(row.participantId,amount(row[field],field));
  }
  if(map.size!==people.length)fail("Every participant needs an explicit allocation");
  return map;
};
const result=(people,map)=>people.map(participantId=>({participantId,minor:map.get(participantId)||0}));

// Largest remainder with a deterministic stable-ID tie-break. No float multiplication.
function distribute(total,people,weights){
  const denom=[...weights.values()].reduce((n,w)=>n+BigInt(w),0n);
  if(denom<=0n)fail("Total weight must be positive");
  const lines=people.map(participantId=>{
    const numerator=BigInt(total)*BigInt(weights.get(participantId));
    return {participantId,minor:Number(numerator/denom),remainder:numerator%denom};
  });
  let left=total-sum(lines.map(x=>x.minor));
  const ranked=[...lines].sort((a,b)=>a.remainder>b.remainder?-1:a.remainder<b.remainder?1:compareId(a.participantId,b.participantId));
  for(let i=0;i<left;i++)ranked[i].minor++;
  return lines.map(({participantId,minor})=>({participantId,minor}));
}
export const V3_SPLIT_MODES=Object.freeze(["equal","custom","percentage","weighted","itemized","individual"]);
function basic(total,people,rule){
  if(!rule||typeof rule!=="object")fail("Choose a split mode explicitly");
  switch(rule.mode){
    case "equal":return distribute(total,people,new Map(people.map(p=>[p,1])));
    case "custom":{
      const map=exactRows(rule.allocations,people,"minor");
      if(sum([...map.values()])!==total)fail("Custom amounts do not equal bill total");
      return result(people,map);
    }
    case "percentage":{
      const map=exactRows(rule.allocations,people,"basisPoints");
      if(sum([...map.values()])!==10000)fail("Percentages must total exactly 100%");
      return distribute(total,people,map);
    }
    case "weighted":return distribute(total,people,exactRows(rule.allocations,people,"weight"));
    case "individual":{
      if(!people.includes(rule.participantId))fail("Unknown individual");
      return result(people,new Map([[rule.participantId,total]]));
    }
    default:fail("Unsupported or missing split mode");
  }
}
const LINE_KINDS=new Set(["item","tax","service","discount","fee","tip"]);
function lineTotal(line){
  if(!LINE_KINDS.has(line.kind))fail("Unknown item or adjustment kind");
  if(line.kind==="item"){
    const q=amount(line.quantity,"Quantity"),u=amount(line.unitMinor,"Unit price");
    if(q===0)fail("Quantity must be positive");
    const value=BigInt(q)*BigInt(u);
    if(value>BigInt(MAX))fail("Item total exceeds supported range");
    return Number(value);
  }
  const value=amount(line.minor,"Adjustment");
  return line.kind==="discount"?-value:value;
}
export function allocateV3Split({totalMinor,participantIds,rule}){
  const total=amount(totalMinor,"Bill total"),people=ids(participantIds);
  if(total===0)fail("Bill total must be positive");
  if(rule?.mode!=="itemized")return basic(total,people,rule);
  const lines=array(rule.lines,"Itemized lines"),seen=new Set(),byPerson=new Map(people.map(p=>[p,0]));
  if(!lines.length||lines.length>1000)fail("Itemized split needs 1–1000 lines");
  let lineSum=0;
  for(const line of lines){
    const key=id(line.id);
    if(seen.has(key))fail("Duplicate item ID");
    seen.add(key);
    const value=lineTotal(line);
    lineSum=add(lineSum,value);
    // Each item/adjustment must specify its own explicit allocation rule.
    const portions=basic(Math.abs(value),people,line.rule);
    for(const part of portions)byPerson.set(part.participantId,add(byPerson.get(part.participantId),value<0?-part.minor:part.minor));
  }
  if(lineSum!==total)fail("Items and adjustments do not equal final bill");
  if([...byPerson.values()].some(v=>v<0))fail("Discount cannot create a negative final personal share");
  return result(people,byPerson);
}

// A payment is a merchant payment, never a settlement. Funding rows are explicit
// payment -> cost bearer assignments. Never infer a creditor from net differences.
export function validateV3SplitFunding({totalMinor,participantIds,selfId,allocations,payments,funding}){
  const total=amount(totalMinor,"Bill total"),people=ids(participantIds),self=id(selfId);
  if(total===0||!people.includes(self))fail("A positive bill must include its owner");
  const shares=exactRows(allocations,people,"minor");
  if(sum([...shares.values()])!==total)fail("Shares do not equal bill total");
  const payMap=new Map();
  for(const p of array(payments,"Payments")){
    const paymentId=id(p.id),payer=id(p.payerId),minor=amount(p.minor,"Payment");
    if(!people.includes(payer)||payMap.has(paymentId)||minor===0)fail("Invalid or duplicate payment");
    if(payer===self)id(p.methodId);
    else if(p.methodId!=null)id(p.methodId);
    payMap.set(paymentId,{id:paymentId,payerId:payer,minor,methodId:p.methodId??null});
  }
  if(sum([...payMap.values()].map(p=>p.minor))!==total)fail("Payments do not equal bill total");
  const paymentTotals=new Map(),shareTotals=new Map(),pairs=new Map();
  const debts=new Map(),cash=new Map();
  for(const p of payMap.values()){
    if(p.payerId===self)cash.set(p.methodId,add(cash.get(p.methodId)||0,-p.minor));
  }
  for(const f of array(funding,"Funding allocations")){
    const payment=payMap.get(f.paymentId),bearer=id(f.participantId),minor=amount(f.minor,"Funding");
    if(!payment||!people.includes(bearer)||minor===0)fail("Invalid funding allocation");
    const used=pairs.get(payment.id)||new Set();
    if(used.has(bearer))fail("Duplicate payment-to-participant funding allocation");
    used.add(bearer);pairs.set(payment.id,used);
    paymentTotals.set(payment.id,add(paymentTotals.get(payment.id)||0,minor));
    shareTotals.set(bearer,add(shareTotals.get(bearer)||0,minor));
    if(payment.payerId===bearer)continue;
    let direction,contactId;
    if(payment.payerId===self){direction="receivable";contactId=bearer;}
    else if(bearer===self){direction="payable";contactId=payment.payerId;}
    else continue;
    const key=JSON.stringify([direction,contactId]);
    const prior=debts.get(key);
    debts.set(key,{direction,contactId,minor:add(prior?.minor||0,minor)});
  }
  for(const p of payMap.values())if(paymentTotals.get(p.id)!==p.minor)fail("Funding rows do not equal payment");
  for(const person of people)if((shareTotals.get(person)||0)!==shares.get(person))fail("Funding columns do not equal personal share");
  const personalExpenseMinor=shares.get(self);
  const selfMerchantPaidMinor=sum([...cash.values()].map(value=>-value));
  if(personalExpenseMinor===0&&selfMerchantPaidMinor===0)fail("Unrelated third-party bill");
  const obligations=[...debts.values()].sort((a,b)=>compareId(a.contactId,b.contactId)||compareId(a.direction,b.direction));
  const receivableMinor=sum(obligations.filter(d=>d.direction==="receivable").map(d=>d.minor));
  const payableMinor=sum(obligations.filter(d=>d.direction==="payable").map(d=>d.minor));
  if(selfMerchantPaidMinor!==personalExpenseMinor+receivableMinor-payableMinor)fail("Owner conservation invariant failed");
  return {personalExpenseMinor,selfMerchantPaidMinor,merchantCashMinor:selfMerchantPaidMinor===0?0:-selfMerchantPaidMinor,
    cashByMethod:[...cash].sort((a,b)=>compareId(a[0],b[0])).map(([methodId,minor])=>({methodId,minor})),
    obligations,receivableMinor,payableMinor};
}
export function previewV3Split(input){
  const allocations=allocateV3Split(input);
  return {allocations,...validateV3SplitFunding({...input,allocations})};
}

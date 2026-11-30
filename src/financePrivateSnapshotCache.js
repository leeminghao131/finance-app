// Local display cache ONLY. No cloud requests, tokens, passwords or write paths.
// AES-GCM protects bytes at rest; the origin-local non-extractable CryptoKey
// does NOT protect against malicious same-origin scripts or a compromised device.
const DB="mh-finance-private-snapshot-v1",STORE="snapshots",SCHEMA=1;
export const SNAPSHOT_TTL=24*60*60*1000;
const MAX_BYTES=12*1024*1024;
const enc=new TextEncoder(),dec=new TextDecoder();
const keyFor=owner=>"test:"+owner;
const aad=(owner,epoch)=>enc.encode(DB+"|"+owner+"|"+epoch+"|"+SCHEMA);
function checkOwner(owner){if(typeof owner!=="string"||!owner||owner.length>128)throw Error("Invalid owner");}
function openDb(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE);};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error("Cache blocked"));
  });
}
async function transaction(mode,fn){
  const db=await openDb();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,mode),store=tx.objectStore(STORE);
    let result;tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(tx.error||Error("Cache transaction aborted"));tx.onerror=()=>reject(tx.error);
    try{fn(store,v=>{result=v},tx);}catch(e){tx.abort();reject(e);}
  });}finally{db.close();}
}
export async function getCacheGrant(owner){
  checkOwner(owner);
  return transaction("readonly",(s,done)=>{const r=s.get(keyFor(owner));r.onsuccess=()=>done(r.result||null);});
}
export async function enablePrivateSnapshot(owner,isCurrent){
  checkOwner(owner);
  const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const epoch=crypto.randomUUID();
  return transaction("readwrite",(s,done)=>{
    const r=s.get(keyFor(owner));r.onsuccess=()=>{
      if(!isCurrent()){done(false);return;}
      if(r.result){done(true);return;}
      s.put({owner,epoch,key,verifiedAt:0},keyFor(owner));done(true);
    };
  });
}
export async function clearPrivateSnapshot(owner){
  if(!owner)return;
  checkOwner(owner);
  await transaction("readwrite",(s,done)=>{s.delete(keyFor(owner));done(true);});
}
export function validSnapshotEnvelope(value,owner,now=Date.now()){
  return value?.schema===SCHEMA&&value.owner===owner&&Number.isSafeInteger(value.verifiedAt)&&
    value.verifiedAt<=now&&now-value.verifiedAt<SNAPSHOT_TTL&&/^\d{4}-\d{2}-\d{2}$/.test(value.asOf)&&
    ["records","deletedRecords","transfers","deletedTransfers","monthRows","activities","activityLinks","claims","repayments"].every(k=>Array.isArray(value.snapshot?.[k]));
}
export async function sealFinanceSnapshot(value,key,owner,epoch){
  const bytes=enc.encode(JSON.stringify(value));
  if(bytes.byteLength>MAX_BYTES)throw Error("Snapshot exceeds local size limit");
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(owner,epoch)},key,bytes);
  return {iv,ciphertext};
}
export async function openFinanceSnapshot(grant,owner,now=Date.now()){
  if(!grant||grant.owner!==owner||!grant.ciphertext||!grant.iv||grant.ciphertext.byteLength>MAX_BYTES+16)return null;
  const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv:grant.iv,additionalData:aad(owner,grant.epoch)},grant.key,grant.ciphertext);
  const value=JSON.parse(dec.decode(bytes));
  return validSnapshotEnvelope(value,owner,now)?value:null;
}
export async function savePrivateSnapshot(value,isCurrent){
  if(!validSnapshotEnvelope(value,value.owner)||!isCurrent())return false;
  const grant=await getCacheGrant(value.owner);
  if(!grant||grant.owner!==value.owner||!isCurrent())return false;
  const sealed=await sealFinanceSnapshot(value,grant.key,value.owner,grant.epoch);
  // A second read inside the SAME write transaction prevents a late save from
  // resurrecting a cache after logout or opt-out, or overwriting a newer cache.
  return transaction("readwrite",(s,done)=>{
    const r=s.get(keyFor(value.owner));r.onsuccess=()=>{
      const latest=r.result;
      if(!isCurrent()||latest?.epoch!==grant.epoch||latest.verifiedAt>value.verifiedAt){done(false);return;}
      s.put({...latest,...sealed,verifiedAt:value.verifiedAt},keyFor(value.owner));done(true);
    };
  });
}

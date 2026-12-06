// TEST-only encrypted local vault. No App integration and no financial plaintext
// in localStorage. The storage adapter atomically replaces snapshot + journal.
// A device-local passphrase unlocks an already online-verified owner's cache;
// it is NOT a Supabase login. Remote writes always need normal online auth.
import {v3Uuid} from "./financeV3Contacts.js";
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {validateV3OfflineJournal,assertV3OfflineJournalTransition,inspectV3OfflineQueue} from "./financeV3OfflineJournal.js";
const SCHEMA=1,ITERATIONS=600000,MAX_LEASE=7*86400000,MAX_BYTES=64*1024*1024;
const encoder=new TextEncoder(),decoder=new TextDecoder("utf-8",{fatal:true});
const checkTime=t=>{if(!Number.isSafeInteger(t)||t<=0)throw Error("Invalid offline device time");return t;};
const revision=n=>{if(!Number.isSafeInteger(n)||n<1)throw Error("Invalid vault revision");return n;};
function cryptoOf(c){
 if(!c?.subtle?.importKey||!c?.subtle?.deriveKey||!c?.subtle?.encrypt||!c?.subtle?.decrypt||!c?.getRandomValues)throw Error("Secure device encryption unavailable");
 return c;
}
function random(c,n){return c.getRandomValues(new Uint8Array(n));}
function bytes(v,n){return v instanceof Uint8Array&&(n===undefined||v.byteLength===n);}
function sameBytes(a,b){return bytes(a)&&bytes(b)&&a.length===b.length&&a.every((v,i)=>v===b[i]);}
function validateEnvelope(e,ownerId){
 if(e?.schema!==SCHEMA||e.target!=="test"||e.ownerId!==ownerId||e.iterations!==ITERATIONS||!bytes(e.salt,16)||!bytes(e.iv,12)||!bytes(e.ciphertext)||e.ciphertext.length<16||e.ciphertext.length>MAX_BYTES+16)throw Error("Invalid encrypted vault envelope");
 revision(e.revision);return e;
}
async function derive(c,passphrase,salt){
 if(typeof passphrase!=="string"||[...passphrase].length<12||[...passphrase].length>256)throw Error("Use a device passphrase of at least 12 characters");
 const raw=encoder.encode(passphrase);
 try{
  const material=await c.subtle.importKey("raw",raw,"PBKDF2",false,["deriveKey"]);
  return await c.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:ITERATIONS},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
 }finally{raw.fill(0);}
}
function aad(e){return encoder.encode(JSON.stringify(["MH-Finance-V3",e.schema,e.target,e.ownerId,e.revision,e.iterations]));}
function validatePlain(p,ownerId,now){
 if(p?.schema!==SCHEMA||p.ownerId!==ownerId||!Number.isSafeInteger(p.verifiedAt)||!Number.isSafeInteger(p.expiresAt)||p.verifiedAt<=0||p.expiresAt<=p.verifiedAt||p.expiresAt-p.verifiedAt>MAX_LEASE)throw Error("Invalid offline authorization lease");
 if(checkTime(now)<p.verifiedAt)throw Error("Device clock predates online verification");
 if(now>=p.expiresAt)throw Error("Offline authorization expired; online verification required");
 validateV3OfflineJournal(p.journal,ownerId);
 return p;
}
async function encrypt(c,key,ownerId,rev,salt,plain){
 const e={schema:SCHEMA,target:"test",ownerId,revision:revision(rev),iterations:ITERATIONS,salt:new Uint8Array(salt),iv:random(c,12)};
 const raw=encoder.encode(JSON.stringify(plain));
 if(raw.length>MAX_BYTES){raw.fill(0);throw Error("Encrypted vault exceeds supported size");}
 try{return {...e,ciphertext:new Uint8Array(await c.subtle.encrypt({name:"AES-GCM",iv:e.iv,additionalData:aad(e),tagLength:128},key,raw))};}
 finally{raw.fill(0);}
}
async function decrypt(c,key,e,ownerId){
 validateEnvelope(e,ownerId);
 let raw;
 try{
  raw=new Uint8Array(await c.subtle.decrypt({name:"AES-GCM",iv:e.iv,additionalData:aad(e),tagLength:128},key,e.ciphertext));
  return JSON.parse(decoder.decode(raw));
 }catch{throw Error("Offline unlock failed or encrypted data is damaged");}
 finally{raw?.fill(0);}
}
// Browser adapter: one object per owner; both financial snapshot and operation
// queue are inside that encrypted object. IDB readwrite transaction provides CAS
// across tabs. No delete/reset method: explicit pending-data export is a future gate.
export function createV3IndexedDBVaultStore(indexedDB){
 if(!indexedDB?.open)throw Error("IndexedDB unavailable");
 let opened=null;
 function db(){
  if(opened)return opened;
  opened=new Promise((resolve,reject)=>{
   const req=indexedDB.open("mh-finance-v3-test-vault",1);
   let blocked=false;
   req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("encrypted"))req.result.createObjectStore("encrypted",{keyPath:"ownerId"});};
   req.onblocked=()=>{blocked=true;opened=null;reject(Error("Offline vault upgrade blocked by another tab"));};
   req.onerror=()=>{opened=null;reject(req.error||Error("Offline storage unavailable"));};
   req.onsuccess=()=>{const d=req.result;if(blocked){d.close();return;}d.onversionchange=()=>{d.close();opened=null;};resolve(d);};
  });
  return opened;
 }
 async function read(ownerId){
  v3Uuid(ownerId,"owner ID");const d=await db();
  return new Promise((resolve,reject)=>{
   const tx=d.transaction("encrypted","readonly"),request=tx.objectStore("encrypted").get(ownerId);
   let value=null;
   request.onsuccess=()=>{value=request.result??null;};
   tx.oncomplete=()=>resolve(value);
   tx.onabort=()=>reject(tx.error||Error("Offline storage read aborted"));
   tx.onerror=()=>reject(tx.error||request.error||Error("Offline storage read failed"));
  });
 }
 async function compareAndSwap(ownerId,expectedRevision,envelope){
  v3Uuid(ownerId,"owner ID");validateEnvelope(envelope,ownerId);
  if(expectedRevision!==null)revision(expectedRevision);
  if(envelope.revision!==(expectedRevision??0)+1)throw Error("Invalid next vault revision");
  const d=await db();
  return new Promise((resolve,reject)=>{
   const tx=d.transaction("encrypted","readwrite"),store=tx.objectStore("encrypted"),request=store.get(ownerId);
   let changed=false;
   request.onsuccess=()=>{
    const old=request.result;
    if((old?.revision??null)!==expectedRevision)return;
    if(old&&(!sameBytes(old.salt,envelope.salt)||old.ownerId!==ownerId))return;
    store.put(envelope);changed=true;
   };
   tx.oncomplete=()=>resolve(changed);
   tx.onabort=()=>reject(tx.error||Error("Offline storage transaction aborted; previous state retained"));
   tx.onerror=()=>reject(tx.error||Error("Offline storage write failed"));
  });
 }
 async function close(){const p=opened;opened=null;if(p)try{(await p).close();}catch{}}
 return {read,compareAndSwap,close};
}
export async function verifyV3OfflineOwnerTest(client,{target,ownerId}){
 v3Uuid(ownerId,"owner ID");
 if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Offline vault is TEST only");
 const {data,error}=await client.auth.getUser();
 if(error)throw error;
 if(data?.user?.id!==ownerId)throw Error("Offline vault owner not authenticated");
 return data.user.id;
}
// Injected online verifier is an internal seam; future App integration must use
// verifyV3OfflineOwnerTest with the actual authenticated TEST client.
export function createV3OfflineVault({store,cryptoProvider,verifyOnlineOwner,now=Date.now}){
 const c=cryptoOf(cryptoProvider);
 if(!store?.read||!store?.compareAndSwap||typeof verifyOnlineOwner!=="function"||typeof now!=="function")throw Error("Offline vault dependencies unavailable");
 async function checkOwner(ownerId){if(await verifyOnlineOwner(ownerId)!==ownerId)throw Error("Online owner verification failed");}
 function session(ownerId,key,salt,initial){
  let active=true,lastSeen=initial.revision,busy=false;
  const assertActive=()=>{if(!active)throw Error("Offline vault locked");};
  async function current({allowExpired=false}={}){
   assertActive();
   const e=validateEnvelope(await store.read(ownerId),ownerId);
   if(!sameBytes(salt,e.salt)||e.revision<lastSeen)throw Error("Offline vault changed or rolled back");
   const p=await decrypt(c,key,e,ownerId);
   assertActive();
   const t=checkTime(now());
   // An expired cache can be renewed only after successful online verification.
   validatePlain(p,ownerId,allowExpired&&t>=p.expiresAt?p.expiresAt-1:t);
   lastSeen=e.revision;
   return {e,p};
  }
  async function read(){const {e,p}=await current();return {revision:e.revision,journal:structuredClone(p.journal),verifiedAt:p.verifiedAt,expiresAt:p.expiresAt};}
  async function write(expectedRevision,makePlain,{renew=false}={}){
   assertActive();if(busy)throw Error("Offline vault write already in progress");busy=true;
   try{
    const {e,p}=await current({allowExpired:renew});
    if(e.revision!==expectedRevision)throw Error("Offline vault revision conflict; reload before retry");
    const next=await makePlain(p);
    assertActive();validatePlain(next,ownerId,checkTime(now()));
    assertV3OfflineJournalTransition(p.journal,next.journal);
    const sealed=await encrypt(c,key,ownerId,e.revision+1,salt,next);
    assertActive();
    if(!await store.compareAndSwap(ownerId,e.revision,sealed))throw Error("Offline vault revision conflict; no changes applied");
    lastSeen=sealed.revision;
    return {revision:sealed.revision,journal:structuredClone(next.journal),verifiedAt:next.verifiedAt,expiresAt:next.expiresAt};
   }finally{busy=false;}
  }
  async function save(journal,expectedRevision){const frozen=structuredClone(journal);return write(expectedRevision,p=>({...p,journal:frozen}));}
  async function renew(expectedRevision){
   return write(expectedRevision,async p=>{await checkOwner(ownerId);const t=checkTime(now());if(t<p.verifiedAt)throw Error("Device clock predates online verification");return {...p,verifiedAt:t,expiresAt:t+MAX_LEASE};},{renew:true});
  }
  async function logoutStatus(){const {p}=await current();return inspectV3OfflineQueue(p.journal);}
  function lock(){if(busy)throw Error("Offline vault write in progress; cannot lock yet");active=false;key=null;salt=null;}
  return {read,save,renew,logoutStatus,lock};
 }
 async function initialize({ownerId,passphrase,journal}){
  v3Uuid(ownerId,"owner ID");await checkOwner(ownerId);
  if(await store.read(ownerId)!==null)throw Error("Existing offline vault will not be overwritten");
  const frozen=structuredClone(validateV3OfflineJournal(journal,ownerId)),salt=random(c,16),key=await derive(c,passphrase,salt),t=checkTime(now());
  const p={schema:SCHEMA,ownerId,verifiedAt:t,expiresAt:t+MAX_LEASE,journal:frozen};
  const e=await encrypt(c,key,ownerId,1,salt,p);
  await checkOwner(ownerId);
  if(!await store.compareAndSwap(ownerId,null,e))throw Error("Existing offline vault will not be overwritten");
  return session(ownerId,key,salt,e);
 }
 async function unlock({ownerId,passphrase}){
  v3Uuid(ownerId,"owner ID");const e=validateEnvelope(await store.read(ownerId),ownerId),key=await derive(c,passphrase,e.salt);
  const p=await decrypt(c,key,e,ownerId);validatePlain(p,ownerId,checkTime(now()));
  return session(ownerId,key,new Uint8Array(e.salt),e);
 }
 // An expired cache is not readable offline. Online verification plus correct
 // device passphrase can renew without deleting unsynchronized history.
 async function unlockOnline({ownerId,passphrase}){
  v3Uuid(ownerId,"owner ID");await checkOwner(ownerId);
  const e=validateEnvelope(await store.read(ownerId),ownerId),key=await derive(c,passphrase,e.salt);
  const p=await decrypt(c,key,e,ownerId),t=checkTime(now());
  validatePlain(p,ownerId,t>=p.expiresAt?p.expiresAt-1:t);
  const s=session(ownerId,key,new Uint8Array(e.salt),e);
  await s.renew(e.revision);
  return s;
 }
 return {initialize,unlock,unlockOnline};
}

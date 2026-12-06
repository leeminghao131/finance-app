// Private TEST receipt metadata + local image processing + exact-byte upload recovery.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {v3Uuid} from "./financeV3Contacts.js";
const BUCKET="mh-finance-v3-test-receipts",MAX=4*1024*1024,INPUT_MAX=20*1024*1024;
function integer(v,label,max=Number.MAX_SAFE_INTEGER){
 const n=Number(v);if(!Number.isSafeInteger(n)||n<1||n>max)throw Error("Invalid "+label);return n;
}
function sourceId(type,id){
 if(type==="record"){
  if(typeof id!=="string"||!/^[1-9][0-9]{0,18}$/.test(id)||BigInt(id)>9223372036854775807n)throw Error("Invalid original record ID");
  return id;
 }
 if(type==="split")return v3Uuid(id,"split ID");
 throw Error("Unsupported receipt source");
}
function sha(s){if(typeof s!=="string"||!/^[0-9a-f]{64}$/.test(s))throw Error("Invalid receipt digest");return s;}
function timestamp(v){if(typeof v!=="string"||!Number.isFinite(Date.parse(v)))throw Error("Invalid receipt timestamp");return new Date(v).toISOString();}
export function decodeV3Receipt(row,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(row?.user_id!==ownerId)throw Error("Receipt owner mismatch");
 const id=v3Uuid(row.id,"receipt ID"),type=row.source_type,source=sourceId(type,row.source_id);
 if(row.object_path!==ownerId+"/"+id+"/receipt.jpg"||!["pending","ready","archived"].includes(row.status))throw Error("Invalid private receipt authority");
 const createdAt=timestamp(row.created_at),updatedAt=timestamp(row.updated_at);
 if(updatedAt<createdAt)throw Error("Invalid receipt chronology");
 return {ownerId,id,sourceType:type,sourceId:source,path:row.object_path,sha256:sha(row.sha256),sizeBytes:integer(row.size_bytes,"receipt size",MAX),status:row.status,version:integer(row.version,"receipt version"),createdAt,updatedAt};
}
export function validateV3Receipts(receipts,{ownerId,records,deletedRecords,splits}){
 v3Uuid(ownerId,"owner ID");
 if(!Array.isArray(receipts)||!Array.isArray(records)||!Array.isArray(deletedRecords)||!Array.isArray(splits))throw Error("Complete receipt authority required");
 const ids=new Set(),recordIds=new Set([...records,...deletedRecords].map(r=>String(r.id))),splitIds=new Set(splits.map(r=>r.id));
 for(const r of receipts){
  if(r.ownerId!==ownerId||ids.has(r.id))throw Error("Invalid or duplicate receipt owner");
  decodeV3Receipt({user_id:r.ownerId,id:r.id,source_type:r.sourceType,source_id:r.sourceId,object_path:r.path,sha256:r.sha256,size_bytes:r.sizeBytes,status:r.status,version:r.version,created_at:r.createdAt,updated_at:r.updatedAt},ownerId);
  if(!(r.sourceType==="record"?recordIds:splitIds).has(r.sourceId))throw Error("Receipt source missing from verified ledger");
  ids.add(r.id);
 }
 return receipts;
}
async function verifyOwner(client,target,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("Receipts are TEST only");
 const {data,error}=await client.auth.getUser();if(error)throw error;
 if(data?.user?.id!==ownerId)throw Error("Receipt owner not authenticated");
}
export async function digestV3Receipt(blob,cryptoProvider){
 if(!(blob instanceof Blob)||!blob.size||blob.size>MAX||!cryptoProvider?.subtle?.digest)throw Error("Invalid receipt bytes");
 const bytes=await cryptoProvider.subtle.digest("SHA-256",await blob.arrayBuffer());
 return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
}
export async function verifyV3ReceiptBytes(blob,receipt,cryptoProvider){
 if(!(blob instanceof Blob)||blob.size!==receipt.sizeBytes||!["image/jpeg","application/octet-stream",""].includes(blob.type)||await digestV3Receipt(blob,cryptoProvider)!==receipt.sha256)throw Error("Receipt bytes do not match verified attachment");
 // No arbitrary HTML/SVG document preview. Always return a JPEG Blob.
 const head=new Uint8Array(await blob.slice(0,3).arrayBuffer());
 if(head[0]!==255||head[1]!==216||head[2]!==255)throw Error("Invalid JPEG receipt");
 return new Blob([blob],{type:"image/jpeg"});
}
export async function prepareV3ReceiptImage(file,{cryptoProvider=globalThis.crypto,decode=globalThis.createImageBitmap,document=globalThis.document}={}){
 if(!(file instanceof Blob)||!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size<1||file.size>INPUT_MAX)throw Error("Choose a JPEG, PNG or WebP image up to 20 MB");
 if(typeof decode!=="function"||!document?.createElement)throw Error("Device image decoding unavailable");
 const image=await decode(file);
 try{
  const {width,height}=image;
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width*height>40000000)throw Error("Image exceeds safe decoding size");
  const scale=Math.min(1,1800/Math.max(width,height)),canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext("2d");if(!ctx)throw Error("Image processing unavailable");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
  let blob;
  for(const quality of [.86,.72,.58]){
   blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error("Image compression failed")),"image/jpeg",quality));
   if(blob.size<=MAX)break;
  }
  if(!blob?.size||blob.size>MAX)throw Error("Compressed receipt exceeds 4 MB");
  const sha256=await digestV3Receipt(blob,cryptoProvider);
  const verified=await verifyV3ReceiptBytes(blob,{sizeBytes:blob.size,sha256},cryptoProvider);
  return {blob:verified,sizeBytes:verified.size,sha256};
 }finally{image.close?.();}
}
function verifyIdentity(r,expected){
 if(r.id!==expected.id||r.sourceType!==expected.sourceType||r.sourceId!==expected.sourceId||r.sha256!==expected.sha256||r.sizeBytes!==expected.sizeBytes)throw Error("Receipt reservation conflict");
 return r;
}
export async function uploadV3ReceiptTest(client,{target,ownerId,id,sourceType,sourceId:source,prepared,cryptoProvider=globalThis.crypto}){
 v3Uuid(id,"receipt ID");sourceId(sourceType,source);
 const expected={id,sourceType,sourceId:source,sha256:sha(prepared?.sha256),sizeBytes:integer(prepared?.sizeBytes,"receipt size",MAX)};
 const bytes=await verifyV3ReceiptBytes(prepared.blob,expected,cryptoProvider);
 await verifyOwner(client,target,ownerId);
 const reservation=await client.rpc("finance_v3_reserve_receipt",{p_expected_owner:ownerId,p_id:id,p_source_type:sourceType,p_source_id:source,p_sha256:expected.sha256,p_size_bytes:expected.sizeBytes});
 if(reservation.error)throw reservation.error;
 let receipt=verifyIdentity(decodeV3Receipt(reservation.data,ownerId),expected);
 if(receipt.status==="archived")throw Error("Receipt was archived; cannot reuse its ID");
 const bucket=client.storage.from(BUCKET);
 if(receipt.status==="pending"){
  // No upsert: if upload already committed and ACK was lost, read the existing
  // object and verify its exact bytes instead of overwriting it.
  let uploadError;
  try{const uploaded=await bucket.upload(receipt.path,bytes,{contentType:"image/jpeg",upsert:false,cacheControl:"0"});uploadError=uploaded.error;}catch(error){uploadError=error;}
  await verifyOwner(client,target,ownerId);
  const downloaded=await bucket.download(receipt.path);
  if(downloaded.error)throw uploadError||downloaded.error;
  await verifyV3ReceiptBytes(downloaded.data,receipt,cryptoProvider);
  const saved=await client.rpc("finance_v3_transition_receipt",{p_expected_owner:ownerId,p_id:id,p_expected_version:receipt.version,p_status:"ready"});
  if(saved.error)throw saved.error;
  receipt=verifyIdentity(decodeV3Receipt(saved.data,ownerId),expected);
  if(receipt.status!=="ready")throw Error("Receipt ready confirmation failed");
 }else{
  const downloaded=await bucket.download(receipt.path);if(downloaded.error)throw downloaded.error;
  await verifyV3ReceiptBytes(downloaded.data,receipt,cryptoProvider);
 }
 await verifyOwner(client,target,ownerId);
 return receipt;
}
export async function downloadV3ReceiptTest(client,{target,ownerId,receipt,cryptoProvider=globalThis.crypto}){
 if(receipt?.ownerId!==ownerId||receipt.status!=="ready"||receipt.path!==ownerId+"/"+v3Uuid(receipt.id,"receipt ID")+"/receipt.jpg")throw Error("Invalid ready receipt");
 await verifyOwner(client,target,ownerId);
 const {data,error}=await client.storage.from(BUCKET).download(receipt.path);if(error)throw error;
 const blob=await verifyV3ReceiptBytes(data,receipt,cryptoProvider);await verifyOwner(client,target,ownerId);return blob;
}
export async function archiveV3ReceiptTest(client,{target,ownerId,receipt,removeBlob=false}){
 if(receipt?.ownerId!==ownerId||receipt.path!==ownerId+"/"+v3Uuid(receipt.id,"receipt ID")+"/receipt.jpg")throw Error("Invalid receipt owner");
 await verifyOwner(client,target,ownerId);
 let saved=receipt;
 if(receipt.status!=="archived"){
  const r=await client.rpc("finance_v3_transition_receipt",{p_expected_owner:ownerId,p_id:receipt.id,p_expected_version:receipt.version,p_status:"archived"});
  if(r.error)throw r.error;saved=verifyIdentity(decodeV3Receipt(r.data,ownerId),receipt);
  if(saved.status!=="archived"||saved.version!==receipt.version+1)throw Error("Receipt archive confirmation failed");
 }
 // Physical removal is separate and explicitly requested. Metadata and source
 // financial transaction remain. Failed removal may be retried after refresh.
 let removalError=null;
 if(removeBlob){await verifyOwner(client,target,ownerId);try{const r=await client.storage.from(BUCKET).remove([saved.path]);removalError=r.error??null;}catch(e){removalError=e;}}
 await verifyOwner(client,target,ownerId);return {receipt:saved,removalError};
}

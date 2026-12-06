import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {FINANCE_TEST_PROJECT_URL} from "../src/financeSupabaseTarget.js";
import {digestV3Receipt,verifyV3ReceiptBytes,uploadV3ReceiptTest,downloadV3ReceiptTest,archiveV3ReceiptTest,prepareV3ReceiptImage} from "../src/financeV3Receipts.js";
const ownerId="00000000-0000-4000-8000-000000000001",id="00000000-0000-4000-8000-000000000002",other="00000000-0000-4000-8000-000000000003",sourceId="9007199254740993",stamp="2026-12-06T00:00:00Z";
const blob=new Blob([new Uint8Array([255,216,255,1,2,3,255,217])],{type:"image/jpeg"});
async function fixture(){
 const sha256=await digestV3Receipt(blob,webcrypto);
 const prepared={blob,sha256,sizeBytes:blob.size};
 let row={id,user_id:ownerId,source_type:"record",source_id:sourceId,object_path:ownerId+"/"+id+"/receipt.jpg",sha256,size_bytes:blob.size,status:"pending",version:1,created_at:stamp,updated_at:stamp};
 let stored=null,uploads=0,removes=0,rpcs=0;
 const bucket={async upload(path,bytes,opts){uploads++;assert.equal(path,row.object_path);assert.equal(opts.upsert,false);if(stored)return {error:Error("already exists")};stored=bytes;throw Error("lost ACK");},async download(path){assert.equal(path,row.object_path);return stored?{data:stored}:{error:Error("missing")};},async remove(paths){removes++;assert.equal(row.status,"archived");assert.deepEqual(paths,[row.object_path]);stored=null;return {data:[]};}};
 const client={supabaseUrl:FINANCE_TEST_PROJECT_URL,auth:{getUser:async()=>({data:{user:{id:ownerId}}})},storage:{from(name){assert.equal(name,"mh-finance-v3-test-receipts");return bucket;}},async rpc(name,p){rpcs++;assert.equal(p.p_expected_owner,ownerId);assert.equal(p.p_id,id);if(name==="finance_v3_reserve_receipt"){assert.equal(p.p_source_id,sourceId);assert.equal(p.p_sha256,sha256);return {data:row};}assert.equal(name,"finance_v3_transition_receipt");assert.equal(p.p_expected_version,row.version);row={...row,status:p.p_status,version:row.version+1};return {data:row};}};
 return {client,prepared,args:{target:"test",ownerId,id,sourceType:"record",sourceId,prepared,cryptoProvider:webcrypto},stats:()=>({uploads,removes,rpcs}),tamper:()=>{stored=new Blob([new Uint8Array([255,216,255,9,2,3,255,217])],{type:"image/jpeg"});}};
}
test("Receipt upload verifies exact bytes, handles lost ACK, retries without overwrite and archives before explicit removal",async()=>{
 const f=await fixture();const r=await uploadV3ReceiptTest(f.client,f.args);
 assert.equal(r.status,"ready");assert.equal(f.stats().uploads,1);
 assert.deepEqual(await uploadV3ReceiptTest(f.client,f.args),r);assert.equal(f.stats().uploads,1);
 assert.equal((await downloadV3ReceiptTest(f.client,{...f.args,receipt:r})).size,blob.size);
 const a=await archiveV3ReceiptTest(f.client,{...f.args,receipt:r});
 assert.equal(a.receipt.status,"archived");assert.equal(f.stats().removes,0);
 await archiveV3ReceiptTest(f.client,{...f.args,receipt:a.receipt,removeBlob:true});assert.equal(f.stats().removes,1);
});
test("Receipt transport refuses production, cross-account, modified bytes and non-JPEG preview",async()=>{
 const f=await fixture();await assert.rejects(uploadV3ReceiptTest(f.client,{...f.args,target:"production"}),/TEST only/);
 await assert.rejects(uploadV3ReceiptTest({...f.client,auth:{getUser:async()=>({data:{user:{id:other}}})}},f.args),/owner not authenticated/);
 assert.equal(f.stats().rpcs,0);
 const r=await uploadV3ReceiptTest(f.client,f.args);f.tamper();
 await assert.rejects(downloadV3ReceiptTest(f.client,{...f.args,receipt:r}),/bytes do not match/);
 const invalid=new Blob(["<svg/>"],{type:"image/jpeg"});
 await assert.rejects(verifyV3ReceiptBytes(invalid,{sizeBytes:invalid.size,sha256:await digestV3Receipt(invalid,webcrypto)},webcrypto),/Invalid JPEG/);
});
test("Receipt preparation rejects unsupported files and oversized decode, strips original image via bounded canvas",async()=>{
 let closed=false,drawn=false;
 const document={createElement(tag){assert.equal(tag,"canvas");return {width:0,height:0,getContext(){return {fillRect(){},drawImage(){drawn=true;}};},toBlob(cb,type){assert.equal(type,"image/jpeg");assert.equal(this.width,1800);assert.equal(this.height,900);cb(blob);}};}};
 const options={cryptoProvider:webcrypto,document,decode:async()=>({width:4000,height:2000,close(){closed=true;}})};
 const r=await prepareV3ReceiptImage(new Blob(["synthetic"],{type:"image/png"}),options);
 assert.equal(r.sha256,await digestV3Receipt(blob,webcrypto));assert.ok(closed&&drawn);
 await assert.rejects(prepareV3ReceiptImage(new Blob(["x"],{type:"image/svg+xml"}),options),/Choose a JPEG/);
 await assert.rejects(prepareV3ReceiptImage(blob,{...options,decode:async()=>({width:100000,height:100000})}),/safe decoding size/);
});

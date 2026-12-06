// Offline report exports, lazy XLSX. The exact table shown to the user is
// exported; no additional snapshot columns or contact data are appended.
import {v3CsvText} from "./financeV3Reports.js";
function checked(rows){
 if(!Array.isArray(rows)||!rows.length||rows.length>10000||rows.some(r=>!Array.isArray(r)||r.length>20||r.some(v=>v!==null&&v!==undefined&&typeof v!=="string"&&(typeof v!=="number"||!Number.isFinite(v)))))throw Error("Invalid or oversized report");
 return rows.map(r=>r.map(v=>v??""));
}
function download(blob,name,doc=globalThis.document,url=globalThis.URL){
 const objectUrl=url.createObjectURL(blob);
 try{const a=doc.createElement("a");a.href=objectUrl;a.download=name;doc.body.appendChild(a);a.click();a.remove();}
 finally{setTimeout(()=>url.revokeObjectURL(objectUrl),1000);}
}
function requireExportGuard(guard){if(typeof guard!=="function"||!guard())throw Error("Report account or snapshot changed");}
export function downloadV3Csv(rows,name,guard){
 requireExportGuard(guard);
 const safe=checked(rows);download(new Blob(["\uFEFF",v3CsvText(safe)],{type:"text/csv;charset=utf-8"}),name+".csv");
}
export async function downloadV3Excel(rows,name,guard){
 requireExportGuard(guard);
 const safe=checked(rows),XLSX=await import("xlsx");
 const wb=XLSX.utils.book_new(),ws=XLSX.utils.aoa_to_sheet(safe);
 // aoa_to_sheet stores strings as strings, never a formula property.
 XLSX.utils.book_append_sheet(wb,ws,"Report");
 const bytes=XLSX.write(wb,{bookType:"xlsx",type:"array"});
 const back=XLSX.read(bytes,{type:"array"});
 const actual=XLSX.utils.sheet_to_json(back.Sheets.Report,{header:1,raw:true,defval:"",blankrows:true});
 for(let i=0;i<safe.length;i++)for(let j=0;j<safe[i].length;j++){
  if((actual[i]?.[j]??"")!==safe[i][j])throw Error("Report Excel verification failed");
 }
 requireExportGuard(guard);
 download(new Blob([bytes],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),name+".xlsx");
}
// Text wrapping on canvas avoids truncating long names or CJK content.
// Long reports use separate pages rather than one giant unreadable image.
function canvasPages(rows){
 const safe=checked(rows),columns=Math.max(...safe.map(r=>r.length),1),width=Math.max(1200,columns*220+64),height=1600,pad=32,col=(width-pad*2)/columns;
 const pages=[];let canvas,ctx,y;
 function newPage(){
  canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;
  ctx=canvas.getContext("2d");if(!ctx)throw Error("Canvas report unavailable");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,width,height);ctx.font="23px system-ui, sans-serif";ctx.textBaseline="top";ctx.fillStyle="#0f172a";
  pages.push(canvas);y=pad;
 }
 function wrap(value){
  const text=String(value).replace(/[\r\n\t]+/g," "),lines=[];let line="";
  for(const char of text){
   if(line&&ctx.measureText(line+char).width>col-22){lines.push(line);line=char;}else line+=char;
   if(lines.length>35)throw Error("Report cell too long for image/PDF; use Excel or CSV");
  }
  lines.push(line);return lines;
 }
 newPage();
 for(const row of safe){
  const cells=row.map(wrap),h=Math.max(1,...cells.map(x=>x.length))*30+18;
  if(h>height-pad*2)throw Error("Report row exceeds page");
  if(y+h>height-pad){if(pages.length>=12||width*height*(pages.length+1)>24000000)throw Error("Report too long for image/PDF; narrow the range or use Excel");newPage();}
  ctx.strokeStyle="#cbd5e1";ctx.strokeRect(pad,y,width-pad*2,h);
  cells.forEach((lines,i)=>lines.forEach((line,j)=>ctx.fillText(line,pad+i*col+10,y+9+j*30)));
  y+=h;
 }
 pages.forEach((p,i)=>{const c=p.getContext("2d");c.fillStyle="#475569";c.font="18px system-ui";c.fillText(String(i+1)+" / "+pages.length,pad,height-25);});
 return pages;
}
function png(canvas){return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error("Image export failed")),"image/png"));}
export async function downloadV3Images(rows,name,guard){
 requireExportGuard(guard);
 const pages=canvasPages(rows);
 // Browser may ask permission for multiple file downloads, no upload.
 for(let i=0;i<pages.length;i++){const blob=await png(pages[i]);requireExportGuard(guard);download(blob,name+"-"+(i+1)+".png");}
}
const encoder=new TextEncoder();
function pdfImagePages(pages){
 const parts=[],offsets=[0];let offset=0;
 const push=x=>{const bytes=typeof x==="string"?encoder.encode(x):x;parts.push(bytes);offset+=bytes.byteLength;};
 const obj=(id,content)=>{offsets[id]=offset;push(id+" 0 obj\n");for(const c of content)push(c);push("\nendobj\n");};
 push("%PDF-1.4\n");
 obj(1,["<< /Type /Catalog /Pages 2 0 R >>"]);
 obj(2,["<< /Type /Pages /Count "+pages.length+" /Kids ["+pages.map((_,i)=>(3+i*3)+" 0 R").join(" ")+"] >>"]);
 for(let i=0;i<pages.length;i++){
  const p=pages[i],page=3+i*3,image=page+1,content=page+2;
  const w=595,h=842,scale=Math.min(w/p.width,h/p.height),dw=p.width*scale,dh=p.height*scale;
  const commands="q\n"+dw.toFixed(4)+" 0 0 "+dh.toFixed(4)+" "+((w-dw)/2).toFixed(4)+" "+((h-dh)/2).toFixed(4)+" cm\n/Im0 Do\nQ\n";
  obj(page,["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+w+" "+h+"] /Resources << /XObject << /Im0 "+image+" 0 R >> >> /Contents "+content+" 0 R >>"]);
  obj(image,["<< /Type /XObject /Subtype /Image /Width "+p.width+" /Height "+p.height+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+p.bytes.byteLength+" >>\nstream\n",p.bytes,"\nendstream"]);
  obj(content,["<< /Length "+encoder.encode(commands).byteLength+" >>\nstream\n",commands,"endstream"]);
 }
 const xref=offset;push("xref\n0 "+offsets.length+"\n0000000000 65535 f \n");
 for(let i=1;i<offsets.length;i++)push(String(offsets[i]).padStart(10,"0")+" 00000 n \n");
 push("trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n");
 return new Blob(parts,{type:"application/pdf"});
}
export function downloadV3Pdf(rows,name,guard){
 requireExportGuard(guard);
 const pages=canvasPages(rows).map(canvas=>{
  const data=canvas.toDataURL("image/jpeg",0.93);
  if(!data.startsWith("data:image/jpeg;base64,"))throw Error("PDF canvas encoding failed");
  return {width:canvas.width,height:canvas.height,bytes:Uint8Array.from(atob(data.split(",")[1]),s=>s.charCodeAt(0))};
 });
 requireExportGuard(guard);download(pdfImagePages(pages),name+".pdf");
}

// V3 virtual contacts: pure owner-scoped domain operations. No network or storage.
// Contact identity is independent of a display name and never a login identity.
export function v3Uuid(value,label="ID"){
 if(typeof value!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value))throw Error("Invalid "+label);
 return value;
}
export function v3ContactName(value){
 if(typeof value!=="string")throw Error("Invalid contact name");
 const name=value.trim().normalize("NFC");
 if(!name||[...name].length>100||/[\u0000-\u001f\u007f]/u.test(name))throw Error("Invalid contact name");
 return name;
}
const version=v=>{if(!Number.isSafeInteger(v)||v<1)throw Error("Invalid contact version");return v;};
function timestamp(v){
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString()!==v)throw Error("Invalid contact timestamp");
 return v;
}
export function normalizeV3Contact(row,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!row||row.ownerId!==ownerId)throw Error("Contact owner mismatch");
 const createdAt=timestamp(row.createdAt),updatedAt=timestamp(row.updatedAt);
 const archivedAt=row.archivedAt===null?null:timestamp(row.archivedAt);
 if(updatedAt<createdAt||(archivedAt&&(archivedAt<createdAt||archivedAt>updatedAt)))throw Error("Invalid contact chronology");
 return {id:v3Uuid(row.id,"contact ID"),ownerId,name:v3ContactName(row.name),version:version(row.version),createdAt,updatedAt,archivedAt};
}
export function validateV3Contacts(rows,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(!Array.isArray(rows))throw Error("Contact snapshot unavailable");
 const list=rows.map(row=>normalizeV3Contact(row,ownerId));
 if(new Set(list.map(row=>row.id)).size!==list.length)throw Error("Duplicate contact ID");
 return list;
}
export function createV3Contact({id,ownerId,name,now}){
 return normalizeV3Contact({id,ownerId,name,version:1,createdAt:now,updatedAt:now,archivedAt:null},ownerId);
}
export function changeV3Contact(row,{ownerId,expectedVersion,action,name,now}){
 const old=normalizeV3Contact(row,ownerId);
 if(version(expectedVersion)!==old.version)throw Error("Contact version conflict");
 const updatedAt=timestamp(now);
 if(updatedAt<old.updatedAt)throw Error("Contact update predates current version");
 const next={...old,version:version(old.version+1),updatedAt};
 if(action==="rename"){next.name=v3ContactName(name);if(next.name===old.name)throw Error("Contact name unchanged");}
 else if(action==="archive"){if(old.archivedAt)throw Error("Contact already archived");next.archivedAt=updatedAt;}
 else if(action==="restore"){if(!old.archivedAt)throw Error("Contact not archived");next.archivedAt=null;}
 else throw Error("Unsupported contact operation; deletion is not allowed");
 return normalizeV3Contact(next,ownerId);
}
export function searchV3Contacts(rows,ownerId,query="",{includeArchived=false}={}){
 if(typeof query!=="string")throw Error("Invalid search");
 const needle=query.trim().normalize("NFC").toLowerCase();
 return validateV3Contacts(rows,ownerId).filter(r=>(includeArchived||!r.archivedAt)&&r.name.toLowerCase().includes(needle))
 .sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
}
export function validateV3Participants({ownerId,contactRows,participantIds,selfId="self",historical=false}){
 if(selfId!=="self")throw Error("Owner participant must be self");
 if(!Array.isArray(participantIds)||!participantIds.includes(selfId)||new Set(participantIds).size!==participantIds.length)throw Error("Invalid participant list");
 const map=new Map(validateV3Contacts(contactRows,ownerId).map(c=>[c.id,c]));
 for(const pid of participantIds){
  if(pid===selfId)continue;
  const contact=map.get(v3Uuid(pid,"participant ID"));
  if(!contact||(!historical&&contact.archivedAt))throw Error("Participant not available to owner");
 }
 return participantIds.slice();
}

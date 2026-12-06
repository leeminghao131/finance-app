// TEST-only V3 contacts adapter. Not imported by the existing UI or cloud snapshot.
import {FINANCE_TEST_PROJECT_URL} from "./financeSupabaseTarget.js";
import {loadEveryOwnedRow} from "./financeData.js";
import {v3Uuid,v3ContactName,normalizeV3Contact,validateV3Contacts,changeV3Contact} from "./financeV3Contacts.js";
const table="finance_v3_contacts";
const columns="id,user_id,name,version,created_at,updated_at,archived_at";

async function verifyTestIdentity(client,target,ownerId){
 v3Uuid(ownerId,"owner ID");
 if(target!=="test"||client?.supabaseUrl!==FINANCE_TEST_PROJECT_URL)throw Error("V3 contacts are TEST only");
 const {data,error}=await client.auth.getUser();
 if(error)throw error;
 if(data?.user?.id!==ownerId)throw Error("Contact owner not authenticated");
}
function date(value){
 if(typeof value!=="string"||!Number.isFinite(Date.parse(value)))throw Error("Invalid server contact timestamp");
 return new Date(value).toISOString();
}
export function decodeV3ContactRow(row,ownerId){
 if(!row||row.user_id!==ownerId)throw Error("Contact owner mismatch");
 const version=typeof row.version==="string"&&/^[1-9][0-9]*$/.test(row.version)?Number(row.version):row.version;
 return normalizeV3Contact({id:row.id,ownerId:row.user_id,name:row.name,version,
  createdAt:date(row.created_at),updatedAt:date(row.updated_at),archivedAt:row.archived_at===null?null:date(row.archived_at)},ownerId);
}
export async function loadV3ContactsTest(client,{target,ownerId}){
 await verifyTestIdentity(client,target,ownerId);
 const rows=await loadEveryOwnedRow(client,table,columns,ownerId);
 await verifyTestIdentity(client,target,ownerId);
 return validateV3Contacts(rows.map(row=>decodeV3ContactRow(row,ownerId)),ownerId);
}
export async function createV3ContactTest(client,{target,ownerId,id,name}){
 await verifyTestIdentity(client,target,ownerId);
 v3Uuid(id,"contact ID");
 name=v3ContactName(name);
 const {data,error}=await client.rpc("finance_v3_create_contact",{p_expected_owner:ownerId,p_id:id,p_name:name}).single();
 if(error)throw error;
 const row=decodeV3ContactRow(data,ownerId);
 if(row.id!==id||row.name!==name||row.version!==1||row.archivedAt!==null)throw Error("Unverified contact creation");
 await verifyTestIdentity(client,target,ownerId);
 return row;
}
export async function changeV3ContactTest(client,{target,ownerId,contact,expectedVersion,action,name}){
 await verifyTestIdentity(client,target,ownerId);
 // The DB supplies actual time and independently checks each transition.
 const next=changeV3Contact(contact,{ownerId,expectedVersion,action,name,now:contact.updatedAt});
 const patch={version:next.version};
 if(action==="rename")patch.name=next.name;
 else patch.archived_at=next.archivedAt;
 const {data,error}=await client.from(table).update(patch).eq("user_id",ownerId).eq("id",contact.id).eq("version",expectedVersion).select(columns).maybeSingle();
 if(error)throw error;
 if(!data)throw Error("Contact version conflict or unavailable; refresh before retrying");
 const row=decodeV3ContactRow(data,ownerId);
 if(row.id!==next.id||row.version!==next.version||row.name!==next.name||Boolean(row.archivedAt)!==Boolean(next.archivedAt))throw Error("Unverified contact update");
 await verifyTestIdentity(client,target,ownerId);
 return row;
}

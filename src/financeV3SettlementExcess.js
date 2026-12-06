// Explicit settlement excess: every actual sen is recorded, never silently
// discarded. Refundable and credit balances are debt origins; gifts and
// rounding are separately classified personal adjustments.
import {v3Uuid} from "./financeV3Contacts.js";
export const V3_EXCESS_DISPOSITIONS=["refundable","gift","credit","rounding"];
export function validateV3SettlementExcess(e){
 if(!Object.hasOwn(e,"excess"))return null;
 const x=e.excess;
 if(e.kind!=="settlement"||!x||Object.getPrototypeOf(x)!==Object.prototype||Object.keys(x).length!==3||!["minor","disposition","activityId"].every(k=>Object.hasOwn(x,k))||!Number.isSafeInteger(x.minor)||x.minor<=0||x.minor>99999999999999||!V3_EXCESS_DISPOSITIONS.includes(x.disposition)||!["receivable","payable"].includes(e.direction))throw Error("Explicit valid overpayment disposition required");
 if(x.activityId!==null)v3Uuid(x.activityId,"overpayment Activity");
 return x;
}
export const isV3ExcessDebt=x=>!!x&&["refundable","credit"].includes(x.disposition);
export const v3ExcessDirection=e=>e.direction==="receivable"?"payable":"receivable";
export const v3ExcessDebtKey=e=>"overpayment:"+e.id+":debt:"+e.contactId+":"+v3ExcessDirection(e);
export function v3ExcessPersonalEntry(event,original=event){
 const x=validateV3SettlementExcess(original);
 if(!x||isV3ExcessDebt(x))return null;
 return {sourceType:"settlement-adjustment",sourceId:event.id,originalEventId:original.id,key:"settlement-adjustment:"+event.id,ownerId:event.ownerId,date:event.date,currency:"MYR",activityId:x.activityId,kind:original.direction==="receivable"?"income":"expense",category:x.disposition==="gift"?"赠送":"舍入调整",disposition:x.disposition,minor:event.kind==="reverse"?-x.minor:x.minor,note:"",method:event.method,contactId:original.contactId};
}

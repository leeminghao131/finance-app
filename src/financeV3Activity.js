// V3 Activity compatibility model. Extends the existing Activity identity;
// does not create an independent Travel Wallet or mutate the legacy table.
import {normalizeActivity,validActivityTitle,validActivityBudget} from "./financeActivity.js";
import {requireCalendarDate,calendarMonthEnd} from "./financeCalendar.js";
import {v3Uuid,validateV3Contacts} from "./financeV3Contacts.js";
const month=v=>{if(typeof v!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(v))throw Error("Invalid planned month");requireCalendarDate(v+"-01");return v;};
const optionalDate=v=>v==null?null:requireCalendarDate(v);
const safeVersion=v=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<1)throw Error("Invalid Activity version");return n;};
const currency=(v,supported)=>{
 if(!Array.isArray(supported)||!supported.includes(v)||!/^[A-Z]{3}$/.test(v))throw Error("Unsupported Activity currency");
 return v;
};
export function normalizeV3Activity(row,{ownerId,supportedCurrencies,contactRows}){
 v3Uuid(ownerId,"owner ID");
 if(!row||row.user_id!==ownerId)throw Error("Activity owner mismatch");
 const id=v3Uuid(row.id,"Activity ID"),status=row.status;
 const plannedMonth=row.planned_month==null?null:month(/^\d{4}-\d{2}-01$/.test(row.planned_month)?row.planned_month.slice(0,7):row.planned_month);
 const plannedOn=optionalDate(row.planned_on);
 if(plannedOn&&(!plannedMonth||plannedOn.slice(0,7)!==plannedMonth))throw Error("Planned date must be within planned month");
 const defaultCurrency=currency(row.default_currency??"MYR",supportedCurrencies);
 const contacts=validateV3Contacts(contactRows,ownerId);
 const contactMap=new Map(contacts.map(c=>[c.id,c]));
 const participants=row.contact_ids??[];
 if(!Array.isArray(participants)||participants.length>199||new Set(participants).size!==participants.length)throw Error("Invalid Activity contacts");
 for(const pid of participants)if(!contactMap.has(v3Uuid(pid,"Activity participant")))throw Error("Unknown Activity contact");
 const extra={plannedMonth,plannedOn,defaultCurrency,contactIds:participants.slice()};
 if(status!=="planned")return {...normalizeActivity(row),...extra};
 if(!plannedMonth||row.started_on!=null||row.ended_on!=null)throw Error("Planned Activity cannot have actual dates");
 return {id,userId:ownerId,title:validActivityTitle(row.title),budget:validActivityBudget(row.budget),
 status:"planned",startedOn:null,endedOn:null,version:safeVersion(row.version),...extra};
}
export function validateV3Activities(rows,context){
 if(!Array.isArray(rows)||rows.length>1000)throw Error("Complete Activity snapshot required");
 const result=rows.map(row=>normalizeV3Activity(row,context));
 if(new Set(result.map(x=>x.id)).size!==result.length)throw Error("Duplicate Activity ID");
 if(result.filter(x=>x.status==="active").length>1)throw Error("Multiple active Activities");
 return result;
}
// Pure state transition. Server version and unique-active constraints remain required.
export function planV3ActivityTransition(activity,{ownerId,expectedVersion,nextStatus,day,activities}){
 if(activity?.userId!==ownerId||safeVersion(expectedVersion)!==activity.version)throw Error("Activity owner or version conflict");
 v3Uuid(activity.id,"Activity ID");requireCalendarDate(day);
 if(!Array.isArray(activities)||activities.some(a=>a.userId!==ownerId))throw Error("Complete owner Activities required");
 if(!activities.some(a=>a.id===activity.id&&a.version===activity.version&&a.status===activity.status))throw Error("Activity snapshot conflict");
 const allowed={planned:["active"],active:["paused","finished"],paused:["active","finished"],finished:[]};
 if(!allowed[activity.status]?.includes(nextStatus))throw Error("Invalid Activity transition");
 if(nextStatus==="active"&&activities.some(a=>a.id!==activity.id&&a.status==="active"))throw Error("An Activity is already active");
 const startedOn=activity.status==="planned"?day:requireCalendarDate(activity.startedOn);
 if(day<startedOn)throw Error("Activity transition predates actual start");
 return {...activity,status:nextStatus,startedOn,endedOn:nextStatus==="finished"?day:null,version:safeVersion(activity.version+1)};
}
// Association never changes the expense date or creates another transaction.
// Automatic link only targets Active. Explicit links may target Planned/Paused/
// Finished for prepayments or historical correction; users must opt in to moves.
export function resolveV3ActivityAssociation({ownerId,activities,selection,existingActivityId=null,allowMove=false}){
 if(!Array.isArray(activities)||activities.some(x=>x.userId!==ownerId))throw Error("Complete owner Activity list required");
 if(new Set(activities.map(x=>x.id)).size!==activities.length||activities.filter(x=>x.status==="active").length>1)throw Error("Invalid Activity snapshot");
 if(existingActivityId!=null&&!activities.some(x=>x.id===existingActivityId))throw Error("Existing Activity unavailable");
 if(!selection||!["auto","exclude","explicit"].includes(selection.mode))throw Error("Explicit association choice required");
 let next=null;
 if(selection.mode==="auto")next=existingActivityId??activities.find(x=>x.status==="active")?.id??null;
 else if(selection.mode==="explicit"){
  next=v3Uuid(selection.activityId,"Activity ID");
  if(!activities.some(x=>x.id===next))throw Error("Activity not available to owner");
 }
 if(existingActivityId!=null&&next!==existingActivityId&&!allowMove)throw Error("Explicit move or unlink confirmation required");
 return next;
}
export function chooseV3ExpenseCurrency({explicitCurrency,activity,globalCurrency,supportedCurrencies}){
 return currency(explicitCurrency??activity?.defaultCurrency??globalCurrency,supportedCurrencies);
}

// A new split freezes the resolved selection and Activity version with its
// financial payload. Replaying an existing split must not require the old
// Activity still to be active or at that historical version.
export function freezeV3SplitActivity({ownerId,activities,selection}){
 const activityId=resolveV3ActivityAssociation({ownerId,activities,selection});
 const a=activityId===null?null:activities.find(x=>x.id===activityId);
 return {activityMode:selection.mode,activityId,activityVersion:a===null?null:safeVersion(a.version)};
}
export function validateV3SplitActivityFields(payload){
 const keys=["activityMode","activityId","activityVersion"],count=keys.filter(k=>Object.hasOwn(payload,k)).length;
 if(!count)return null;
 if(count!==3||!["auto","exclude","explicit"].includes(payload.activityMode))throw Error("Invalid frozen Activity association");
 if(payload.activityId===null){
  if(payload.activityVersion!==null||payload.activityMode==="explicit")throw Error("Invalid null Activity association");
  return null;
 }
 if(payload.activityMode==="exclude"||!Number.isSafeInteger(payload.activityVersion)||payload.activityVersion<1)throw Error("Invalid Activity association version");
 return v3Uuid(payload.activityId,"Activity ID");
}
export function verifyV3HistoricalSplitActivity(payload,{ownerId,activities}){
 const id=validateV3SplitActivityFields(payload);
 if(id===null)return null;
 if(!Array.isArray(activities))throw Error("Complete Activity snapshot required");
 const matches=activities.filter(a=>a.id===id);
 if(matches.length!==1||matches[0].userId!==ownerId||safeVersion(matches[0].version)<payload.activityVersion)throw Error("Split Activity missing, foreign owner or regressed version");
 return id;
}

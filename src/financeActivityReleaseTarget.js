// Activity protocol release readiness. Client routing is defense in depth, NOT authorization.
import {FINANCE_TEST_PROJECT_URL,FINANCE_PRODUCTION_PROJECT_URL,classifyFinanceSupabaseTarget} from "./financeSupabaseTarget.js";
export const FINANCE_ACTIVITY_CLIENT_INFO="mh-finance/activity-split-v1";
const productionClients=new WeakSet();
export function registerProductionActivityClient(client,context){
 if(!client||client.supabaseUrl!==context?.supabaseUrl||classifyFinanceSupabaseTarget(context)!=="production")throw Error("Unverified production Activity target");
 productionClients.add(client);
 return client;
}
export function isProductionActivityClient(client){
 return !!client&&client.supabaseUrl===FINANCE_PRODUCTION_PROJECT_URL&&productionClients.has(client);
}
export function isFinanceActivityProtocolClient(client){
 return !!client&&(client.supabaseUrl===FINANCE_TEST_PROJECT_URL||isProductionActivityClient(client));
}
// Only a postgREST request that has passed the separately approved server
// protocol hook can report release readiness. Old servers never qualify.
export async function requireProductionActivityRelease(client,owner,token){
 if(!isProductionActivityClient(client))return;
 if(!owner||!token)throw Error("Verified Activity release login required");
 const request=client.rpc("finance_activity_release_capability",{p_owner:owner});
 if(typeof request?.setHeader!=="function")throw Error("Cannot bind Activity release login");
 const {data,error}=await request.setHeader("Authorization","Bearer "+token);
 if(error||data!==true)throw Error("Activity release protocol is not enabled; totals and new writes are withheld. Reopen the approved version.");
}
// The explicit atomic RPC capacity limit may use existing count/revision-
// checked pagination. Every query uses the SAME authenticated token, including
// HEAD counts and settings; no new-account token can leak into an old read.
export function pinFinanceReadClient(client,token){
 if(!isProductionActivityClient(client)||!token)throw Error("Unverified release pagination");
 return {from(table){return {select(...args){
  const request=client.from(table).select(...args);
  if(typeof request?.setHeader!=="function")throw Error("Cannot bind original finance read login");
  return request.setHeader("Authorization","Bearer "+token);
 }}}};
}

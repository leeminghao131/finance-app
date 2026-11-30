import {openingTotal} from "./financeOpeningBalance.js";
import {claimCashMovements,claimCashSenUntil,claimSummary} from "./financeClaims.js";
import {cents} from "./financeStage1Analytics.js";
// Same MYT as-of rules, integer sen, and Claim cash accounting as live Dashboard.
export function financeReadOnlyView(value){
  const s=value.snapshot,day=value.asOf,records=s.records.filter(r=>r.date<=day&&!r.deleted_at);
  const sum=type=>records.filter(r=>r.type===type).reduce((n,r)=>{
    const total=n+cents(r.amount);if(!Number.isSafeInteger(total))throw Error("Unsafe cached total");return total;
  },0);
  const income=sum("income"),expense=sum("expense");
  const total=Math.round(openingTotal(s.settingsRow?.opening_balances||{})*100)+income-expense+
    claimCashSenUntil(claimCashMovements(s.claims,s.repayments),day);
  if(!Number.isSafeInteger(total))throw Error("Unsafe cached balance");
  return {income:income/100,expense:expense/100,total:total/100,outstanding:claimSummary(s.claims,s.repayments,day).outstanding,records};
}

-- TEST ONLY: resolve wallet guard nominal allocation alias collision.
create or replace function public.finance_v3_guard_wallet() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); p jsonb:=new.payload; prior public.finance_v3_wallet_events%rowtype;
 k text; curr text; expected bigint; qty bigint; amount_minor bigint; day date; options jsonb; method_name text; category_name text;
 activity_mode text; aid uuid; active_id uuid; a public.finance_activities%rowtype; before_state jsonb; after_state jsonb; old_qty bigint; old_cost bigint; new_qty numeric; new_cost numeric; released bigint:=0; cash_delta bigint:=0; expense_delta bigint:=0; fx_delta bigint:=0; debt_payload jsonb; original_debt jsonb; original_wallet public.finance_v3_wallet_events%rowtype; nominal_total numeric; linked_delta bigint:=0;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','currency','expectedVersion','date','foreignMinor','myrMinor','method','category','note','activityMode','activityId','activityVersion']) or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>10000 then raise exception 'Invalid foreign cash owner/envelope' using errcode='42501';end if;
 k:=p->>'kind';curr:=p->>'currency';expected:=public.finance_v3_minor(p->'expectedVersion');qty:=public.finance_v3_minor(p->'foreignMinor');
 if coalesce(k,'') not in ('wallet.acquire','wallet.spend','wallet.exchange-back','wallet.refund','wallet.debt-in','wallet.debt-out') or coalesce(curr,'') not in ('SGD','CNY','JPY','THB','USD','EUR','GBP','KRW','TWD','HKD','IDR','AUD','VND') or expected is null or expected>=99999999999999 or qty is null or qty<1 or jsonb_typeof(p->'note') is distinct from 'string' or char_length(p->>'note')>1000 or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid foreign cash command';end if;
 day:=(p->>'date')::date;
 if to_char(day,'YYYY-MM-DD')<>p->>'date' or day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid actual foreign cash date';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-wallet:'||own::text,0));
 select * into prior from public.finance_v3_wallet_events where user_id=own and currency=curr order by version desc limit 1;
 if found then
  before_state:=prior.computed->'after';
  if expected<>prior.version then raise exception 'Foreign cash revision conflict' using errcode='40001';end if;
  if day<prior.event_date then raise exception 'Foreign cash operations must follow chronological dates';end if;
 else
  if expected<>0 then raise exception 'Foreign cash revision conflict' using errcode='40001';end if;
  before_state:=jsonb_build_object('currency',curr,'foreignMinor',0,'costMinor',0,'version',0,'lastDate',null);
 end if;
 old_qty:=(before_state->>'foreignMinor')::bigint;old_cost:=(before_state->>'costMinor')::bigint;
 -- Freeze expense Activity exactly as in ordinary/split records.
 activity_mode:=p->>'activityMode';
 if coalesce(activity_mode,'') not in ('auto','exclude','explicit') or k<>'wallet.spend' and activity_mode<>'exclude' then raise exception 'Invalid wallet Activity mode';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
 select id into active_id from public.finance_activities where user_id=own and status='active';
 if p->'activityId'='null'::jsonb then
  if p->'activityVersion' is distinct from 'null'::jsonb or activity_mode='explicit' then raise exception 'Invalid wallet null Activity';end if;
 else
  if jsonb_typeof(p->'activityId') is distinct from 'string' or coalesce(p->>'activityId','')!~uuid_regex or activity_mode='exclude' then raise exception 'Invalid wallet Activity';end if;
  aid:=(p->>'activityId')::uuid;
  select * into a from public.finance_activities where user_id=own and id=aid;
  if not found or a.version is distinct from public.finance_v3_minor(p->'activityVersion') then raise exception 'Wallet Activity revision conflict' using errcode='40001';end if;
 end if;
 if activity_mode='auto' and aid is distinct from active_id then raise exception 'Active Activity changed' using errcode='40001';end if;
 select custom_options into options from public.user_settings where user_id=own;
 if k='wallet.spend' then
  category_name:=p->>'category';
  if p->'method' is distinct from 'null'::jsonb or p->'myrMinor' is distinct from 'null'::jsonb or jsonb_typeof(p->'category') is distinct from 'string' or char_length(category_name) not between 1 and 120 or btrim(category_name)<>category_name or category_name~'[[:cntrl:]]' then raise exception 'Foreign cash spending must not debit MYR';end if;
  if not (category_name=any(array['饮食','教育','住房','日用','交通','娱乐','运动','医疗','美容']) or coalesce(jsonb_typeof(options->'expenseCategories')='array' and (options->'expenseCategories')?category_name,false)) then raise exception 'Unknown expense category';end if;
 elsif k in ('wallet.debt-in','wallet.debt-out') then
  amount_minor:=public.finance_v3_minor(p->'myrMinor');
  select e.payload into debt_payload from public.finance_v3_debt_events e where e.user_id=own and e.id::text=p->>'operationId';
  if not found or not debt_payload?'walletFunding' or debt_payload->'walletFunding'->'expectedVersion' is distinct from p->'expectedVersion' or debt_payload->>'date' is distinct from p->>'date' or debt_payload->>'method' is distinct from 'WALLET:'||curr or p->>'note' is distinct from 'Linked debt: '||(debt_payload->>'id') or p->'method' is distinct from 'null'::jsonb or p->'category' is distinct from 'null'::jsonb or amount_minor is null or amount_minor<1 or abs((debt_payload->>'cashMinor')::numeric)<>amount_minor or k is distinct from (case when (debt_payload->>'cashMinor')::numeric>0 then 'wallet.debt-in' else 'wallet.debt-out' end) then raise exception 'Missing linked wallet debt';end if;
  original_debt:=debt_payload;
  if debt_payload->>'kind'='reverse' then
   select e.payload into original_debt from public.finance_v3_debt_events e where e.user_id=own and e.id::text=debt_payload->>'reversesEventId';
   select * into original_wallet from public.finance_v3_wallet_events e where e.user_id=own and e.id::text=original_debt->>'id';
   if not found or prior.id is distinct from original_wallet.id then raise exception 'Reverse later wallet movements before this settlement' using errcode='40001';end if;
  end if;
  nominal_total:=coalesce((original_debt->'native'->>'foreignMinor')::numeric,(select sum((nom->>'foreignMinor')::numeric) from jsonb_array_elements(original_debt->'native'->'allocations') nom));
  if nominal_total is distinct from qty::numeric or original_debt->'native'->>'currency' is distinct from curr then raise exception 'Wallet debt nominal mismatch';end if;
 elsif k='wallet.refund' then
  amount_minor:=public.finance_v3_minor(p->'myrMinor');
  if p->'category' is distinct from 'null'::jsonb or p->'method' is distinct from 'null'::jsonb or amount_minor is null or amount_minor<1 or not exists(select 1 from public.finance_v3_refunds r where r.user_id=own and r.id::text=p->>'operationId' and r.payload?'walletFunding' and r.payload->>'recipientId'='self' and r.payload->'walletFunding'->'expectedVersion'=p->'expectedVersion' and r.payload->'fx'->>'currency'=curr and r.payload->'originalMinor'=p->'foreignMinor' and r.payload->'totalMinor'=p->'myrMinor' and r.refund_date=day and p->>'note'='Linked refund: '||r.id::text) then raise exception 'Missing linked foreign wallet refund';end if;
 else
  method_name:=p->>'method';amount_minor:=public.finance_v3_minor(p->'myrMinor');
  if p->'category' is distinct from 'null'::jsonb or jsonb_typeof(p->'method') is distinct from 'string' or char_length(method_name) not between 1 and 120 or btrim(method_name)<>method_name or method_name~'[[:cntrl:]]' or amount_minor is null or k='wallet.acquire' and amount_minor<1 then raise exception 'Exchange requires actual MYR account and amount';end if;
  if not (method_name=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method_name,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method_name,false)) then raise exception 'Unknown MYR cash method';end if;
 end if;
 if k in ('wallet.debt-in','wallet.debt-out') then
  linked_delta:=case when k='wallet.debt-in' then amount_minor else -amount_minor end;
  if k='wallet.debt-out' and (qty>old_qty or amount_minor>old_cost) then raise exception 'Insufficient foreign cash';end if;
  if k='wallet.debt-out' and debt_payload->>'kind'<>'reverse' and amount_minor<>(case when qty=old_qty then old_cost else round(qty::numeric*old_cost/old_qty)::bigint end) then raise exception 'Wallet debt weighted cost mismatch';end if;
  new_qty:=old_qty::numeric+case when k='wallet.debt-in' then qty else -qty end;new_cost:=old_cost::numeric+linked_delta;
  released:=case when k='wallet.debt-out' then amount_minor else 0 end;
  if debt_payload->>'kind'='reverse' and (new_qty is distinct from (original_wallet.computed->'before'->>'foreignMinor')::numeric or new_cost is distinct from (original_wallet.computed->'before'->>'costMinor')::numeric) then raise exception 'Wallet reversal must restore latest movement';end if;
 elsif k in ('wallet.acquire','wallet.refund') then
  new_qty:=old_qty::numeric+qty;new_cost:=old_cost::numeric+amount_minor;cash_delta:=case when k='wallet.acquire' then -amount_minor else 0 end;
 else
  if qty>old_qty then raise exception 'Insufficient foreign cash';end if;
  released:=case when qty=old_qty then old_cost else round(qty::numeric*old_cost/old_qty)::bigint end;
  new_qty:=old_qty-qty;new_cost:=old_cost-released;
  if k='wallet.spend' then expense_delta:=released;
  else cash_delta:=amount_minor;fx_delta:=amount_minor-released;end if;
 end if;
 if new_qty<0 or new_cost<0 or new_qty>99999999999999 or new_cost>99999999999999 or new_qty=0 and new_cost<>0 or new_cost-old_cost+cash_delta<>fx_delta-expense_delta+linked_delta+(case when k='wallet.refund' then amount_minor else 0 end) then raise exception 'Foreign cash conservation failure';end if;
 new.id:=(p->>'operationId')::uuid;new.currency:=curr;new.version:=expected+1;new.event_date:=day;
 after_state:=jsonb_build_object('currency',curr,'foreignMinor',new_qty::bigint,'costMinor',new_cost::bigint,'version',new.version,'lastDate',day);
 new.computed:=jsonb_build_object('before',before_state,'after',after_state,'myrCashDeltaMinor',cash_delta,'bookCostReleasedMinor',released,'personalExpenseMinor',expense_delta,'realizedFxDeltaMinor',fx_delta);
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_wallet() from public,anon,authenticated;

-- TEST ONLY. Extend immutable refund guard; no changes to existing rows. Original foreign quantity and confirmed MYR allocation are both capped.

-- TEST ONLY: native multi-debt settlement and equal-nominal offsets. Preserve original single-debt event format and immutable financial history.
-- TEST ONLY: immutable denomination and nominal repayment events; existing MYR ledger preserved.

-- TEST ONLY. Append-only actual debit confirmations. No original bill or settlement mutation.
create function public.finance_v3_derive_fx_split(p jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare
 f jsonb:=p->'fx'; orig jsonb; orig_calc jsonb; fx_digits int; fx_rate numeric; rate_day date; expense_day date;
 people text[]; bearers text[]; cost_map jsonb:='{}'; cost jsonb; pay jsonb; item jsonb; pid text; person text; reference_minor bigint; actual_minor bigint; fee bigint; debit bigint;
 ref_shares jsonb; final_shares jsonb; delta bigint; delta_rule jsonb; mode text; parts jsonb; weights jsonb; rule_obj jsonb;
 result_payments jsonb:='[]'; result_funding jsonb:='[]'; totals jsonb:='{}'; result_alloc jsonb; total numeric:=0; n numeric; item_count int; expected_count int;
begin
 if not public.finance_v3_exact_keys(f,array['currency','rate','rateDate','source','totalMinor','rule','payments','funding','costs','settlementCurrency']) or f->>'settlementCurrency' is distinct from 'MYR' or coalesce(f->>'source','') not in ('manual','frankfurter-v2') then raise exception 'Invalid FX evidence';end if;
 fx_digits:=case when f->>'currency' in ('JPY','KRW','VND') then 0 when f->>'currency' in ('SGD','CNY','THB','USD','EUR','GBP','TWD','HKD','IDR','AUD') then 2 end;
 if fx_digits is null or jsonb_typeof(f->'rate') is distinct from 'string' or coalesce(f->>'rate','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,12})?$' then raise exception 'Invalid FX currency or rate';end if;
 fx_rate:=(f->>'rate')::numeric;
 if fx_rate<=0 or fx_rate>1000000000 or coalesce(f->>'rateDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid FX rate/date';end if;
 rate_day:=(f->>'rateDate')::date;expense_day:=(p->>'date')::date;
 if to_char(rate_day,'YYYY-MM-DD')<>f->>'rateDate' or rate_day>expense_day or f->>'source'='frankfurter-v2' and expense_day-rate_day>7 then raise exception 'FX rate date mismatch';end if;
 if not public.finance_v3_check_rule_shape(f->'rule',0) then raise exception 'Invalid original FX rule';end if;
 orig:=(p-'fx')||jsonb_build_object('totalMinor',f->'totalMinor','rule',f->'rule','payments',f->'payments','funding',f->'funding');
 orig_calc:=public.finance_v3_calculate_myr_split(orig);
 select array_agg(x order by x collate "C") into people from jsonb_array_elements_text(p->'participantIds') x;
 foreach person in array people loop totals:=totals||jsonb_build_object(person,0);end loop;
 if jsonb_typeof(f->'costs') is distinct from 'array' or jsonb_array_length(f->'costs')<>jsonb_array_length(f->'payments') then raise exception 'Missing per-payment FX costs';end if;
 for cost in select x from jsonb_array_elements(f->'costs') x loop
  pid:=cost->>'paymentId';
  if not public.finance_v3_exact_keys(cost,array['paymentId','status','actualDebitMinor','feeMinor','feeIncluded','rule']) or pid is null or cost_map?pid or coalesce(cost->>'status','') not in ('estimated','actual') then raise exception 'Invalid FX cost evidence';end if;
  cost_map:=cost_map||jsonb_build_object(pid,cost);
 end loop;
 for item in select x from jsonb_array_elements(f->'funding') x loop
  if not public.finance_v3_exact_keys(item,array['paymentId','participantId','minor']) then raise exception 'Invalid original funding';end if;
 end loop;
 for pay in select x from jsonb_array_elements(f->'payments') x order by (x->>'id') collate "C" loop
  if not public.finance_v3_exact_keys(pay,array['id','payerId','methodId','minor']) then raise exception 'Invalid original payment';end if;
  pid:=pay->>'id';cost:=cost_map->pid;
  if cost is null then raise exception 'Missing FX cost';end if;
  n:=round(public.finance_v3_minor(pay->'minor')::numeric*fx_rate*100/(case fx_digits when 0 then 1 else 100 end));
  if n<1 or n>99999999999999 then raise exception 'Converted payment outside MYR range';end if;
  reference_minor:=n::bigint;
  select array_agg(x->>'participantId' order by (x->>'participantId') collate "C"),
   jsonb_agg(jsonb_build_object('participantId',x->'participantId','weight',x->'minor') order by (x->>'participantId') collate "C")
   into bearers,weights from jsonb_array_elements(f->'funding') x where x->>'paymentId'=pid;
  ref_shares:=public.finance_v3_alloc(reference_minor,bearers,jsonb_build_object('mode','weighted','allocations',weights),0);
  actual_minor:=reference_minor;final_shares:=ref_shares;
  if cost->>'status'='estimated' then
   if cost->'actualDebitMinor' is distinct from 'null'::jsonb or cost->'feeMinor' is distinct from '0'::jsonb or cost->'feeIncluded' is distinct from 'false'::jsonb or cost->'rule' is distinct from 'null'::jsonb then raise exception 'Estimated cost cannot claim actual debit';end if;
  else
   debit:=public.finance_v3_minor(cost->'actualDebitMinor');fee:=public.finance_v3_minor(cost->'feeMinor');
   if debit is null or debit<1 or fee is null or jsonb_typeof(cost->'feeIncluded') is distinct from 'boolean' or cost->'feeIncluded'='true'::jsonb and fee>debit then raise exception 'Invalid FX fee/debit';end if;
   actual_minor:=debit+case when cost->'feeIncluded'='true'::jsonb then 0 else fee end;
   if actual_minor>99999999999999 then raise exception 'FX actual payment outside range';end if;
   delta:=actual_minor-reference_minor;rule_obj:=cost->'rule';mode:=rule_obj->>'mode';
   if mode='manual' then
    if not public.finance_v3_exact_keys(rule_obj,array['mode','allocations']) then raise exception 'Invalid manual FX rule';end if;
    for item in select x from jsonb_array_elements(rule_obj->'allocations') x loop
     if not public.finance_v3_exact_keys(item,array['participantId','minor']) then raise exception 'Invalid manual FX share';end if;
    end loop;
    final_shares:=public.finance_v3_alloc(actual_minor,bearers,jsonb_build_object('mode','custom','allocations',rule_obj->'allocations'),0);
   else
    if mode='proportional' and public.finance_v3_exact_keys(rule_obj,array['mode']) then
     select jsonb_agg(jsonb_build_object('participantId',e.key,'weight',e.value::bigint)) into weights from jsonb_each_text(ref_shares) e;
     delta_rule:=jsonb_build_object('mode','weighted','allocations',weights);
    elsif mode='equal' and public.finance_v3_exact_keys(rule_obj,array['mode']) then delta_rule:='{"mode":"equal"}';
    elsif mode='self' and public.finance_v3_exact_keys(rule_obj,array['mode']) and 'self'=any(bearers) then delta_rule:='{"mode":"individual","participantId":"self"}';
    elsif mode='contact' and public.finance_v3_exact_keys(rule_obj,array['mode','contactId']) and rule_obj->>'contactId'<>'self' and (rule_obj->>'contactId')=any(bearers) then delta_rule:=jsonb_build_object('mode','individual','participantId',rule_obj->'contactId');
    else raise exception 'Choose FX difference rule explicitly';end if;
    parts:=public.finance_v3_alloc(abs(delta),bearers,delta_rule,0);final_shares:='{}';
    foreach person in array bearers loop
     n:=(ref_shares->>person)::numeric+sign(delta)*(parts->>person)::numeric;
     if n<0 or n>99999999999999 then raise exception 'Invalid final FX share';end if;
     final_shares:=final_shares||jsonb_build_object(person,n::bigint);
    end loop;
   end if;
  end if;
  result_payments:=result_payments||jsonb_build_array(pay||jsonb_build_object('minor',actual_minor));
  total:=total+actual_minor;
  foreach person in array bearers loop
   n:=(final_shares->>person)::numeric;totals:=totals||jsonb_build_object(person,(totals->>person)::numeric+n);
   if n>0 then result_funding:=result_funding||jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',person,'minor',n::bigint));end if;
  end loop;
 end loop;
 if total>99999999999999 then raise exception 'FX total out of range';end if;
 select jsonb_agg(jsonb_build_object('participantId',e.key,'minor',e.value::bigint) order by e.key collate "C") into result_alloc from jsonb_each_text(totals) e;
 return jsonb_build_object('totalMinor',total::bigint,'rule',jsonb_build_object('mode','custom','allocations',result_alloc),'payments',result_payments,'funding',result_funding);
end $$;

revoke all on function public.finance_v3_derive_fx_split(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_derive_fx_split(jsonb) to authenticated;
create or replace function public.finance_v3_verify_fx_split(p jsonb) returns void
language plpgsql immutable security invoker set search_path='' as $$
declare m jsonb;
begin
 m:=public.finance_v3_derive_fx_split(p);
 if p->'totalMinor' is distinct from m->'totalMinor' or p->'rule' is distinct from m->'rule' or p->'payments' is distinct from m->'payments' or p->'funding' is distinct from m->'funding' then raise exception 'FX original evidence disagrees with MYR ledger';end if;
end $$;
create table public.finance_v3_fx_confirmations(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,operation_id uuid not null,split_id uuid not null,payment_id uuid not null,
 version bigint not null default 1 check(version=1),confirmed_on date not null,payload jsonb not null,computed jsonb not null,created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id),unique(user_id,operation_id),unique(user_id,split_id,payment_id),
 foreign key(user_id,split_id) references public.finance_v3_splits(user_id,id)
);
alter table public.finance_v3_fx_confirmations enable row level security;
revoke all on public.finance_v3_fx_confirmations from public,anon,authenticated;
grant select,insert(payload) on public.finance_v3_fx_confirmations to authenticated;
create policy v3_fx_confirmation_read on public.finance_v3_fx_confirmations for select to authenticated using((select auth.uid())=user_id);
create policy v3_fx_confirmation_insert on public.finance_v3_fx_confirmations for insert to authenticated with check((select auth.uid())=user_id);
create function public.finance_v3_guard_fx_confirmation() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;origin public.finance_v3_splits%rowtype;
 day date;pid text;old_cost jsonb;old_pay jsonb;new_costs jsonb;new_fx jsonb;matrix jsonb;next_pay jsonb;actual_cost bigint;reference_cost bigint;
 expense_delta bigint:=0;cash_delta bigint;merchant_delta bigint;deltas jsonb:='[]';obligations jsonb:='[]';part jsonb;person text;delta bigint;payer text;contact text;dir text;recv bigint:=0;pay bigint:=0;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or p->>'kind' is distinct from 'fx.confirm' or
 not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','confirmationId','splitId','paymentId','date','actualDebitMinor','feeMinor','feeIncluded','rule']) or
 coalesce(p->>'operationId','')!~uuid_regex or coalesce(p->>'confirmationId','')!~uuid_regex or coalesce(p->>'splitId','')!~uuid_regex or coalesce(p->>'paymentId','')!~uuid_regex or octet_length(p::text)>100000 then raise exception 'Invalid FX confirmation owner or envelope' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-fx-confirm:'||own::text,0));
 select * into origin from public.finance_v3_splits where user_id=own and id=(p->>'splitId')::uuid;
 if not found or not origin.payload?'fx' then raise exception 'FX bill unavailable';end if;
 if coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid confirmation date';end if;
 day:=(p->>'date')::date;
 if to_char(day,'YYYY-MM-DD')<>p->>'date' or day<origin.expense_date or day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Confirmation outside actual date scope';end if;
 pid:=p->>'paymentId';
 select x into old_cost from jsonb_array_elements(origin.payload->'fx'->'costs') x where x->>'paymentId'=pid;
 if old_cost is null or old_cost->>'status' is distinct from 'estimated' then raise exception 'Only an estimated payment can be confirmed';end if;
 if exists(select 1 from public.finance_v3_fx_confirmations c where c.user_id=own and c.split_id=origin.id and c.payment_id=pid::uuid) then raise exception 'Payment already confirmed' using errcode='40001';end if;
 select x into old_pay from jsonb_array_elements(origin.payload->'payments') x where x->>'id'=pid;
 reference_cost:=(old_pay->>'minor')::bigint;payer:=old_pay->>'payerId';
 select jsonb_agg(case when x->>'paymentId'=pid then jsonb_build_object('paymentId',pid,'status','actual','actualDebitMinor',p->'actualDebitMinor','feeMinor',p->'feeMinor','feeIncluded',p->'feeIncluded','rule',p->'rule') else x end order by (x->>'paymentId') collate "C") into new_costs from jsonb_array_elements(origin.payload->'fx'->'costs') x;
 new_fx:=origin.payload->'fx'||jsonb_build_object('costs',new_costs);
 matrix:=public.finance_v3_derive_fx_split(origin.payload||jsonb_build_object('fx',new_fx));
 -- Also enforce the existing complete funding and owner conservation invariants.
 perform public.finance_v3_calculate_myr_split(origin.payload||matrix);
 select x into next_pay from jsonb_array_elements(matrix->'payments') x where x->>'id'=pid;
 actual_cost:=(next_pay->>'minor')::bigint;merchant_delta:=actual_cost-reference_cost;
 cash_delta:=case when payer='self' then -merchant_delta else 0 end;
 for part in select x from jsonb_array_elements(origin.payload->'fx'->'funding') x where x->>'paymentId'=pid order by (x->>'participantId') collate "C" loop
  person:=part->>'participantId';
  select coalesce(sum((x->>'minor')::bigint),0) into delta from jsonb_array_elements(matrix->'funding') x where x->>'paymentId'=pid and x->>'participantId'=person;
  delta:=delta-coalesce((select sum((x->>'minor')::bigint) from jsonb_array_elements(origin.payload->'funding') x where x->>'paymentId'=pid and x->>'participantId'=person),0);
  deltas:=deltas||jsonb_build_array(jsonb_build_object('participantId',person,'minor',delta));
  if person='self' then expense_delta:=delta;end if;
  if delta=0 then continue;end if;
  if payer='self' and person<>'self' then contact:=person;dir:=case when delta>0 then 'receivable' else 'payable' end;
  elsif payer<>'self' and person='self' then contact:=payer;dir:=case when delta>0 then 'payable' else 'receivable' end;
  else continue;end if;
  obligations:=obligations||jsonb_build_array(jsonb_build_object('contactId',contact,'direction',dir,'minor',abs(delta)));
  if dir='receivable' then recv:=recv+abs(delta);else pay:=pay+abs(delta);end if;
 end loop;
 if -cash_delta<>expense_delta+recv-pay then raise exception 'FX adjustment conservation failed';end if;
 select coalesce(jsonb_agg(x order by (x->>'contactId') collate "C",(x->>'direction') collate "C"),'[]'::jsonb) into obligations from jsonb_array_elements(obligations) x;
 new.id:=(p->>'confirmationId')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.split_id:=origin.id;new.payment_id:=pid::uuid;new.confirmed_on:=day;new.version:=1;
 new.computed:=jsonb_build_object('referenceMinor',reference_cost,'actualMinor',actual_cost,'merchantCostMinor',merchant_delta,'personalExpenseMinor',expense_delta,'cashMinor',cash_delta,'method',old_pay->'methodId','payerId',payer,'deltaShares',deltas,'obligations',obligations,'receivableMinor',recv,'payableMinor',pay);
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_fx_confirmation() from public,anon,authenticated;
create trigger v3_fx_confirmation_validate before insert on public.finance_v3_fx_confirmations for each row execute function public.finance_v3_guard_fx_confirmation();
create function public.finance_v3_confirm_fx(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid;saved public.finance_v3_fx_confirmations%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'FX confirmation owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-fx-confirm:'||own::text,0));
 select * into saved from public.finance_v3_fx_confirmations where user_id=own and operation_id=op;
 if not found then insert into public.finance_v3_fx_confirmations(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'FX confirmation operation conflict' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.operation_id,'confirmationId',saved.id,'version',saved.version,'payload',saved.payload,'computed',saved.computed);
end $$;
revoke all on function public.finance_v3_confirm_fx(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_confirm_fx(jsonb) to authenticated;
alter publication supabase_realtime add table public.finance_v3_fx_confirmations;

create or replace function public.finance_v3_debt_origin(p_key text) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare own uuid:=auth.uid();parts text[]:=string_to_array(p_key,':');s public.finance_v3_splits%rowtype;r public.finance_v3_refunds%rowtype;debt jsonb;day date; e public.finance_v3_debt_events%rowtype; fc public.finance_v3_fx_confirmations%rowtype; excess_obj jsonb; opposite text;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or cardinality(parts)<>5 or parts[1] not in ('split','refund','overpayment','fx-confirmation') or parts[2]!~uuid_regex or parts[3]<>'debt' or parts[4]!~uuid_regex or parts[5] not in ('receivable','payable') then raise exception 'Invalid debt origin';end if;
 if parts[1]='fx-confirmation' then
  select * into fc from public.finance_v3_fx_confirmations where user_id=own and id=parts[2]::uuid;
  if not found then raise exception 'FX debt origin missing' using errcode='42501';end if;
  select * into s from public.finance_v3_splits where user_id=own and id=fc.split_id;
  if not found then raise exception 'FX original bill missing' using errcode='42501';end if;
  day:=fc.confirmed_on;
  select x into debt from jsonb_array_elements(fc.computed->'obligations') x where x->>'contactId'=parts[4] and x->>'direction'=parts[5];
 elsif parts[1]='overpayment' then
  select * into e from public.finance_v3_debt_events where user_id=own and id=parts[2]::uuid;
  if not found then raise exception 'Excess debt origin missing' using errcode='42501';end if;
  excess_obj:=e.payload->'excess';opposite:=case e.payload->>'direction' when 'receivable' then 'payable' when 'payable' then 'receivable' end;
  if e.payload->>'kind' is distinct from 'settlement' or coalesce(excess_obj->>'disposition','') not in ('refundable','credit') or e.payload->>'contactId' is distinct from parts[4] or opposite is distinct from parts[5] then raise exception 'Excess debt unavailable' using errcode='42501';end if;
  return jsonb_build_object('date',e.event_date,'activityId',excess_obj->'activityId','minor',excess_obj->'minor','cancelled',exists(select 1 from public.finance_v3_debt_events z where z.user_id=own and z.payload->>'reversesEventId'=e.id::text));
 elsif parts[1]='split' then
  select * into s from public.finance_v3_splits where user_id=own and id=parts[2]::uuid;
  if not found then raise exception 'Debt origin missing' using errcode='42501';end if;
  day:=s.expense_date;
  select x into debt from jsonb_array_elements(s.computed->'obligations') x where x->>'contactId'=parts[4] and x->>'direction'=parts[5];
 else
  select * into r from public.finance_v3_refunds where user_id=own and id=parts[2]::uuid;
  if not found then raise exception 'Refund debt origin missing' using errcode='42501';end if;
  select * into s from public.finance_v3_splits where user_id=own and id=r.split_id;
  if not found then raise exception 'Original bill missing' using errcode='42501';end if;
  day:=r.refund_date;
  select x into debt from jsonb_array_elements(r.computed->'obligations') x where x->>'contactId'=parts[4] and x->>'direction'=parts[5];
 end if;
 if debt is null or (debt->>'minor')::bigint<=0 then raise exception 'Original debt missing' using errcode='42501';end if;
 return jsonb_build_object('date',day,'activityId',s.payload->'activityId','minor',debt->'minor');
end $$;

-- TEST ONLY: qualify excess object variable, not JSON allocation alias.
create or replace function public.finance_v3_guard_debt_event() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; own uuid:=auth.uid(); kind text; dir text; contact text;
 event_day date; event_seq bigint; last_seq bigint; cash numeric; recv numeric:=0; pay numeric:=0;
 target public.finance_v3_debt_events%rowtype;
 item jsonb; prior jsonb; debt_key text; keys text[]:='{}'; key_parts text[];
 origin jsonb; original_minor bigint; delta numeric; touches bigint;
 allocated bigint; expected bigint; remaining numeric; method text; options jsonb; first_scope text; current_scope text; excess_obj jsonb; excess_minor bigint:=0; excess_scope text; selected_scope boolean:=false; excess_key text; excess_used numeric;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or
    not (public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','excess'])) or
    p->>'ownerId' is distinct from own::text or p->>'currency' is distinct from 'MYR' or
    coalesce(p->>'id','') !~ uuid_regex or coalesce(p->>'operationId','') !~ uuid_regex or coalesce(p->>'contactId','') !~ uuid_regex or
    jsonb_typeof(p->'allowCrossActivity') is distinct from 'boolean' or octet_length(p::text)>1000000
 then raise exception 'Invalid debt event owner or envelope' using errcode='42501';end if;
 -- All writers use the same per-owner transaction lock. The unique sequence
 -- also fails closed on stale MVCC snapshots or simultaneous sequence attempts.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt:'||own::text,0));
 event_seq:=public.finance_v3_minor(p->'sequence');
 select coalesce(max(e.sequence),0) into last_seq from public.finance_v3_debt_events e where e.user_id=own;
 if event_seq is null or event_seq<>last_seq+1 then raise exception 'Debt sequence conflict' using errcode='40001';end if;
 if coalesce(p->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid event date';end if;
 event_day:=(p->>'date')::date;
 if to_char(event_day,'YYYY-MM-DD')<>p->>'date' or event_day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid or future event date';end if;
 if jsonb_typeof(p->'cashMinor') is distinct from 'number' or p->>'cashMinor' !~ '^-?(0|[1-9][0-9]{0,13})$' then raise exception 'Invalid signed settlement cash';end if;
 cash:=(p->>'cashMinor')::numeric;kind:=p->>'kind';dir:=p->>'direction';contact:=p->>'contactId';method:=p->>'method';
 if p?'excess' then
  excess_obj:=p->'excess';
  if kind is distinct from 'settlement' or not public.finance_v3_exact_keys(excess_obj,array['minor','disposition','activityId']) or coalesce(excess_obj->>'disposition','') not in ('refundable','gift','credit','rounding') then raise exception 'Explicit valid overpayment disposition required';end if;
  excess_minor:=public.finance_v3_minor(excess_obj->'minor');
  if excess_minor is null or excess_minor<=0 or (excess_obj->'activityId' is distinct from 'null'::jsonb and (jsonb_typeof(excess_obj->'activityId') is distinct from 'string' or coalesce(excess_obj->>'activityId','')!~uuid_regex)) then raise exception 'Invalid excess amount or scope';end if;
  excess_scope:=coalesce(excess_obj->>'activityId','');
 end if;
 if jsonb_typeof(p->'allocations') is distinct from 'array' or jsonb_array_length(p->'allocations') not between 1 and 2000 then raise exception 'Explicit allocations required';end if;
 if kind='reverse' then
  if coalesce(p->>'reversesEventId','') !~ uuid_regex then raise exception 'Invalid reversal target';end if;
  select * into target from public.finance_v3_debt_events where user_id=own and id=(p->>'reversesEventId')::uuid;
  if not found or target.payload->>'kind'='reverse' or target.payload->>'contactId' is distinct from contact or
     event_day<target.event_date or target.payload->'direction' is distinct from p->'direction' or
     target.payload->'method' is distinct from p->'method' or cash<>-(target.payload->>'cashMinor')::numeric or
     jsonb_array_length(target.payload->'allocations')<>jsonb_array_length(p->'allocations') or
     exists(select 1 from public.finance_v3_debt_events e where e.user_id=own and e.payload->>'reversesEventId'=target.id::text)
  then raise exception 'Invalid or repeated reversal';end if;
  if target.payload->'excess'->>'disposition' in ('refundable','credit') then
   excess_key:='overpayment:'||target.id::text||':debt:'||contact||':'||case target.payload->>'direction' when 'receivable' then 'payable' else 'receivable' end;
   select coalesce(sum((a->>'minor')::numeric*case when e.payload->>'kind'='reverse' then -1 else 1 end),0) into excess_used
    from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own and a->>'debtKey'=excess_key;
   if excess_used<>0 then raise exception 'Reverse applications of excess balance before reversing original settlement';end if;
  end if;
 elsif p->'reversesEventId' is distinct from 'null'::jsonb then raise exception 'Unexpected reversal target';end if;

 for item in select x from jsonb_array_elements(p->'allocations') x loop
  if not public.finance_v3_exact_keys(item,array['debtKey','minor','expectedVersion']) or jsonb_typeof(item->'debtKey') is distinct from 'string' then raise exception 'Invalid allocation shape';end if;
  debt_key:=item->>'debtKey';key_parts:=string_to_array(debt_key,':');
  if cardinality(key_parts)<>5 or key_parts[1] not in ('split','refund','overpayment','fx-confirmation') or key_parts[2] !~ uuid_regex or key_parts[3]<>'debt' or key_parts[4]<>contact or key_parts[5] not in ('receivable','payable') or debt_key=any(keys)
  then raise exception 'Invalid or duplicate debt key';end if;
  keys:=array_append(keys,debt_key);
  allocated:=public.finance_v3_minor(item->'minor');expected:=public.finance_v3_minor(item->'expectedVersion');
  if allocated is null or allocated<=0 or expected is null or expected<1 then raise exception 'Invalid allocation amount or version';end if;
  origin:=public.finance_v3_debt_origin(debt_key);
  if coalesce((origin->>'cancelled')::boolean,false) or (origin->>'date')::date>event_day then raise exception 'Debt not available within owner and date scope';end if;
  current_scope:=coalesce(origin->>'activityId','');
  if first_scope is null then first_scope:=current_scope;
  elsif current_scope<>first_scope and p->'allowCrossActivity' is distinct from 'true'::jsonb then raise exception 'Cross-Activity confirmation required';end if;
  original_minor:=(origin->>'minor')::bigint;
  select coalesce(sum((a->>'minor')::numeric*case when e.payload->>'kind'='reverse' then -1 else 1 end),0),count(*)
   into delta,touches from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a
   where e.user_id=own and a->>'debtKey'=debt_key;
  if expected<>touches+1 then raise exception 'Debt version conflict' using errcode='40001';end if;
  remaining:=original_minor-delta;
  if excess_minor>0 then
   if allocated<>remaining then raise exception 'Overpayment must settle selected debts';end if;
   if current_scope=excess_scope then selected_scope:=true;end if;
  end if;
  if kind='reverse' then
   select x into prior from jsonb_array_elements(target.payload->'allocations') x where x->>'debtKey'=debt_key;
   if not found or (prior->>'minor')::bigint<>allocated or remaining+allocated>original_minor then raise exception 'Reversal allocation mismatch';end if;
  elsif allocated>remaining then raise exception 'Debt overpayment';end if;
  if key_parts[5]='receivable' then recv:=recv+allocated;else pay:=pay+allocated;end if;
 end loop;
 if recv>9007199254740991 or pay>9007199254740991 then raise exception 'Debt amount exceeds safe precision';end if;
 if kind='settlement' then
  if excess_minor>0 and not selected_scope then raise exception 'Overpayment scope not selected';end if;
  if not coalesce((dir='receivable' and recv>0 and pay=0 and cash=recv+excess_minor) or (dir='payable' and pay>0 and recv=0 and cash=-(pay+excess_minor)),false) then raise exception 'Settlement cash/direction mismatch';end if;
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method) not between 1 and 120 or btrim(method)<>method or method~'[[:cntrl:]]' then raise exception 'Invalid cash method';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (method=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method,false)) then raise exception 'Unknown owner cash method';end if;
 elsif kind='offset' then
  if recv=0 or recv<>pay or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Invalid noncash offset';end if;
 elsif kind is distinct from 'reverse' then raise exception 'Unsupported debt event';end if;
 new.id:=(p->>'id')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.sequence:=event_seq;new.event_date:=event_day;new.created_at:=statement_timestamp();
 return new;
end $$;



create or replace function public.finance_v3_guard_debt_state() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;parts text[];origin jsonb;expected bigint;last_version bigint;due date;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or
  not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','debtKey','expectedVersion','dueDate','readRevision']) or
  p->>'kind' is distinct from 'debt.state' or coalesce(p->>'operationId','') !~ uuid_regex or
  jsonb_typeof(p->'debtKey') is distinct from 'string' or octet_length(p::text)>10000
 then raise exception 'Invalid debt notification owner or envelope' using errcode='42501';end if;
 parts:=string_to_array(p->>'debtKey',':');
 if cardinality(parts)<>5 or parts[1] not in ('split','refund','overpayment','fx-confirmation') or parts[2]!~uuid_regex or parts[3]<>'debt' or parts[4]!~uuid_regex or parts[5] not in ('receivable','payable') then raise exception 'Invalid debt key';end if;
 origin:=public.finance_v3_debt_origin(p->>'debtKey');
 if p->'dueDate' is distinct from 'null'::jsonb then
  if jsonb_typeof(p->'dueDate') is distinct from 'string' or p->>'dueDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid debt due date';end if;
  due:=(p->>'dueDate')::date;
  if due<(origin->>'date')::date or to_char(due,'YYYY-MM-DD')<>p->>'dueDate' then raise exception 'Due date before debt or invalid';end if;
 end if;
 if p->'readRevision' is distinct from 'null'::jsonb and (jsonb_typeof(p->'readRevision') is distinct from 'string' or char_length(p->>'readRevision') not between 1 and 256 or p->>'readRevision'~'[[:cntrl:]]') then raise exception 'Invalid read revision';end if;
 expected:=public.finance_v3_minor(p->'expectedVersion');
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt-state:'||own::text,0));
 select coalesce(max(version),0) into last_version from public.finance_v3_debt_state_events where user_id=own and debt_key=p->>'debtKey';
 if expected is null or expected<>last_version then raise exception 'Debt notification version conflict' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.debt_key:=p->>'debtKey';new.version:=expected+1;new.created_at:=statement_timestamp();return new;
end $$;


-- TEST ONLY: a single statement-level MVCC snapshot of every currently implemented V3 authority.
-- SQL STABLE + SECURITY INVOKER; RLS remains active; explicit expected-owner binding.
-- No writes; no dynamic SQL; complete count + size gates, never truncated success.
create or replace function public.finance_v3_snapshot(p_expected_owner uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare own uuid:=auth.uid(); result jsonb;
begin
 if own is null or p_expected_owner is distinct from own then raise exception 'Snapshot owner mismatch' using errcode='42501';end if;
 -- All data retrieval below is ONE SQL statement under the calling query's MVCC snapshot.
 -- Explicit wire columns for legacy records/transfer/settings; bigint IDs encoded as strings.
 with
 r as (select id, jsonb_build_object('id',id::text,'user_id',user_id,'type',type,'amount',amount,'category',category,'method',method,'note',note,'date',date,'created_at',created_at,'updated_at',updated_at,'version',version,'deleted_at',deleted_at,'fx_currency',fx_currency,'fx_amount',fx_amount,'fx_rate',fx_rate,'fx_rate_date',fx_rate_date,'fx_provider',fx_provider) j from public.records where user_id=own limit 250001),
 t as (select id,jsonb_build_object('id',id::text,'user_id',user_id,'from_method',from_method,'to_method',to_method,'amount',amount,'note',note,'date',date,'created_at',created_at,'updated_at',updated_at,'version',version,'deleted_at',deleted_at) j from public.transfers where user_id=own limit 250001),
 a as (select id,to_jsonb(x) j from public.finance_activities x where user_id=own limit 1001),
 l as (select id,to_jsonb(x)||jsonb_build_object('record_id',record_id::text) j from public.finance_activity_links x where user_id=own limit 250001),
 c as (select id,to_jsonb(x) j from public.finance_claims x where user_id=own limit 250001),
 cr as (select id,to_jsonb(x) j from public.finance_claim_repayments x where user_id=own limit 250001),
 m as (select month,to_jsonb(x) j from public.monthly_budgets x where user_id=own limit 1001),
 ct as (select id,to_jsonb(x) j from public.finance_v3_contacts x where user_id=own limit 250001),
 sp as (select id,to_jsonb(x) j from public.finance_v3_splits x where user_id=own limit 250001),
 de as (select sequence,to_jsonb(x) j from public.finance_v3_debt_events x where user_id=own limit 250001),
 ao as (select id,to_jsonb(x) j from public.finance_v3_activity_operations x where user_id=own limit 250001),
 ds as (select id,to_jsonb(x) j from public.finance_v3_debt_state_events x where user_id=own limit 250001),
 rc as (select id,to_jsonb(x) j from public.finance_v3_receipts x where user_id=own limit 250001),
 so as (select id,to_jsonb(x) j from public.finance_v3_settings_operations x where user_id=own limit 250001),
 lo as (select id,to_jsonb(x) j from public.finance_v3_legacy_operations x where user_id=own limit 250001),
 rf as (select id,to_jsonb(x) j from public.finance_v3_refunds x where user_id=own limit 250001),
 fc as (select id,to_jsonb(x) j from public.finance_v3_fx_confirmations x where user_id=own limit 250001),
 st as (select jsonb_build_object('user_id',user_id,'category_budgets',category_budgets,'custom_options',custom_options,'version',version,'forecast_plans',forecast_plans,'opening_balances',opening_balances,'savings_goals',savings_goals,'saved_filters',saved_filters,'recurring_bills',recurring_bills,'review_state',review_state,'account_checks',account_checks) j from public.user_settings where user_id=own)
 select jsonb_build_object('schemaVersion',1,'ownerId',own,'asOfDate',(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date,
 'sources',jsonb_build_object(
 'records',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from r),
 'transfers',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from t),
 'activities',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from a),
 'activityLinks',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from l),
 'claims',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from c),
 'repayments',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from cr),
 'monthRows',(select coalesce(jsonb_agg(j order by month desc),'[]'::jsonb) from m),
 'contacts',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from ct),
 'splits',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from sp),
 'debtEvents',(select coalesce(jsonb_agg(j order by sequence),'[]'::jsonb) from de),
 'activityOperations',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from ao),
 'debtStates',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from ds),
 'receipts',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from rc),
 'settingsOperations',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from so),
 'legacyOperations',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from lo),
 'refunds',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from rf),
 'fxConfirmations',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from fc),
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'receipts',(select count(*) from rc),'settingsOperations',(select count(*) from so),'legacyOperations',(select count(*) from lo),'refunds',(select count(*) from rf),'fxConfirmations',(select count(*) from fc),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

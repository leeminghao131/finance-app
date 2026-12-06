-- TEST ONLY: preserve original foreign bill in same immutable split row.
-- Calculate independently; only MYR normalized matrix participates in existing ledger.
create function public.finance_v3_verify_fx_split(p jsonb) returns void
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
 if p->'totalMinor' is distinct from to_jsonb(total::bigint) or p->'rule' is distinct from jsonb_build_object('mode','custom','allocations',result_alloc) or p->'payments' is distinct from result_payments or p->'funding' is distinct from result_funding then raise exception 'FX original evidence disagrees with MYR ledger';end if;
end $$;
revoke all on function public.finance_v3_verify_fx_split(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_verify_fx_split(jsonb) to authenticated;

create or replace function public.finance_v3_guard_split_insert() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; person text; pay jsonb; line jsonb; options jsonb;
 category text; method text; expense_day date; activity_mode text; aid uuid; expected_activity_version bigint; a public.finance_activities%rowtype; active_id uuid;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if auth.uid() is null or new.user_id is distinct from auth.uid() or
    not (public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding']) or public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding','activityMode','activityId','activityVersion']) or public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding','activityMode','activityId','activityVersion','fx'])) or
    p->>'ownerId' is distinct from auth.uid()::text or p->>'splitId' is null or (p->>'splitId') !~ uuid_regex or
    new.operation_id::text !~ uuid_regex or new.operation_id is null then raise exception 'Invalid split identity or envelope' using errcode='42501';end if;
 if octet_length(p::text)>2000000 or jsonb_typeof(p->'date') is distinct from 'string' or p->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid split date';end if;
 expense_day:=(p->>'date')::date;
 if to_char(expense_day,'YYYY-MM-DD')<>p->>'date' or expense_day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid or future split date';end if;
 if jsonb_typeof(p->'category') is distinct from 'string' or jsonb_typeof(p->'note') is distinct from 'string' or
    char_length(p->>'category') not between 1 and 120 or char_length(p->>'note')>1000 or
    p->>'category'<>btrim(p->>'category') or p->>'note'<>btrim(p->>'note') or
    p->>'category'~'[[:cntrl:]]' or p->>'note'~'[[:cntrl:]]' then raise exception 'Invalid category or note';end if;
 if public.finance_v3_check_rule_shape(p->'rule',0) is distinct from true then raise exception 'Invalid split rule shape';end if;
 -- Frozen auto association must still match the current active Activity;
 -- a changed selection is a conflict, never silently attached elsewhere.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||new.user_id::text,0));
 select id into active_id from public.finance_activities where user_id=new.user_id and status='active';
 if p?'activityMode' then
  activity_mode:=p->>'activityMode';
  if coalesce(activity_mode,'') not in ('auto','exclude','explicit') then raise exception 'Invalid Activity association mode';end if;
  if p->'activityId'='null'::jsonb then
   if p->'activityVersion' is distinct from 'null'::jsonb or activity_mode='explicit' then raise exception 'Invalid null Activity association';end if;
  else
   if jsonb_typeof(p->'activityId') is distinct from 'string' or coalesce(p->>'activityId','') !~ uuid_regex or activity_mode='exclude' then raise exception 'Invalid Activity association ID';end if;
   aid:=(p->>'activityId')::uuid;
   expected_activity_version:=public.finance_v3_minor(p->'activityVersion');
   select * into a from public.finance_activities where user_id=new.user_id and id=aid;
   if not found or expected_activity_version is distinct from a.version then raise exception 'Activity association owner or version conflict' using errcode='40001';end if;
  end if;
  if activity_mode='auto' and aid is distinct from active_id then raise exception 'Active Activity changed; refresh association' using errcode='40001';end if;
 elsif active_id is not null then
  raise exception 'Activity selection required for new split' using errcode='40001';
 end if;
 if p?'fx' then perform public.finance_v3_verify_fx_split(p);end if;
 new.computed:=public.finance_v3_calculate_myr_split(p);
 -- Owner contacts must still exist and be active at the moment of creation.
 -- SHARE locks serialize against contact rename/archive for this transaction.
 for person in select x from jsonb_array_elements_text(p->'participantIds') x order by x collate "C" loop
  if person='self' then continue;end if;
  perform 1 from public.finance_v3_contacts where user_id=new.user_id and id=person::uuid and archived_at is null for share;
  if not found then raise exception 'Participant unavailable to owner' using errcode='42501';end if;
 end loop;
 select custom_options into options from public.user_settings where user_id=new.user_id;
 options:=coalesce(options,'{}'::jsonb);
 category:=p->>'category';
 if not (category=any(array['饮食','教育','住房','日用','交通','娱乐','运动','医疗','美容']) or
    coalesce(jsonb_typeof(options->'expenseCategories')='array' and (options->'expenseCategories')?category,false)) then raise exception 'Unknown expense category';end if;
 for pay in select x from jsonb_array_elements(p->'payments') x loop
  if not public.finance_v3_exact_keys(pay,array['id','payerId','methodId','minor']) or jsonb_typeof(pay->'id') is distinct from 'string' or jsonb_typeof(pay->'payerId') is distinct from 'string' then raise exception 'Invalid payment shape';end if;
  if pay->>'payerId'='self' then
   method:=pay->>'methodId';
   if jsonb_typeof(pay->'methodId') is distinct from 'string' or method~'[[:cntrl:]]' or
      not (method=any(array['TNG','CASH','BANK','GRAB PAY']) or
      coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false)) then raise exception 'Unknown owner payment method';end if;
  end if;
 end loop;
 for line in select x from jsonb_array_elements(p->'funding') x loop
  if not public.finance_v3_exact_keys(line,array['paymentId','participantId','minor']) or jsonb_typeof(line->'paymentId') is distinct from 'string' or jsonb_typeof(line->'participantId') is distinct from 'string' then raise exception 'Invalid funding shape';end if;
 end loop;
 new.id:=(p->>'splitId')::uuid;
 new.expense_date:=expense_day;
 new.version:=1;
 new.fingerprint:=encode(sha256(convert_to(public.finance_v3_json_canonical(p),'UTF8')),'hex');
 new.created_at:=statement_timestamp();
 return new;
end $$;


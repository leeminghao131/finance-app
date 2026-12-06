-- TEST ONLY: debt opening revision follows split association version. Historical events remain valid because moves are blocked after allocation.
create or replace function public.finance_v3_debt_origin(p_key text) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare own uuid:=auth.uid();parts text[]:=string_to_array(p_key,':');s public.finance_v3_splits%rowtype;r public.finance_v3_refunds%rowtype;debt jsonb;day date; e public.finance_v3_debt_events%rowtype; fc public.finance_v3_fx_confirmations%rowtype; excess_obj jsonb; opposite text; effective_scope jsonb; scope_version bigint;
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
 select m.payload->'activityId',m.version into effective_scope,scope_version from public.finance_v3_split_moves m where m.user_id=own and m.split_id=s.id order by m.version desc limit 1;
 if not found then effective_scope:=coalesce(s.payload->'activityId','null'::jsonb);scope_version:=1;end if;
 return jsonb_build_object('date',day,'activityId',effective_scope,'associationVersion',scope_version,'minor',debt->'minor');
end $$;



-- TEST ONLY. Extend existing immutable event envelope; no historical changes.
create or replace function public.finance_v3_guard_debt_event() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; own uuid:=auth.uid(); kind text; dir text; contact text;
 event_day date; event_seq bigint; last_seq bigint; cash numeric; recv numeric:=0; pay numeric:=0;
 target public.finance_v3_debt_events%rowtype;
 item jsonb; prior jsonb; debt_key text; keys text[]:='{}'; key_parts text[];
 origin jsonb; original_minor bigint; delta numeric; touches bigint;
 allocated bigint; expected bigint; remaining numeric; method text; options jsonb; first_scope text; current_scope text; excess_obj jsonb; excess_minor bigint:=0; excess_scope text; selected_scope boolean:=false; excess_key text; excess_used numeric; fx_obj jsonb; fx_digits int; fx_rate numeric; fx_original bigint; fx_actual bigint; fx_principal numeric;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or
    not (public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','excess']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','fx'])) or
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
 if p?'fx' then
  fx_obj:=p->'fx';
  if kind is distinct from 'settlement' or p?'excess' or not public.finance_v3_exact_keys(fx_obj,array['currency','foreignMinor','rate','actualMyrMinor','confirmDifference']) or fx_obj->'confirmDifference' is distinct from 'true'::jsonb or coalesce(dir,'') not in ('receivable','payable') then raise exception 'Explicit cross-currency settlement confirmation required';end if;
  fx_digits:=case when fx_obj->>'currency' in ('JPY','KRW','VND') then 0 when fx_obj->>'currency' in ('SGD','CNY','THB','USD','EUR','GBP','TWD','HKD','IDR','AUD') then 2 end;
  if fx_digits is null or jsonb_typeof(fx_obj->'rate') is distinct from 'string' or coalesce(fx_obj->>'rate','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,12})?$' then raise exception 'Invalid FX settlement rate or currency';end if;
  fx_rate:=(fx_obj->>'rate')::numeric;fx_original:=public.finance_v3_minor(fx_obj->'foreignMinor');fx_actual:=public.finance_v3_minor(fx_obj->'actualMyrMinor');
  if fx_rate<=0 or fx_rate>1000000000 or fx_original is null or fx_original<=0 or fx_actual is null or fx_actual<=0 then raise exception 'Invalid FX settlement amount';end if;
  fx_principal:=round(fx_original::numeric*fx_rate*100/(case fx_digits when 0 then 1 else 100 end));
  if fx_principal<1 or fx_principal>99999999999999 or cash<>(case when dir='receivable' then fx_actual else -fx_actual end) then raise exception 'FX settlement actual MYR cash mismatch';end if;
 end if;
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
  if expected<>touches+coalesce((origin->>'associationVersion')::bigint,1) then raise exception 'Debt version conflict' using errcode='40001';end if;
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
  if fx_obj is not null then
   if not coalesce((dir='receivable' and recv=fx_principal and pay=0) or (dir='payable' and pay=fx_principal and recv=0),false) then raise exception 'FX settlement principal does not match explicit allocations';end if;
  elsif not coalesce((dir='receivable' and recv>0 and pay=0 and cash=recv+excess_minor) or (dir='payable' and pay>0 and recv=0 and cash=-(pay+excess_minor)),false) then raise exception 'Settlement cash/direction mismatch';end if;
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method) not between 1 and 120 or btrim(method)<>method or method~'[[:cntrl:]]' then raise exception 'Invalid cash method';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (method=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method,false)) then raise exception 'Unknown owner cash method';end if;
 elsif kind='offset' then
  if recv=0 or recv<>pay or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Invalid noncash offset';end if;
 elsif kind is distinct from 'reverse' then raise exception 'Unsupported debt event';end if;
 new.id:=(p->>'id')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.sequence:=event_seq;new.event_date:=event_day;new.created_at:=statement_timestamp();
 return new;
end $$;




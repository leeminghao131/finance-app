-- TEST ONLY: native multi-debt settlement and equal-nominal offsets. Preserve original single-debt event format and immutable financial history.
-- TEST ONLY: immutable denomination and nominal repayment events; existing MYR ledger preserved.
create or replace function public.finance_v3_guard_debt_event() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; own uuid:=auth.uid(); kind text; dir text; contact text;
 event_day date; event_seq bigint; last_seq bigint; cash numeric; recv numeric:=0; pay numeric:=0;
 target public.finance_v3_debt_events%rowtype;
 item jsonb; prior jsonb; debt_key text; keys text[]:='{}'; key_parts text[];
 origin jsonb; original_minor bigint; delta numeric; touches bigint;
 allocated bigint; expected bigint; remaining numeric; method text; options jsonb; first_scope text; current_scope text; excess_obj jsonb; excess_minor bigint:=0; excess_scope text; selected_scope boolean:=false; excess_key text; excess_used numeric; fx_obj jsonb; fx_digits int; fx_rate numeric; fx_original bigint; fx_actual bigint; fx_principal numeric; native_obj jsonb; agreement jsonb; nominal_used numeric; nominal_remaining numeric; nominal_delta bigint; nominal_after numeric; book_release numeric; native_batch boolean:=false; nominal_recv numeric:=0; nominal_pay numeric:=0; n_item jsonb;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or
    not (public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','excess']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','fx']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','native'])) or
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
 if p?'native' then
  native_obj:=p->'native';
  if coalesce(native_obj->>'currency','') not in ('SGD','CNY','JPY','THB','USD','EUR','GBP','KRW','TWD','HKD','IDR','AUD','VND') or native_obj->'confirmed' is distinct from 'true'::jsonb then raise exception 'Explicit native currency agreement required';end if;
  if public.finance_v3_exact_keys(native_obj,array['currency','foreignMinor','confirmed']) then
   nominal_delta:=public.finance_v3_minor(native_obj->'foreignMinor');
   if coalesce(kind,'') not in ('denominate','settlement') or nominal_delta is null or nominal_delta<1 or p->'allowCrossActivity' is distinct from 'false'::jsonb or coalesce(dir,'') not in ('receivable','payable') then raise exception 'Explicit single-debt native currency agreement required';end if;
   if kind='denominate' and (cash<>0 or p->'method' is distinct from 'null'::jsonb) then raise exception 'Denomination must not move cash';end if;
   if kind='settlement' and cash*(case when dir='receivable' then 1 else -1 end)<=0 then raise exception 'Actual converted MYR cash required';end if;
  elsif public.finance_v3_exact_keys(native_obj,array['currency','allocations','confirmed']) then
   native_batch:=true;
   if coalesce(kind,'') not in ('settlement','offset') or jsonb_typeof(native_obj->'allocations') is distinct from 'array' then raise exception 'Explicit native batch allocations required';end if;
   if kind='settlement' and (coalesce(dir,'') not in ('receivable','payable') or cash*(case when dir='receivable' then 1 else -1 end)<=0) then raise exception 'Invalid native batch settlement direction or cash';end if;
   if kind='offset' and (cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb) then raise exception 'Native offset requires equal opposite nominal amounts without cash';end if;
  else raise exception 'Explicit native currency agreement required';
  end if;
 elsif kind='denominate' then raise exception 'Explicit denomination agreement required';
 end if;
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
 if native_batch then
  if jsonb_array_length(native_obj->'allocations')<>jsonb_array_length(p->'allocations') then raise exception 'Native batch allocation count mismatch';end if;
 elsif native_obj is not null and jsonb_array_length(p->'allocations')<>1 then raise exception 'Explicit single-debt native currency agreement required';end if;
 if kind='reverse' then
  if coalesce(p->>'reversesEventId','') !~ uuid_regex then raise exception 'Invalid reversal target';end if;
  select * into target from public.finance_v3_debt_events where user_id=own and id=(p->>'reversesEventId')::uuid;
  if not found or target.payload->>'kind' in ('reverse','denominate') or target.payload->>'contactId' is distinct from contact or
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
  if native_batch then
   n_item:=native_obj->'allocations'->(cardinality(keys)-1);
   if not coalesce(public.finance_v3_exact_keys(n_item,array['debtKey','foreignMinor']),false) or n_item->>'debtKey' is distinct from debt_key then raise exception 'Invalid native batch allocation identity';end if;
   nominal_delta:=public.finance_v3_minor(n_item->'foreignMinor');
   if nominal_delta is null or nominal_delta<1 then raise exception 'Invalid native batch amount';end if;
   if key_parts[5]='receivable' then nominal_recv:=nominal_recv+nominal_delta;else nominal_pay:=nominal_pay+nominal_delta;end if;
  end if;
  allocated:=public.finance_v3_minor(item->'minor');expected:=public.finance_v3_minor(item->'expectedVersion');
  if allocated is null or allocated<=0 or expected is null or expected<1 then raise exception 'Invalid allocation amount or version';end if;
  origin:=public.finance_v3_debt_origin(debt_key);
  if coalesce((origin->>'cancelled')::boolean,false) or (origin->>'date')::date>event_day then raise exception 'Debt not available within owner and date scope';end if;
  current_scope:=coalesce(origin->>'activityId','');
  if first_scope is null then first_scope:=current_scope;
  elsif current_scope<>first_scope and p->'allowCrossActivity' is distinct from 'true'::jsonb then raise exception 'Cross-Activity confirmation required';end if;
  original_minor:=(origin->>'minor')::bigint;
  select coalesce(sum((a->>'minor')::numeric*case when e.payload->>'kind'='reverse' then -1 when e.payload->>'kind'='denominate' then 0 else 1 end),0),count(*)
   into delta,touches from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a
   where e.user_id=own and a->>'debtKey'=debt_key;
  if expected<>touches+coalesce((origin->>'associationVersion')::bigint,1) then raise exception 'Debt version conflict' using errcode='40001';end if;
  remaining:=original_minor-delta;
  -- Read denomination and nominal consumption under the same owner lock.
  select e.payload into agreement from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own and a->>'debtKey'=debt_key and e.payload->>'kind'='denominate';
  if kind='denominate' then
   if touches<>0 or agreement is not null or key_parts[1]='overpayment' or allocated<>original_minor or allocated<>remaining or dir<>key_parts[5] then raise exception 'Only an untouched original debt may be denominated';end if;
  elsif agreement is not null then
   if kind<>'reverse' and (kind not in ('settlement','offset') or native_obj is null or native_obj->>'currency' is distinct from agreement->'native'->>'currency' or event_day<(agreement->>'date')::date) then raise exception 'Native debt requires explicit original-currency repayment';end if;
   select coalesce(sum(case when e.payload->>'kind'='reverse' then -coalesce((t.payload->'native'->>'foreignMinor')::numeric,(select (z->>'foreignMinor')::numeric from jsonb_array_elements(coalesce(t.payload->'native'->'allocations','[]'::jsonb)) z where z->>'debtKey'=debt_key),0) when e.payload->>'kind' in ('settlement','offset') then coalesce((e.payload->'native'->>'foreignMinor')::numeric,(select (z->>'foreignMinor')::numeric from jsonb_array_elements(coalesce(e.payload->'native'->'allocations','[]'::jsonb)) z where z->>'debtKey'=debt_key),0) else 0 end),0)
    into nominal_used from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a left join public.finance_v3_debt_events t on t.user_id=own and t.id::text=e.payload->>'reversesEventId' where e.user_id=own and a->>'debtKey'=debt_key;
   nominal_remaining:=(agreement->'native'->>'foreignMinor')::numeric-nominal_used;
   if kind='reverse' then
    if not target.payload?'native' or target.payload->'native'->>'currency' is distinct from agreement->'native'->>'currency' then raise exception 'Native reversal scope mismatch';end if;
    nominal_delta:=coalesce((target.payload->'native'->>'foreignMinor')::bigint,(select (z->>'foreignMinor')::bigint from jsonb_array_elements(coalesce(target.payload->'native'->'allocations','[]'::jsonb)) z where z->>'debtKey'=debt_key));
    if nominal_delta is null or nominal_delta<=0 then raise exception 'Missing native reversal allocation';end if;
    nominal_after:=nominal_remaining+nominal_delta;
    if nominal_after>(agreement->'native'->>'foreignMinor')::numeric or nominal_after<=0 or remaining+allocated<=0 then raise exception 'Native reversal or repayment violates principal conservation';end if;
   else
    if nominal_delta>nominal_remaining or nominal_remaining<=0 or remaining<=0 then raise exception 'Native repayment exceeds outstanding amount';end if;
    book_release:=case when nominal_delta=nominal_remaining then remaining else round(remaining*nominal_delta/nominal_remaining) end;
    if book_release<=0 or (nominal_delta<nominal_remaining and book_release>=remaining) then raise exception 'Native partial repayment too small for MYR book precision';end if;
    if allocated<>book_release then raise exception 'Native repayment book release mismatch';end if;
   end if;
  elsif native_obj is not null or (kind='reverse' and target.payload?'native') then raise exception 'Native debt requires explicit original-currency repayment';
  end if;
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
 if native_batch and (nominal_recv>99999999999999 or nominal_pay>99999999999999 or recv>99999999999999 or pay>99999999999999) then raise exception 'Native allocation total exceeds precision';end if;
 if kind='settlement' then
  if excess_minor>0 and not selected_scope then raise exception 'Overpayment scope not selected';end if;
  if native_obj is not null then
   if not coalesce((dir='receivable' and recv>0 and pay=0) or (dir='payable' and pay>0 and recv=0),false) then raise exception 'Native settlement direction mismatch';end if;
  elsif fx_obj is not null then
   if not coalesce((dir='receivable' and recv=fx_principal and pay=0) or (dir='payable' and pay=fx_principal and recv=0),false) then raise exception 'FX settlement principal does not match explicit allocations';end if;
  elsif not coalesce((dir='receivable' and recv>0 and pay=0 and cash=recv+excess_minor) or (dir='payable' and pay>0 and recv=0 and cash=-(pay+excess_minor)),false) then raise exception 'Settlement cash/direction mismatch';end if;
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method) not between 1 and 120 or btrim(method)<>method or method~'[[:cntrl:]]' then raise exception 'Invalid cash method';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (method=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method,false)) then raise exception 'Unknown owner cash method';end if;
 elsif kind='offset' then
  if native_batch then
   if nominal_recv=0 or nominal_recv<>nominal_pay or recv=0 or pay=0 or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Native offset requires equal opposite nominal amounts without cash';end if;
  elsif recv=0 or recv<>pay or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Invalid noncash offset';end if;
 elsif coalesce(kind,'') not in ('reverse','denominate') then raise exception 'Unsupported debt event';end if;
 new.id:=(p->>'id')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.sequence:=event_seq;new.event_date:=event_day;new.created_at:=statement_timestamp();
 return new;
end $$;




-- TEST ONLY. Preserve immutable legacy payloads and fingerprints; add explicit V3 association fields.
-- No changes to historic records. Debt scopes derive from frozen Activity ID.
create or replace function public.finance_v3_guard_split_insert() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; person text; pay jsonb; line jsonb; options jsonb;
 category text; method text; expense_day date; activity_mode text; aid uuid; expected_activity_version bigint; a public.finance_activities%rowtype; active_id uuid;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if auth.uid() is null or new.user_id is distinct from auth.uid() or
    not (public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding']) or public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding','activityMode','activityId','activityVersion'])) or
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

create or replace function public.finance_v3_guard_debt_event() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; own uuid:=auth.uid(); kind text; dir text; contact text;
 event_day date; event_seq bigint; last_seq bigint; cash numeric; recv numeric:=0; pay numeric:=0;
 target public.finance_v3_debt_events%rowtype;
 item jsonb; prior jsonb; debt_key text; keys text[]:='{}'; key_parts text[];
 origin public.finance_v3_splits%rowtype; original_minor bigint; delta numeric; touches bigint;
 allocated bigint; expected bigint; remaining numeric; method text; options jsonb; first_scope text; current_scope text;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or
    not public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId']) or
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
 elsif p->'reversesEventId' is distinct from 'null'::jsonb then raise exception 'Unexpected reversal target';end if;

 for item in select x from jsonb_array_elements(p->'allocations') x loop
  if not public.finance_v3_exact_keys(item,array['debtKey','minor','expectedVersion']) or jsonb_typeof(item->'debtKey') is distinct from 'string' then raise exception 'Invalid allocation shape';end if;
  debt_key:=item->>'debtKey';key_parts:=string_to_array(debt_key,':');
  if cardinality(key_parts)<>5 or key_parts[1]<>'split' or key_parts[2] !~ uuid_regex or key_parts[3]<>'debt' or key_parts[4]<>contact or key_parts[5] not in ('receivable','payable') or debt_key=any(keys)
  then raise exception 'Invalid or duplicate debt key';end if;
  keys:=array_append(keys,debt_key);
  allocated:=public.finance_v3_minor(item->'minor');expected:=public.finance_v3_minor(item->'expectedVersion');
  if allocated is null or allocated<=0 or expected is null or expected<1 then raise exception 'Invalid allocation amount or version';end if;
  select * into origin from public.finance_v3_splits where user_id=own and id=key_parts[2]::uuid;
  if not found or origin.expense_date>event_day or origin.payload->>'currency'<>'MYR'  then raise exception 'Debt not available within owner and date scope';end if;
  current_scope:=coalesce(origin.payload->>'activityId','');
  if first_scope is null then first_scope:=current_scope;
  elsif current_scope<>first_scope and p->'allowCrossActivity' is distinct from 'true'::jsonb then raise exception 'Cross-Activity confirmation required';end if;
  select (x->>'minor')::bigint into original_minor from jsonb_array_elements(origin.computed->'obligations') x where x->>'contactId'=contact and x->>'direction'=key_parts[5];
  if not found or original_minor<=0 then raise exception 'Original debt missing';end if;
  select coalesce(sum((a->>'minor')::numeric*case when e.payload->>'kind'='reverse' then -1 else 1 end),0),count(*)
   into delta,touches from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a
   where e.user_id=own and a->>'debtKey'=debt_key;
  if expected<>touches+1 then raise exception 'Debt version conflict' using errcode='40001';end if;
  remaining:=original_minor-delta;
  if kind='reverse' then
   select x into prior from jsonb_array_elements(target.payload->'allocations') x where x->>'debtKey'=debt_key;
   if not found or (prior->>'minor')::bigint<>allocated or remaining+allocated>original_minor then raise exception 'Reversal allocation mismatch';end if;
  elsif allocated>remaining then raise exception 'Debt overpayment';end if;
  if key_parts[5]='receivable' then recv:=recv+allocated;else pay:=pay+allocated;end if;
 end loop;
 if recv>9007199254740991 or pay>9007199254740991 then raise exception 'Debt amount exceeds safe precision';end if;
 if kind='settlement' then
  if not coalesce((dir='receivable' and recv>0 and pay=0 and cash=recv) or (dir='payable' and pay>0 and recv=0 and cash=-pay),false) then raise exception 'Settlement cash/direction mismatch';end if;
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method) not between 1 and 120 or btrim(method)<>method or method~'[[:cntrl:]]' then raise exception 'Invalid cash method';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (method=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method,false)) then raise exception 'Unknown owner cash method';end if;
 elsif kind='offset' then
  if recv=0 or recv<>pay or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Invalid noncash offset';end if;
 elsif kind is distinct from 'reverse' then raise exception 'Unsupported debt event';end if;
 new.id:=(p->>'id')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.sequence:=event_seq;new.event_date:=event_day;new.created_at:=statement_timestamp();
 return new;
end $$;


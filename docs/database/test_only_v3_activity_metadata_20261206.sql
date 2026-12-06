-- TEST ONLY: append-only Activity metadata edit, reusing existing owner CAS and receipts.
create or replace function public.finance_v3_guard_activity_operation() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); p jsonb:=new.payload; aid uuid; op uuid; expected bigint; k text;
 a public.finance_activities%rowtype; contacts uuid[]; month_day date; plan_day date; actual_day date;
 title_text text; curr text; budget_minor bigint; today date:=(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or
  coalesce(p->>'operationId','') !~ uuid_regex or coalesce(p->>'activityId','') !~ uuid_regex or octet_length(p::text)>100000
 then raise exception 'Invalid Activity operation identity' using errcode='42501';end if;
 aid:=(p->>'activityId')::uuid;op:=(p->>'operationId')::uuid;expected:=public.finance_v3_minor(p->'expectedVersion');k:=p->>'kind';
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
 if k in ('activity.plan','activity.edit') then
  if (k='activity.plan' and expected is distinct from 0) or (k='activity.edit' and (expected is null or expected<1 or expected>=99999999999999)) or not public.finance_v3_exact_keys(p,array['ownerId','operationId','activityId','expectedVersion','kind','title','budgetMinor','plannedMonth','plannedOn','defaultCurrency','contactIds'])
    or jsonb_typeof(p->'title') is distinct from 'string' or jsonb_typeof(p->'defaultCurrency') is distinct from 'string'
    or (p->'plannedMonth' is distinct from 'null'::jsonb and (jsonb_typeof(p->'plannedMonth') is distinct from 'string' or coalesce(p->>'plannedMonth','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])
    or jsonb_typeof(p->'contactIds') is distinct from 'array' or jsonb_array_length(p->'contactIds')>199
  then raise exception 'Invalid planned Activity command';end if;
  title_text:=p->>'title';curr:=p->>'defaultCurrency';
  if char_length(title_text) not between 1 and 90 or btrim(title_text)<>title_text or title_text~'[[:cntrl:]]' or curr !~ '^[A-Z]{3}$' then raise exception 'Invalid Activity title or currency';end if;
  month_day:=(p->>'plannedMonth'||'-01')::date;
  if p->'plannedOn' is distinct from 'null'::jsonb then
   if jsonb_typeof(p->'plannedOn') is distinct from 'string' or p->>'plannedOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid plan date';end if;
   plan_day:=(p->>'plannedOn')::date;
  end if;
  if p->'budgetMinor' is distinct from 'null'::jsonb then budget_minor:=public.finance_v3_minor(p->'budgetMinor');if budget_minor is null or budget_minor=0 then raise exception 'Invalid budget';end if;end if;
  if exists(select 1 from jsonb_array_elements(p->'contactIds') x where jsonb_typeof(x) is distinct from 'string' or (x#>>'{}') !~ uuid_regex) then raise exception 'Invalid Activity contact';end if;
  select coalesce(array_agg(x::uuid order by x collate "C"),'{}'::uuid[]) into contacts from jsonb_array_elements_text(p->'contactIds') x;
  if k='activity.plan' then
   insert into public.finance_activities(id,user_id,title,budget,status,started_on,ended_on,planned_month,planned_on,default_currency,contact_ids)
    values(aid,own,title_text,budget_minor::numeric/100,'planned',null,null,month_day,plan_day,curr,contacts) returning * into a;
  else
   -- Only metadata changes. Existing lifecycle, actual dates and financial rows untouched.
   update public.finance_activities set title=title_text,budget=budget_minor::numeric/100,planned_month=month_day,planned_on=plan_day,
    default_currency=curr,contact_ids=contacts,version=version+1
    where id=aid and user_id=own and version=expected returning * into a;
   if not found then raise exception 'Activity metadata revision conflict' using errcode='40001';end if;
  end if;
 elsif k='activity.transition' then
  if expected is null or expected<1 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','activityId','expectedVersion','kind','nextStatus','date'])
   or coalesce(p->>'nextStatus','') not in ('active','paused','finished') or coalesce(p->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid Activity transition command';end if;
  actual_day:=(p->>'date')::date;
  if actual_day>today then raise exception 'Future actual transition';end if;
  update public.finance_activities
   set status=p->>'nextStatus',started_on=case when status='planned' then actual_day else started_on end,
       ended_on=case when p->>'nextStatus'='finished' then actual_day else null end,version=version+1
   where id=aid and user_id=own and version=expected and status<>p->>'nextStatus' and (started_on is null or started_on<=actual_day)
   returning * into a;
  if not found then raise exception 'Activity version or transition conflict' using errcode='40001';end if;
 else raise exception 'Unsupported Activity command';end if;
 new.id:=op;new.activity_id:=aid;new.result:=to_jsonb(a);new.created_at:=statement_timestamp();
 return new;
end $$;
)) or (k='activity.plan' and p->'plannedMonth'='null'::jsonb)
    or jsonb_typeof(p->'contactIds') is distinct from 'array' or jsonb_array_length(p->'contactIds')>199
  then raise exception 'Invalid planned Activity command';end if;
  title_text:=p->>'title';curr:=p->>'defaultCurrency';
  if char_length(title_text) not between 1 and 90 or btrim(title_text)<>title_text or title_text~'[[:cntrl:]]' or curr !~ '^[A-Z]{3}$' then raise exception 'Invalid Activity title or currency';end if;
  month_day:=(p->>'plannedMonth'||'-01')::date;
  if p->'plannedOn' is distinct from 'null'::jsonb then
   if jsonb_typeof(p->'plannedOn') is distinct from 'string' or p->>'plannedOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid plan date';end if;
   plan_day:=(p->>'plannedOn')::date;
  end if;
  if p->'budgetMinor' is distinct from 'null'::jsonb then budget_minor:=public.finance_v3_minor(p->'budgetMinor');if budget_minor is null or budget_minor=0 then raise exception 'Invalid budget';end if;end if;
  if exists(select 1 from jsonb_array_elements(p->'contactIds') x where jsonb_typeof(x) is distinct from 'string' or (x#>>'{}') !~ uuid_regex) then raise exception 'Invalid Activity contact';end if;
  select coalesce(array_agg(x::uuid order by x collate "C"),'{}'::uuid[]) into contacts from jsonb_array_elements_text(p->'contactIds') x;
  insert into public.finance_activities(id,user_id,title,budget,status,started_on,ended_on,planned_month,planned_on,default_currency,contact_ids)
   values(aid,own,title_text,budget_minor::numeric/100,'planned',null,null,month_day,plan_day,curr,contacts) returning * into a;
 elsif k='activity.transition' then
  if expected is null or expected<1 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','activityId','expectedVersion','kind','nextStatus','date'])
   or coalesce(p->>'nextStatus','') not in ('active','paused','finished') or coalesce(p->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid Activity transition command';end if;
  actual_day:=(p->>'date')::date;
  if actual_day>today then raise exception 'Future actual transition';end if;
  update public.finance_activities
   set status=p->>'nextStatus',started_on=case when status='planned' then actual_day else started_on end,
       ended_on=case when p->>'nextStatus'='finished' then actual_day else null end,version=version+1
   where id=aid and user_id=own and version=expected and status<>p->>'nextStatus' and (started_on is null or started_on<=actual_day)
   returning * into a;
  if not found then raise exception 'Activity version or transition conflict' using errcode='40001';end if;
 else raise exception 'Unsupported Activity command';end if;
 new.id:=op;new.activity_id:=aid;new.result:=to_jsonb(a);new.created_at:=statement_timestamp();
 return new;
end $$;

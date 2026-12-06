-- TEST ONLY. Extend existing Activity identity, no backfill or history changes.
-- Original active/paused/finished records stay valid with defaults.
alter table public.finance_activities
 add column planned_month date,
 add column planned_on date,
 add column default_currency text not null default 'MYR',
 add column contact_ids uuid[] not null default '{}'::uuid[];
alter table public.finance_activities alter column started_on drop not null;
alter table public.finance_activities drop constraint finance_activities_status_check;
alter table public.finance_activities
 add constraint finance_activities_status_check check(status in ('planned','active','paused','finished')),
 add constraint v3_activity_actual_dates check(
   (status='planned' and planned_month is not null and started_on is null and ended_on is null)
   or (status<>'planned' and started_on is not null)),
 add constraint v3_activity_plan_dates check(
   (planned_month is null or (extract(day from planned_month)=1 and planned_month between date '0100-01-01' and date '9999-12-01'))
   and (planned_on is null or (planned_month is not null and date_trunc('month',planned_on)::date=planned_month))),
 add constraint v3_activity_currency check(default_currency ~ '^[A-Z]{3}$'),
 add constraint v3_activity_contacts_limit check(cardinality(contact_ids)<=199 and array_position(contact_ids,null) is null);

-- Existing RLS and unique active index stay intact. Serialize Activity state
-- transitions with future split creation association checks.
create function public.finance_v3_guard_activity() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); c uuid; today date:=(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date;
begin
 if own is null or new.user_id is distinct from own then raise exception 'Activity owner mismatch' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
 if cardinality(new.contact_ids)<>(select count(distinct x) from unnest(new.contact_ids) x) then raise exception 'Duplicate Activity contact';end if;
 if new.status<>'planned' and (new.started_on>today or new.ended_on>today) then raise exception 'Future actual Activity date';end if;
 if tg_op='INSERT' then
  if new.version<>1 or new.status not in ('planned','active') then raise exception 'Invalid initial Activity';end if;
  if new.status='active' and new.started_on is null then raise exception 'Actual start required';end if;
 else
  if new.id is distinct from old.id or new.user_id is distinct from old.user_id or new.created_at is distinct from old.created_at or new.version<>old.version+1
   then raise exception 'Activity identity or version conflict' using errcode='40001';end if;
  if old.status='planned' then
   if new.status not in ('planned','active') or (new.status='active' and new.started_on is null) then raise exception 'Invalid Planned Activity transition';end if;
  else
   if new.started_on is distinct from old.started_on then raise exception 'Actual start date is immutable';end if;
   if new.status<>old.status and not ((old.status='active' and new.status in ('paused','finished')) or (old.status='paused' and new.status in ('active','finished'))) then raise exception 'Invalid Activity transition';end if;
   if old.status='finished' and new.ended_on is distinct from old.ended_on then raise exception 'Actual end date is immutable';end if;
  end if;
 end if;
 for c in select x from unnest(new.contact_ids) x order by x loop
  if tg_op='UPDATE' and c=any(old.contact_ids) then
   perform 1 from public.finance_v3_contacts where user_id=own and id=c;
  else
   perform 1 from public.finance_v3_contacts where user_id=own and id=c and archived_at is null for share;
  end if;
  if not found then raise exception 'Activity contact unavailable to owner' using errcode='42501';end if;
 end loop;
 new.updated_at:=statement_timestamp();
 return new;
end $$;
revoke all on function public.finance_v3_guard_activity() from public,anon,authenticated;
create trigger finance_v3_activity_validate before insert or update on public.finance_activities for each row execute function public.finance_v3_guard_activity();

-- Immutable command receipts. Ordinary legacy Activity writers are still
-- permitted under existing RLS and the new guard. V3 uses the CAS RPC.
create table public.finance_v3_activity_operations(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,
 activity_id uuid not null references public.finance_activities(id),
 payload jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id)
);
alter table public.finance_v3_activity_operations enable row level security;
revoke all on public.finance_v3_activity_operations from public,anon,authenticated;
grant select on public.finance_v3_activity_operations to authenticated;
grant insert(payload) on public.finance_v3_activity_operations to authenticated;
create policy v3_activity_ops_read on public.finance_v3_activity_operations for select to authenticated using((select auth.uid())=user_id);
create policy v3_activity_ops_insert on public.finance_v3_activity_operations for insert to authenticated with check((select auth.uid())=user_id);
create index v3_activity_ops_target_idx on public.finance_v3_activity_operations(activity_id);

create function public.finance_v3_guard_activity_operation() returns trigger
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
 if k='activity.plan' then
  if expected is distinct from 0 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','activityId','expectedVersion','kind','title','budgetMinor','plannedMonth','plannedOn','defaultCurrency','contactIds'])
    or jsonb_typeof(p->'title') is distinct from 'string' or jsonb_typeof(p->'defaultCurrency') is distinct from 'string'
    or jsonb_typeof(p->'plannedMonth') is distinct from 'string' or coalesce(p->>'plannedMonth','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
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
revoke all on function public.finance_v3_guard_activity_operation() from public,anon,authenticated;
create trigger finance_v3_activity_operation_validate before insert on public.finance_v3_activity_operations for each row execute function public.finance_v3_guard_activity_operation();
create function public.finance_v3_apply_activity_operation(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); op uuid; saved public.finance_v3_activity_operations%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Activity owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;
 if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
 select * into saved from public.finance_v3_activity_operations where user_id=own and id=op;
 if not found then insert into public.finance_v3_activity_operations(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Activity operation conflict' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.id,'activityId',saved.activity_id,'payload',saved.payload,'result',saved.result);
end $$;
revoke all on function public.finance_v3_apply_activity_operation(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_apply_activity_operation(jsonb) to authenticated;

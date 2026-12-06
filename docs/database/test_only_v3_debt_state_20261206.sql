-- TEST ONLY. Append-only reminder metadata, independent of financial debt.
-- No mutation of original obligations, split payments, settlements or accounts.
create table public.finance_v3_debt_state_events(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,
 debt_key text not null,
 version bigint not null check(version between 1 and 99999999999999),
 payload jsonb not null,
 created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id),
 unique(user_id,debt_key,version)
);
alter table public.finance_v3_debt_state_events enable row level security;
revoke all on public.finance_v3_debt_state_events from public,anon,authenticated;
grant select on public.finance_v3_debt_state_events to authenticated;
grant insert(payload) on public.finance_v3_debt_state_events to authenticated;
create policy v3_debt_state_read on public.finance_v3_debt_state_events for select to authenticated using((select auth.uid())=user_id);
create policy v3_debt_state_insert on public.finance_v3_debt_state_events for insert to authenticated with check((select auth.uid())=user_id);

create function public.finance_v3_guard_debt_state() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;parts text[];origin public.finance_v3_splits%rowtype;expected bigint;last_version bigint;due date;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or
  not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','debtKey','expectedVersion','dueDate','readRevision']) or
  p->>'kind' is distinct from 'debt.state' or coalesce(p->>'operationId','') !~ uuid_regex or
  jsonb_typeof(p->'debtKey') is distinct from 'string' or octet_length(p::text)>10000
 then raise exception 'Invalid debt notification owner or envelope' using errcode='42501';end if;
 parts:=string_to_array(p->>'debtKey',':');
 if cardinality(parts)<>5 or parts[1]<>'split' or parts[2]!~uuid_regex or parts[3]<>'debt' or parts[4]!~uuid_regex or parts[5] not in ('receivable','payable') then raise exception 'Invalid debt key';end if;
 select * into origin from public.finance_v3_splits where user_id=own and id=parts[2]::uuid;
 if not found or not exists(select 1 from jsonb_array_elements(origin.computed->'obligations') x where x->>'contactId'=parts[4] and x->>'direction'=parts[5] and (x->>'minor')::bigint>0) then raise exception 'Debt not available to owner' using errcode='42501';end if;
 if p->'dueDate' is distinct from 'null'::jsonb then
  if jsonb_typeof(p->'dueDate') is distinct from 'string' or p->>'dueDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid debt due date';end if;
  due:=(p->>'dueDate')::date;
  if due<origin.expense_date or to_char(due,'YYYY-MM-DD')<>p->>'dueDate' then raise exception 'Due date before debt or invalid';end if;
 end if;
 if p->'readRevision' is distinct from 'null'::jsonb and (jsonb_typeof(p->'readRevision') is distinct from 'string' or char_length(p->>'readRevision') not between 1 and 256 or p->>'readRevision'~'[[:cntrl:]]') then raise exception 'Invalid read revision';end if;
 expected:=public.finance_v3_minor(p->'expectedVersion');
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt-state:'||own::text,0));
 select coalesce(max(version),0) into last_version from public.finance_v3_debt_state_events where user_id=own and debt_key=p->>'debtKey';
 if expected is null or expected<>last_version then raise exception 'Debt notification version conflict' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.debt_key:=p->>'debtKey';new.version:=expected+1;new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_debt_state() from public,anon,authenticated;
create trigger v3_debt_state_validate before insert on public.finance_v3_debt_state_events for each row execute function public.finance_v3_guard_debt_state();

create function public.finance_v3_apply_debt_state(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid;saved public.finance_v3_debt_state_events%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Debt state owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt-state:'||own::text,0));
 select * into saved from public.finance_v3_debt_state_events where user_id=own and id=op;
 if not found then insert into public.finance_v3_debt_state_events(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Debt state operation conflict' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.id,'debtKey',saved.debt_key,'version',saved.version,'payload',saved.payload);
end $$;
revoke all on function public.finance_v3_apply_debt_state(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_apply_debt_state(jsonb) to authenticated;

-- Publish new TEST authorities for owner-filtered change notifications.
alter publication supabase_realtime add table public.finance_v3_contacts,public.finance_v3_splits,public.finance_v3_debt_events,public.finance_v3_activity_operations,public.finance_v3_debt_state_events;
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
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

-- TEST ONLY. Atomic, idempotent configuration changes to existing versioned
-- settings/monthly_budgets. No changes to record, transfer, debt or amount rows.
create table public.finance_v3_settings_operations(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,
 version bigint not null check(version between 1 and 99999999999999),
 payload jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id)
);
alter table public.finance_v3_settings_operations enable row level security;
revoke all on public.finance_v3_settings_operations from public,anon,authenticated;
grant select,insert(payload) on public.finance_v3_settings_operations to authenticated;
create policy v3_settings_read on public.finance_v3_settings_operations for select to authenticated using((select auth.uid())=user_id);
create policy v3_settings_insert on public.finance_v3_settings_operations for insert to authenticated with check((select auth.uid())=user_id);
create function public.finance_v3_guard_settings_operation() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;v jsonb;item record;plan jsonb;k text;mon text;expected bigint;actual bigint;saved_value jsonb;due date;amount numeric;ids text[]:=array[]::text[];
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text
 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','expectedVersion','month','value'])
 or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>250000
 then raise exception 'Invalid settings owner or envelope' using errcode='42501';end if;
 k:=p->>'kind';mon:=p->>'month';v:=p->'value';expected:=public.finance_v3_minor(p->'expectedVersion');
 if expected is null or expected>=99999999999999 or k is null or k not in ('budget.month','budget.template','forecast.plans') then raise exception 'Invalid settings operation';end if;
 if k='budget.month' then
  if jsonb_typeof(p->'month') is distinct from 'string' or mon!~'^[0-9]{4}-(0[1-9]|1[0-2])$' or to_char((mon||'-01')::date,'YYYY-MM')<>mon then raise exception 'Invalid budget month';end if;
 elsif p->'month' is distinct from 'null'::jsonb then raise exception 'Unexpected month';end if;
 if k in ('budget.month','budget.template') then
  if jsonb_typeof(v) is distinct from 'object' or (select count(*) from jsonb_each(v))>300 then raise exception 'Invalid budget object';end if;
  for item in select key,value from jsonb_each(v) loop
   if char_length(item.key) not between 1 and 120 or item.key<>btrim(item.key) or item.key~'[[:cntrl:]]' or jsonb_typeof(item.value) is distinct from 'string' then raise exception 'Invalid budget category or amount';end if;
   if item.value#>>'{}'<>'' then
    if (item.value#>>'{}')!~'^(0|[1-9][0-9]*)[.][0-9]{2}$' or char_length(item.value#>>'{}')>15 then raise exception 'Invalid canonical budget amount';end if;
    amount:=(item.value#>>'{}')::numeric;
    if amount*100>99999999999999 then raise exception 'Budget exceeds precision';end if;
   end if;
  end loop;
 else
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v)>200 then raise exception 'Invalid expected income list';end if;
  for plan in select value from jsonb_array_elements(v) loop
   if not public.finance_v3_exact_keys(plan,array['id','date','amount','note']) or jsonb_typeof(plan->'id') is distinct from 'string' or char_length(plan->>'id') not between 1 and 120 or plan->>'id'~'[[:cntrl:]]' or (plan->>'id')=any(ids)
    or jsonb_typeof(plan->'date') is distinct from 'string' or plan->>'date'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(plan->'amount') is distinct from 'number' or jsonb_typeof(plan->'note') is distinct from 'string' or char_length(plan->>'note')>300 then raise exception 'Invalid expected income';end if;
   due:=(plan->>'date')::date;
   amount:=(plan->>'amount')::numeric;
   if to_char(due,'YYYY-MM-DD')<>plan->>'date' or amount<=0 or amount*100<>trunc(amount*100) or amount*100>99999999999999 then raise exception 'Invalid expected income date or amount';end if;
   ids:=array_append(ids,plan->>'id');
  end loop;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-settings:'||own::text,0));
 if k='budget.month' then
  if expected=0 then
   insert into public.monthly_budgets(user_id,month,category_budgets) values(own,mon,v) returning version,category_budgets into actual,saved_value;
  else
   update public.monthly_budgets set category_budgets=v where user_id=own and month=mon and version=expected returning version,category_budgets into actual,saved_value;
  end if;
 elsif k='budget.template' then
  if expected=0 then insert into public.user_settings(user_id,category_budgets) values(own,v) returning version,category_budgets into actual,saved_value;
  else update public.user_settings set category_budgets=v where user_id=own and version=expected returning version,category_budgets into actual,saved_value;end if;
 else
  if expected=0 then insert into public.user_settings(user_id,forecast_plans) values(own,v) returning version,forecast_plans into actual,saved_value;
  else update public.user_settings set forecast_plans=v where user_id=own and version=expected returning version,forecast_plans into actual,saved_value;end if;
 end if;
 if actual is distinct from expected+1 or saved_value is distinct from v then raise exception 'Settings version conflict; nothing applied' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=actual;
 new.result:=jsonb_build_object('version',actual,'kind',k,'month',p->'month','value',saved_value);
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_settings_operation() from public,anon,authenticated;
create trigger v3_settings_validate before insert on public.finance_v3_settings_operations for each row execute function public.finance_v3_guard_settings_operation();
create function public.finance_v3_apply_settings_operation(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid;saved public.finance_v3_settings_operations%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Settings owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-settings:'||own::text,0));
 select * into saved from public.finance_v3_settings_operations where user_id=own and id=op;
 if not found then insert into public.finance_v3_settings_operations(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Settings operation ID reused' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.id,'payload',saved.payload,'result',saved.result);
end $$;
revoke all on function public.finance_v3_apply_settings_operation(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_apply_settings_operation(jsonb) to authenticated;
alter publication supabase_realtime add table public.finance_v3_settings_operations;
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
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'receipts',(select count(*) from rc),'settingsOperations',(select count(*) from so),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

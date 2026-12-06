-- TEST ONLY: append-only correction history. No modification or deletion of original rows.
create table public.finance_v3_split_changes(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,split_id uuid not null,version bigint not null check(version between 2 and 99999999999999),
 payload jsonb not null,created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id),unique(user_id,split_id,version),
 foreign key(user_id,split_id) references public.finance_v3_splits(user_id,id) on delete restrict
);
alter table public.finance_v3_split_changes enable row level security;
revoke all on public.finance_v3_split_changes from public,anon,authenticated;
grant select,insert(payload) on public.finance_v3_split_changes to authenticated;
create policy v3_split_change_read on public.finance_v3_split_changes for select to authenticated using((select auth.uid())=user_id);
create policy v3_split_change_insert on public.finance_v3_split_changes for insert to authenticated with check((select auth.uid())=user_id);
-- Serialize changes and every possible dependency on the same owner lock.
create function public.finance_v3_guard_active_split_dependency() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); ids text[]:='{}'; k text; a jsonb; latest text;
begin
 if own is null or new.user_id is distinct from own then raise exception 'Split dependency owner mismatch' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-split-change:'||own::text,0));
 if tg_table_name='finance_v3_debt_events' then
  for a in select x from jsonb_array_elements(new.payload->'allocations') x loop
   k:=a->>'debtKey';if split_part(k,':',1)='split' then ids:=array_append(ids,split_part(k,':',2));end if;
  end loop;
 elsif tg_table_name='finance_v3_debt_state_events' then
  k:=new.payload->>'debtKey';if split_part(k,':',1)='split' then ids:=array_append(ids,split_part(k,':',2));end if;
 elsif tg_table_name='finance_v3_receipts' then
  if new.source_type='split' then ids:=array_append(ids,new.source_id);end if;
 else ids:=array_append(ids,new.payload->>'splitId');end if;
 foreach k in array ids loop
  select payload->>'kind' into latest from public.finance_v3_split_changes where user_id=own and split_id::text=k order by version desc limit 1;
  if latest in ('split.void','split.replace') then raise exception 'Split is inactive' using errcode='40001';end if;
 end loop;
 return new;
end $$;
revoke all on function public.finance_v3_guard_active_split_dependency() from public,anon,authenticated;
create trigger a_v3_active_split_debt before insert on public.finance_v3_debt_events for each row execute function public.finance_v3_guard_active_split_dependency();
create trigger a_v3_active_split_reminder before insert on public.finance_v3_debt_state_events for each row execute function public.finance_v3_guard_active_split_dependency();
create trigger a_v3_active_split_refund before insert on public.finance_v3_refunds for each row execute function public.finance_v3_guard_active_split_dependency();
create trigger a_v3_active_split_fx before insert on public.finance_v3_fx_confirmations for each row execute function public.finance_v3_guard_active_split_dependency();
create trigger a_v3_active_split_move before insert on public.finance_v3_split_moves for each row execute function public.finance_v3_guard_active_split_dependency();
create trigger a_v3_active_split_receipt before insert or update on public.finance_v3_receipts for each row execute function public.finance_v3_guard_active_split_dependency();
create function public.finance_v3_guard_split_change() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;origin public.finance_v3_splits%rowtype;prior public.finance_v3_split_changes%rowtype;sid uuid;k text;expected bigint;prefix text;rep jsonb;
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','splitId','expectedVersion','replacementId','replacementOperationId','replacement']) or octet_length(p::text)>2100000 then raise exception 'Invalid split correction envelope' using errcode='42501';end if;
 sid:=(p->>'splitId')::uuid;k:=p->>'kind';expected:=public.finance_v3_minor(p->'expectedVersion');
 if expected is null or expected<1 or expected>=99999999999999 or coalesce(k,'') not in ('split.void','split.restore','split.replace') or (p->>'operationId')::uuid is null then raise exception 'Invalid split correction';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-split-change:'||own::text,0));
 select * into origin from public.finance_v3_splits where user_id=own and id=sid;
 if not found or origin.payload?'fx' or origin.payload?'walletFunding' then raise exception 'Only ordinary MYR split corrections supported';end if;
 select * into prior from public.finance_v3_split_changes where user_id=own and split_id=sid order by version desc limit 1;
 if expected<>coalesce(prior.version,1) or (k='split.restore' and prior.payload->>'kind' is distinct from 'split.void') or (k<>'split.restore' and prior.payload->>'kind' in ('split.void','split.replace')) then raise exception 'Split correction revision conflict' using errcode='40001';end if;
 prefix:='split:'||sid::text||':';
 if exists(select 1 from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own and starts_with(a->>'debtKey',prefix))
 or exists(select 1 from public.finance_v3_debt_state_events e where e.user_id=own and starts_with(e.debt_key,prefix))
 or exists(select 1 from public.finance_v3_refunds where user_id=own and split_id=sid)
 or exists(select 1 from public.finance_v3_fx_confirmations where user_id=own and split_id=sid)
 or exists(select 1 from public.finance_v3_split_moves where user_id=own and split_id=sid)
 or exists(select 1 from public.finance_v3_receipts where user_id=own and source_type='split' and source_id=sid::text)
 then raise exception 'Split has dependent history';end if;
 if k='split.replace' then
  rep:=p->'replacement';
  if jsonb_typeof(rep) is distinct from 'object' or rep->>'splitId' is distinct from p->>'replacementId' or rep->>'ownerId' is distinct from own::text or rep?'fx' or rep?'walletFunding' or (p->>'replacementId')::uuid is null or (p->>'replacementOperationId')::uuid is null or (select count(distinct x) from unnest(array[sid,(p->>'operationId')::uuid,(p->>'replacementId')::uuid,(p->>'replacementOperationId')::uuid]) x)<>4 or exists(select 1 from public.finance_v3_splits where user_id=own and (id=(p->>'replacementId')::uuid or operation_id=(p->>'replacementOperationId')::uuid)) then raise exception 'Invalid replacement split';end if;
 else
  if p->'replacement' is distinct from 'null'::jsonb or p->'replacementId' is distinct from 'null'::jsonb or p->'replacementOperationId' is distinct from 'null'::jsonb then raise exception 'Unexpected replacement';end if;
 end if;
 new.id:=(p->>'operationId')::uuid;new.split_id:=sid;new.version:=expected+1;new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_split_change() from public,anon,authenticated;
create trigger v3_split_change_validate before insert on public.finance_v3_split_changes for each row execute function public.finance_v3_guard_split_change();
create function public.finance_v3_apply_split_replacement() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.payload->>'kind'='split.replace' then
  -- Existing split trigger independently validates every amount and participant.
  insert into public.finance_v3_splits(operation_id,payload) values((new.payload->>'replacementOperationId')::uuid,new.payload->'replacement');
 end if;
 return new;
end $$;
revoke all on function public.finance_v3_apply_split_replacement() from public,anon,authenticated;
create trigger v3_split_replacement_atomic after insert on public.finance_v3_split_changes for each row execute function public.finance_v3_apply_split_replacement();
create function public.finance_v3_change_split(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid; saved public.finance_v3_split_changes%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Split correction owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-split-change:'||own::text,0));
 select * into saved from public.finance_v3_split_changes where user_id=own and id=op;
 if not found then insert into public.finance_v3_split_changes(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Split correction operation conflict' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',own,'operationId',saved.id,'splitId',saved.split_id,'version',saved.version,'payload',saved.payload);
end $$;
revoke all on function public.finance_v3_change_split(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_change_split(jsonb) to authenticated;
alter publication supabase_realtime add table public.finance_v3_split_changes;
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
 sm as (select id,to_jsonb(x) j from public.finance_v3_split_moves x where user_id=own limit 250001),
 we as (select id,to_jsonb(x) j from public.finance_v3_wallet_events x where user_id=own limit 250001),
 sc as (select id,to_jsonb(x) j from public.finance_v3_split_changes x where user_id=own limit 250001),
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
 'splitMoves',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from sm),
 'walletEvents',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from we),
 'splitChanges',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from sc),
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'receipts',(select count(*) from rc),'settingsOperations',(select count(*) from so),'legacyOperations',(select count(*) from lo),'refunds',(select count(*) from rf),'fxConfirmations',(select count(*) from fc),'splitMoves',(select count(*) from sm),'walletEvents',(select count(*) from we),'splitChanges',(select count(*) from sc),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

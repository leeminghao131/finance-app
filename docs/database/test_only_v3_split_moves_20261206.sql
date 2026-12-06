-- TEST ONLY: separate, immutable split association authority. No financial rows rewritten.
create table public.finance_v3_split_moves(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,split_id uuid not null,version bigint not null check(version between 2 and 99999999999999),debt_sequence bigint not null check(debt_sequence>=0),
 payload jsonb not null,created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id),unique(user_id,split_id,version),
 foreign key(user_id,split_id) references public.finance_v3_splits(user_id,id)
);
alter table public.finance_v3_split_moves enable row level security;
revoke all on public.finance_v3_split_moves from public,anon,authenticated;
grant select,insert(payload) on public.finance_v3_split_moves to authenticated;
create policy v3_split_move_read on public.finance_v3_split_moves for select to authenticated using((select auth.uid())=user_id);
create policy v3_split_move_insert on public.finance_v3_split_moves for insert to authenticated with check((select auth.uid())=user_id);
create function public.finance_v3_guard_split_move() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;s public.finance_v3_splits%rowtype;prior public.finance_v3_split_moves%rowtype;a public.finance_activities%rowtype;
 old_scope jsonb;expected bigint;current_version bigint;destination uuid;sid uuid;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or p->>'kind' is distinct from 'split.relink' or
 not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','splitId','expectedVersion','fromActivityId','activityId','activityVersion']) or
 coalesce(p->>'operationId','')!~uuid_regex or coalesce(p->>'splitId','')!~uuid_regex or octet_length(p::text)>4000 then raise exception 'Invalid split move owner or envelope' using errcode='42501';end if;
 -- Serialize against settlement insertion before resolving current association.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt:'||own::text,0));
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
 sid:=(p->>'splitId')::uuid;
 select * into s from public.finance_v3_splits where user_id=own and id=sid;
 if not found then raise exception 'Original split unavailable' using errcode='42501';end if;
 select * into prior from public.finance_v3_split_moves where user_id=own and split_id=sid order by version desc limit 1;
 if found then old_scope:=prior.payload->'activityId';current_version:=prior.version;
 else old_scope:=coalesce(s.payload->'activityId','null'::jsonb);current_version:=1;end if;
 expected:=public.finance_v3_minor(p->'expectedVersion');
 if expected is distinct from current_version or p->'fromActivityId' is distinct from old_scope or current_version>=99999999999999 then raise exception 'Split Activity revision conflict' using errcode='40001';end if;
 if p->'activityId' is not distinct from old_scope then raise exception 'Activity association is unchanged';end if;
 if p->'activityId'='null'::jsonb then
  if p->'activityVersion' is distinct from 'null'::jsonb then raise exception 'Unexpected Activity version';end if;
 else
  if coalesce(p->>'activityId','')!~uuid_regex then raise exception 'Invalid Activity destination';end if;
  destination:=(p->>'activityId')::uuid;
  select * into a from public.finance_activities where user_id=own and id=destination for share;
  if not found or a.version is distinct from public.finance_v3_minor(p->'activityVersion') then raise exception 'Destination Activity revision conflict' using errcode='40001';end if;
 end if;
 -- Historical allocations depend on their original scope. Reject any move
 -- after first allocation, even after reversal; never re-interpret that history.
 if exists(
  select 1 from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') x
  where e.user_id=own and (
   (split_part(x->>'debtKey',':',1)='split' and split_part(x->>'debtKey',':',2)=sid::text) or
   (split_part(x->>'debtKey',':',1)='refund' and exists(select 1 from public.finance_v3_refunds r where r.user_id=own and r.split_id=sid and r.id::text=split_part(x->>'debtKey',':',2))) or
   (split_part(x->>'debtKey',':',1)='fx-confirmation' and exists(select 1 from public.finance_v3_fx_confirmations f where f.user_id=own and f.split_id=sid and f.id::text=split_part(x->>'debtKey',':',2)))
  )
 ) then raise exception 'Split with settlement history cannot yet be moved';end if;
 new.id:=(p->>'operationId')::uuid;new.split_id:=sid;new.version:=current_version+1;
 select coalesce(max(e.sequence),0) into new.debt_sequence from public.finance_v3_debt_events e where e.user_id=own;
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_split_move() from public,anon,authenticated;
create trigger v3_split_move_validate before insert on public.finance_v3_split_moves for each row execute function public.finance_v3_guard_split_move();
create function public.finance_v3_relink_split(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid;saved public.finance_v3_split_moves%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Split move owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt:'||own::text,0));
 select * into saved from public.finance_v3_split_moves where user_id=own and id=op;
 if not found then insert into public.finance_v3_split_moves(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Split move operation conflict' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.id,'splitId',saved.split_id,'version',saved.version,'debtSequence',saved.debt_sequence,'payload',saved.payload);
end $$;
revoke all on function public.finance_v3_relink_split(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_relink_split(jsonb) to authenticated;
alter publication supabase_realtime add table public.finance_v3_split_moves;

create or replace function public.finance_v3_debt_origin(p_key text) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare own uuid:=auth.uid();parts text[]:=string_to_array(p_key,':');s public.finance_v3_splits%rowtype;r public.finance_v3_refunds%rowtype;debt jsonb;day date; e public.finance_v3_debt_events%rowtype; fc public.finance_v3_fx_confirmations%rowtype; excess_obj jsonb; opposite text; effective_scope jsonb;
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
 select m.payload->'activityId' into effective_scope from public.finance_v3_split_moves m where m.user_id=own and m.split_id=s.id order by m.version desc limit 1;
 if not found then effective_scope:=coalesce(s.payload->'activityId','null'::jsonb);end if;
 return jsonb_build_object('date',day,'activityId',effective_scope,'minor',debt->'minor');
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
 sm as (select id,to_jsonb(x) j from public.finance_v3_split_moves x where user_id=own limit 250001),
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
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'receipts',(select count(*) from rc),'settingsOperations',(select count(*) from so),'legacyOperations',(select count(*) from lo),'refunds',(select count(*) from rf),'fxConfirmations',(select count(*) from fc),'splitMoves',(select count(*) from sm),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

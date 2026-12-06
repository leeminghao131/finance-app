-- TEST ONLY. Private receipt bucket and owner-bound attachment metadata.
-- No financial mutations, no direct modifications to storage.objects.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('mh-finance-v3-test-receipts','mh-finance-v3-test-receipts',false,4194304,array['image/jpeg']);
create table public.finance_v3_receipts(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,
 source_type text not null check(source_type in ('record','split')),
 source_id text not null,
 object_path text not null unique,
 sha256 text not null check(sha256~'^[0-9a-f]{64}$'),
 size_bytes bigint not null check(size_bytes between 1 and 4194304),
 status text not null default 'pending' check(status in ('pending','ready','archived')),
 version bigint not null default 1 check(version between 1 and 99999999999999),
 created_at timestamptz not null default statement_timestamp(),
 updated_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id)
);
create index v3_receipts_source_idx on public.finance_v3_receipts(user_id,source_type,source_id);
alter table public.finance_v3_receipts enable row level security;
revoke all on public.finance_v3_receipts from public,anon,authenticated;
grant select on public.finance_v3_receipts to authenticated;
grant insert(id,source_type,source_id,sha256,size_bytes),update(status,version) on public.finance_v3_receipts to authenticated;
create policy v3_receipt_read on public.finance_v3_receipts for select to authenticated using((select auth.uid())=user_id);
create policy v3_receipt_insert on public.finance_v3_receipts for insert to authenticated with check((select auth.uid())=user_id);
create policy v3_receipt_update on public.finance_v3_receipts for update to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);

create function public.finance_v3_guard_receipt() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); object_meta jsonb;
begin
 if own is null or new.user_id is distinct from own then raise exception 'Receipt owner mismatch' using errcode='42501';end if;
 if tg_op='INSERT' then
  if new.id is null or new.status<>'pending' or new.version<>1 then raise exception 'Invalid receipt reservation';end if;
  if new.source_type='record' then
   if new.source_id!~'^[1-9][0-9]{0,18}$' or not exists(select 1 from public.records where user_id=own and id=new.source_id::bigint and deleted_at is null) then raise exception 'Receipt record unavailable' using errcode='42501';end if;
  elsif new.source_type='split' then
   if new.source_id!~'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or not exists(select 1 from public.finance_v3_splits where user_id=own and id=new.source_id::uuid) then raise exception 'Receipt split unavailable' using errcode='42501';end if;
  else raise exception 'Unsupported receipt source';end if;
  new.object_path:=own::text||'/'||new.id::text||'/receipt.jpg';
  new.created_at:=statement_timestamp();
 else
  if (new.user_id,new.id,new.source_type,new.source_id,new.object_path,new.sha256,new.size_bytes,new.created_at) is distinct from (old.user_id,old.id,old.source_type,old.source_id,old.object_path,old.sha256,old.size_bytes,old.created_at)
    or new.version<>old.version+1 then raise exception 'Receipt identity or version conflict' using errcode='40001';end if;
  if old.status='pending' and new.status='ready' then
   select metadata into object_meta from storage.objects where bucket_id='mh-finance-v3-test-receipts' and name=old.object_path and owner_id=own::text;
   if not found or coalesce(object_meta->>'size','')!~'^[0-9]+$' or (object_meta->>'size')::bigint<>old.size_bytes or object_meta->>'mimetype' is distinct from 'image/jpeg' then raise exception 'Receipt object missing or metadata mismatch';end if;
  elsif old.status in ('pending','ready') and new.status='archived' then null;
  else raise exception 'Invalid receipt transition';end if;
 end if;
 new.updated_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_receipt() from public,anon,authenticated;
create trigger finance_v3_receipt_validate before insert or update on public.finance_v3_receipts for each row execute function public.finance_v3_guard_receipt();

-- Only a previously reserved exact owner path may be uploaded. No UPDATE/upsert.
-- Existing objects are readable only by their owner with matching receipt metadata.
create policy v3_receipt_object_insert on storage.objects for insert to authenticated with check(
 bucket_id='mh-finance-v3-test-receipts' and owner_id=(select auth.uid())::text and exists(
 select 1 from public.finance_v3_receipts r where r.user_id=(select auth.uid()) and r.object_path=name and r.status='pending'));
create policy v3_receipt_object_read on storage.objects for select to authenticated using(
 bucket_id='mh-finance-v3-test-receipts' and owner_id=(select auth.uid())::text and exists(
 select 1 from public.finance_v3_receipts r where r.user_id=(select auth.uid()) and r.object_path=name));
create policy v3_receipt_object_delete on storage.objects for delete to authenticated using(
 bucket_id='mh-finance-v3-test-receipts' and owner_id=(select auth.uid())::text and exists(
 select 1 from public.finance_v3_receipts r where r.user_id=(select auth.uid()) and r.object_path=name and r.status='archived'));

create function public.finance_v3_reserve_receipt(p_expected_owner uuid,p_id uuid,p_source_type text,p_source_id text,p_sha256 text,p_size_bytes bigint) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();saved public.finance_v3_receipts%rowtype;
begin
 if own is null or p_expected_owner is distinct from own then raise exception 'Receipt owner mismatch' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-receipt:'||own::text||':'||p_id::text,0));
 select * into saved from public.finance_v3_receipts where user_id=own and id=p_id;
 if not found then
  insert into public.finance_v3_receipts(id,source_type,source_id,sha256,size_bytes) values(p_id,p_source_type,p_source_id,p_sha256,p_size_bytes) returning * into saved;
 end if;
 if (saved.source_type,saved.source_id,saved.sha256,saved.size_bytes) is distinct from (p_source_type,p_source_id,p_sha256,p_size_bytes) then raise exception 'Receipt reservation conflict' using errcode='23505';end if;
 return to_jsonb(saved);
end $$;
create function public.finance_v3_transition_receipt(p_expected_owner uuid,p_id uuid,p_expected_version bigint,p_status text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();saved public.finance_v3_receipts%rowtype;
begin
 if own is null or p_expected_owner is distinct from own then raise exception 'Receipt owner mismatch' using errcode='42501';end if;
 if p_status not in ('ready','archived') or p_status is null or p_expected_version is null or p_expected_version<1 then raise exception 'Invalid receipt transition';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-receipt:'||own::text||':'||p_id::text,0));
 select * into saved from public.finance_v3_receipts where user_id=own and id=p_id;
 if not found then raise exception 'Receipt not found' using errcode='42501';end if;
 if saved.status=p_status and saved.version=p_expected_version+1 then return to_jsonb(saved);end if;
 if saved.version<>p_expected_version then raise exception 'Receipt version conflict' using errcode='40001';end if;
 update public.finance_v3_receipts set status=p_status,version=version+1 where user_id=own and id=p_id and version=p_expected_version returning * into saved;
 if not found then raise exception 'Receipt version conflict' using errcode='40001';end if;
 return to_jsonb(saved);
end $$;
revoke all on function public.finance_v3_reserve_receipt(uuid,uuid,text,text,text,bigint),public.finance_v3_transition_receipt(uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function public.finance_v3_reserve_receipt(uuid,uuid,text,text,text,bigint),public.finance_v3_transition_receipt(uuid,uuid,bigint,text) to authenticated;
alter publication supabase_realtime add table public.finance_v3_receipts;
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
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'receipts',(select count(*) from rc),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

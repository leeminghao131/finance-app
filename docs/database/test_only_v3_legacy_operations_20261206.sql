-- TEST ONLY. Preserve original record bigint and transfer UUID identities.
-- No historical data rewrite. Explicit user intent, atomic CAS + immutable receipt.
create table public.finance_v3_legacy_operations(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,
 version bigint not null check(version between 1 and 99999999999999),
 payload jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id)
);
alter table public.finance_v3_legacy_operations enable row level security;
revoke all on public.finance_v3_legacy_operations from public,anon,authenticated;
grant select,insert(payload) on public.finance_v3_legacy_operations to authenticated;
create policy v3_legacy_read on public.finance_v3_legacy_operations for select to authenticated using((select auth.uid())=user_id);
create policy v3_legacy_insert on public.finance_v3_legacy_operations for insert to authenticated with check((select auth.uid())=user_id);
-- Canonical readback uses integer sen, original text and boolean deletion state.
create function public.finance_v3_record_state(r public.records) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('entityId',r.id::text,'version',r.version,'deleted',r.deleted_at is not null,
 'value',jsonb_build_object('type',r.type,'amountMinor',r.amount*100,'category',r.category,'method',r.method,'note',coalesce(r.note,''),'date',r.date),
 'fxCurrency',r.fx_currency)
$$;
create function public.finance_v3_transfer_state(t public.transfers) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('entityId',t.id::text,'version',t.version,'deleted',t.deleted_at is not null,
 'value',jsonb_build_object('amountMinor',t.amount*100,'fromMethod',t.from_method,'toMethod',t.to_method,'note',coalesce(t.note,''),'date',t.date::text),
 'fxCurrency',null)
$$;
revoke all on function public.finance_v3_record_state(public.records),public.finance_v3_transfer_state(public.transfers) from public,anon,authenticated;
grant execute on function public.finance_v3_record_state(public.records),public.finance_v3_transfer_state(public.transfers) to authenticated;
create function public.finance_v3_guard_legacy_operation() returns trigger
language plpgsql security invoker set search_path='' as $$
<<legacy_write>>
declare own uuid:=auth.uid();p jsonb:=new.payload;v jsonb;kind text;source text;act text;eid text;expected bigint;minor bigint;day date;typ text;
 cat text;method text;fmethod text;tmethod text;note text;aid uuid;av bigint;active_id uuid;activity_mode text;
 r public.records%rowtype;t public.transfers%rowtype;a public.finance_activities%rowtype;prior jsonb:=null;current_state jsonb;link_id uuid;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text
 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','entityId','expectedVersion','value','activityMode','activityId','activityVersion'])
 or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>15000
 then raise exception 'Invalid legacy owner or envelope' using errcode='42501';end if;
 kind:=p->>'kind';source:=split_part(kind,'.',1);act:=split_part(kind,'.',2);
 expected:=public.finance_v3_minor(p->'expectedVersion');eid:=p->>'entityId';v:=p->'value';
 if kind is null or kind not in ('record.create','record.edit','record.trash','record.restore','transfer.create','transfer.edit','transfer.trash','transfer.restore') or expected is null or expected>=99999999999999 then raise exception 'Invalid legacy operation';end if;
 if act='create' then
  if expected<>0 or p->'entityId' is distinct from 'null'::jsonb then raise exception 'New entity requires zero revision';end if;
 else
  if expected<1 or jsonb_typeof(p->'entityId') is distinct from 'string' or (source='record' and (eid!~'^[1-9][0-9]{0,18}$' or eid::numeric>9223372036854775807)) or (source='transfer' and eid!~uuid_regex) then raise exception 'Invalid original entity ID or revision';end if;
 end if;
 if act in ('create','edit') then
  if source='record' then
   if not public.finance_v3_exact_keys(v,array['type','amountMinor','category','method','note','date']) then raise exception 'Invalid record fields';end if;
   typ:=v->>'type';cat:=v->>'category';method:=v->>'method';
   if coalesce(typ,'') not in ('income','expense') or jsonb_typeof(v->'category') is distinct from 'string' or char_length(cat) not between 1 and 100 or cat<>btrim(cat) or cat~'[[:cntrl:]]' or jsonb_typeof(v->'method') is distinct from 'string' or char_length(method) not between 1 and 100 or method<>btrim(method) or method~'[[:cntrl:]]' then raise exception 'Invalid record type/category/method';end if;
  else
   if not public.finance_v3_exact_keys(v,array['amountMinor','fromMethod','toMethod','note','date']) then raise exception 'Invalid transfer fields';end if;
   fmethod:=v->>'fromMethod';tmethod:=v->>'toMethod';
   if jsonb_typeof(v->'fromMethod') is distinct from 'string' or jsonb_typeof(v->'toMethod') is distinct from 'string' or char_length(fmethod) not between 1 and 100 or char_length(tmethod) not between 1 and 100 or fmethod<>btrim(fmethod) or tmethod<>btrim(tmethod) or fmethod~'[[:cntrl:]]' or tmethod~'[[:cntrl:]]' then raise exception 'Invalid transfer accounts';end if;
   if (case when upper(fmethod) in ('BANK','BANK IN','ONLINE BANK IN','DEBIT CARD') then 'BANK' when upper(fmethod) in ('CASH','TNG','GRAB PAY') then upper(fmethod) else fmethod end)=(case when upper(tmethod) in ('BANK','BANK IN','ONLINE BANK IN','DEBIT CARD') then 'BANK' when upper(tmethod) in ('CASH','TNG','GRAB PAY') then upper(tmethod) else tmethod end) then raise exception 'Transfer requires different accounts';end if;
  end if;
  minor:=public.finance_v3_minor(v->'amountMinor');note:=v->>'note';
  if minor is null or minor<1 or jsonb_typeof(v->'note') is distinct from 'string' or char_length(note)>1000 or jsonb_typeof(v->'date') is distinct from 'string' or coalesce(v->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid amount, note or date';end if;
  day:=(v->>'date')::date;
  if to_char(day,'YYYY-MM-DD')<>v->>'date' then raise exception 'Invalid date';end if;
 elsif v is distinct from 'null'::jsonb then raise exception 'Unexpected mutation fields';end if;
 -- Lock in the same order for replay and insert; Activity creation/linking is atomic.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-legacy:'||own::text,0));
 if kind='record.create' and typ='expense' then
  perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
  activity_mode:=p->>'activityMode';
  if coalesce(activity_mode,'') not in ('auto','exclude','explicit') then raise exception 'Choose Activity association';end if;
  if p->'activityId'='null'::jsonb then
   if p->'activityVersion' is distinct from 'null'::jsonb or activity_mode='explicit' then raise exception 'Invalid null Activity';end if;
  else
   if coalesce(p->>'activityId','')!~uuid_regex or activity_mode='exclude' then raise exception 'Invalid Activity ID';end if;
   aid:=(p->>'activityId')::uuid;av:=public.finance_v3_minor(p->'activityVersion');
   select * into a from public.finance_activities where user_id=own and id=aid for share;
   if not found or av is null or a.version<>av then raise exception 'Activity version conflict' using errcode='40001';end if;
  end if;
  select id into active_id from public.finance_activities where user_id=own and status='active';
  if activity_mode='auto' and aid is distinct from active_id then raise exception 'Active Activity changed' using errcode='40001';end if;
 else
  if p->'activityMode' is distinct from 'null'::jsonb or p->'activityId' is distinct from 'null'::jsonb or p->'activityVersion' is distinct from 'null'::jsonb then raise exception 'Unexpected Activity fields';end if;
 end if;
 if source='record' then
  if act='create' then
   insert into public.records(user_id,type,amount,category,method,note,date,client_request_id) values(own,typ,minor::numeric/100,cat,method,note,day::text,(p->>'operationId')::uuid) returning * into r;
   if aid is not null then
    insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,r.id) returning id into link_id;
   end if;
  else
   select * into r from public.records where user_id=own and id=eid::bigint for update;
   if not found or r.version<>expected then raise exception 'Record revision conflict' using errcode='40001';end if;
   prior:=public.finance_v3_record_state(r);
   if act='edit' then
    -- Reference FX metadata is preserved; editing converted amounts/rates is a separate gate.
    if r.deleted_at is not null or r.fx_currency is not null or r.type<>typ then raise exception 'Record cannot be edited by this MYR editor';end if;
    update public.records set amount=minor::numeric/100,category=cat,method=method,note=legacy_write.note,date=day::text where user_id=own and id=r.id and version=expected returning * into r;
   elsif act='trash' and r.deleted_at is null then
    update public.records set deleted_at=statement_timestamp() where user_id=own and id=r.id and version=expected returning * into r;
   elsif act='restore' and r.deleted_at is not null then
    update public.records set deleted_at=null where user_id=own and id=r.id and version=expected returning * into r;
   else raise exception 'Record deletion state conflict' using errcode='40001';end if;
  end if;
  current_state:=public.finance_v3_record_state(r);
 else
  if act='create' then
   insert into public.transfers(user_id,from_method,to_method,amount,note,date,client_request_id) values(own,fmethod,tmethod,minor::numeric/100,note,day,(p->>'operationId')::uuid) returning * into t;
  else
   select * into t from public.transfers where user_id=own and id=eid::uuid for update;
   if not found or t.version<>expected then raise exception 'Transfer revision conflict' using errcode='40001';end if;
   prior:=public.finance_v3_transfer_state(t);
   if act='edit' and t.deleted_at is null then
    update public.transfers set from_method=fmethod,to_method=tmethod,amount=minor::numeric/100,note=legacy_write.note,date=day where user_id=own and id=t.id and version=expected returning * into t;
   elsif act='trash' and t.deleted_at is null then
    update public.transfers set deleted_at=statement_timestamp() where user_id=own and id=t.id and version=expected returning * into t;
   elsif act='restore' and t.deleted_at is not null then
    update public.transfers set deleted_at=null where user_id=own and id=t.id and version=expected returning * into t;
   else raise exception 'Transfer state conflict' using errcode='40001';end if;
  end if;
  current_state:=public.finance_v3_transfer_state(t);
 end if;
 if (current_state->>'version')::bigint is distinct from expected+1 or (act in ('create','edit') and current_state->'value' is distinct from v) then raise exception 'Legacy write verification failed' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=expected+1;
 new.result:=jsonb_build_object('before',prior,'after',current_state,'activityId',aid,'linkId',link_id);
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_legacy_operation() from public,anon,authenticated;
create trigger v3_legacy_validate before insert on public.finance_v3_legacy_operations for each row execute function public.finance_v3_guard_legacy_operation();
create function public.finance_v3_apply_legacy_operation(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid;saved public.finance_v3_legacy_operations%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Legacy owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-legacy:'||own::text,0));
 select * into saved from public.finance_v3_legacy_operations where user_id=own and id=op;
 if not found then insert into public.finance_v3_legacy_operations(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Legacy operation ID reused' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.id,'payload',saved.payload,'result',saved.result);
end $$;
revoke all on function public.finance_v3_apply_legacy_operation(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_apply_legacy_operation(jsonb) to authenticated;
alter publication supabase_realtime add table public.finance_v3_legacy_operations;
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
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'receipts',(select count(*) from rc),'settingsOperations',(select count(*) from so),'legacyOperations',(select count(*) from lo),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

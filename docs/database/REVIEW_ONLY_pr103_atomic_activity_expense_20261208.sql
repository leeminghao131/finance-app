-- REVIEW ONLY, independent TEST. Requires PR103 split safety functions.
-- Atomic creation of a new ordinary Expense and its original Activity link.
-- No change to existing CRUD, records, RLS, or existing links.
begin;
create function public.finance_activity_create_expense_atomic(p_id uuid,p_activity uuid,p_activity_version bigint,p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $f$
declare own uuid:=auth.uid(); draft public.records%rowtype; saved public.records%rowtype; a public.finance_activities%rowtype; link public.finance_activity_links%rowtype;
begin
 if own is null or p_id is null or p_activity is null or p_activity_version is null or p_activity_version<1 or p_payload->>'user_id' is distinct from own::text then raise exception 'Invalid owner or request' using errcode='42501';end if;
 if jsonb_typeof(p_payload) is distinct from 'object' or not (p_payload ?& array['user_id','type','amount','category','method','note','date'])
 or exists(select 1 from jsonb_object_keys(p_payload) k where k<>all(array['user_id','type','amount','category','method','note','date','fx_currency','fx_amount','fx_rate','fx_rate_date','fx_provider']))
 or p_payload->>'type' is distinct from 'expense' or jsonb_typeof(p_payload->'amount') is distinct from 'number'
 or jsonb_typeof(p_payload->'category') is distinct from 'string' or jsonb_typeof(p_payload->'method') is distinct from 'string'
 or jsonb_typeof(p_payload->'note') is distinct from 'string' or jsonb_typeof(p_payload->'date') is distinct from 'string'
 or coalesce(p_payload->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid expense fields';end if;
 draft:=jsonb_populate_record(null::public.records,p_payload);
 if draft.amount is distinct from (p_payload->>'amount')::numeric or draft.amount<=0 or draft.amount<>round(draft.amount,2)
 or to_char(draft.date::date,'YYYY-MM-DD')<>draft.date or draft.category<>btrim(draft.category) or draft.method<>btrim(draft.method)
 or draft.fx_amount is distinct from (p_payload->>'fx_amount')::numeric or draft.fx_rate is distinct from (p_payload->>'fx_rate')::numeric then raise exception 'Invalid amount, date or FX precision';end if;
 perform public.finance_split_request_lock(own,p_id);
 -- Recover only the original, matching record AND its still-active association.
 select * into saved from public.records where user_id=own and client_request_id=p_id;
 if not found then
  if exists(select 1 from public.finance_split_cancelled_requests where user_id=own and request_id=p_id) then raise exception 'Expense request cancelled';end if;
  select * into a from public.finance_activities where user_id=own and id=p_activity for share;
  if not found or a.status<>'active' or a.deleted_at is not null or a.version<>p_activity_version then raise exception 'Activity changed; reopen and review' using errcode='40001';end if;
  insert into public.records(user_id,type,amount,category,method,note,date,client_request_id,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider)
  values(own,'expense',draft.amount,draft.category,draft.method,draft.note,draft.date,p_id,draft.fx_currency,draft.fx_amount,draft.fx_rate,draft.fx_rate_date,draft.fx_provider) returning * into saved;
  insert into public.finance_activity_links(user_id,record_id,activity_id) values(own,saved.id,p_activity) returning * into link;
 else
  select * into link from public.finance_activity_links where user_id=own and record_id=saved.id;
 end if;
 if saved.deleted_at is not null or saved.type is distinct from draft.type or saved.amount is distinct from draft.amount or saved.category is distinct from draft.category or saved.method is distinct from draft.method
 or coalesce(saved.note,'') is distinct from coalesce(draft.note,'') or saved.date is distinct from draft.date
 or saved.fx_currency is distinct from draft.fx_currency or saved.fx_amount is distinct from draft.fx_amount or saved.fx_rate is distinct from draft.fx_rate
 or saved.fx_rate_date is distinct from draft.fx_rate_date or saved.fx_provider is distinct from draft.fx_provider
 or link.id is null or link.activity_id is distinct from p_activity or link.removed_at is not null then raise exception 'Original expense or association differs; review existing history' using errcode='23505';end if;
 return jsonb_build_object('record',to_jsonb(saved),'link',to_jsonb(link));
end $f$;
revoke all on function public.finance_activity_create_expense_atomic(uuid,uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.finance_activity_create_expense_atomic(uuid,uuid,bigint,jsonb) to authenticated;
create function public.finance_activity_resolve_expense_request(p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $f$
declare own uuid:=auth.uid(); saved public.records%rowtype; link public.finance_activity_links%rowtype;
begin
 perform public.finance_split_request_lock(own,p_id);
 select * into saved from public.records where user_id=own and client_request_id=p_id;
 if found then
  select * into link from public.finance_activity_links where user_id=own and record_id=saved.id;
  return jsonb_build_object('status','committed','id',p_id,'record',to_jsonb(saved),'link',to_jsonb(link));
 end if;
 insert into public.finance_split_cancelled_requests(request_id) values(p_id) on conflict do nothing;
 return jsonb_build_object('status','cancelled','id',p_id);
end $f$;
revoke all on function public.finance_activity_resolve_expense_request(uuid) from public,anon,authenticated;
grant execute on function public.finance_activity_resolve_expense_request(uuid) to authenticated;
create function public.finance_activity_atomic_capability(p_owner uuid) returns boolean
language sql stable security invoker set search_path='' as $f$
 select auth.uid() is not null and auth.uid()=p_owner
$f$;
revoke all on function public.finance_activity_atomic_capability(uuid) from public,anon,authenticated;
grant execute on function public.finance_activity_atomic_capability(uuid) to authenticated;
commit;

-- REVIEW ONLY: independent TEST. No real data, no permanent apply.
begin;
do $guard$ begin
 if md5((select prosrc from pg_proc where oid='public.finance_activity_split_guard()'::regprocedure)) is distinct from '7338eade268e19288ea0b057bcdfc251'
 or md5((select prosrc from pg_proc where oid='public.finance_activity_split_save(uuid,text,jsonb)'::regprocedure)) is distinct from 'b47e7adfdae63d50c91ae1fe59f3aa2c' then raise exception 'Baseline changed';end if;
end $guard$;
create function public.finance_split_comparable(k text,p jsonb) returns jsonb
language sql immutable security invoker set search_path='' as $f$
 select case when k='expense' then (p-'mode'-'shares'-'percentBps'-'actualCashMinor')||jsonb_build_object('shares',(select jsonb_agg(x order by x->>'id') from jsonb_array_elements(p->'shares') x)) else p end
$f$;
create function public.finance_split_duplicate_state(a uuid,k text,p jsonb) returns jsonb
language sql stable security invoker set search_path='' as $f$
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'version',e.effective_version) order by e.id),'[]'::jsonb)
 from public.finance_activity_split_effective e
 where e.user_id=auth.uid() and e.activity_id=a and e.kind=k and not e.voided
 and public.finance_split_comparable(k,e.payload)=public.finance_split_comparable(k,p)
$f$;
create function public.finance_split_assert_duplicate_context(own uuid,a uuid,rid uuid,k text,p jsonb) returns void
language plpgsql security invoker set search_path='' as $f$
declare matches jsonb; context jsonb;
begin
 if own is distinct from auth.uid() then raise exception 'Owner mismatch' using errcode='42501';end if;
 if current_setting('transaction_isolation') <> 'read committed' then raise exception 'Use read committed for split insert' using errcode='40001';end if;
 matches:=public.finance_split_duplicate_state(a,k,p);
 if matches='[]'::jsonb then return;end if;
 context:=nullif(current_setting('mh.split_duplicate_context',true),'')::jsonb;
 if context is distinct from jsonb_build_object('owner',own,'activity',a,'request',rid,'kind',k,'payload',p,'matches',matches) then
  raise exception 'Possible duplicate split or repayment; confirm current matching entries' using errcode='P0001',detail=matches::text;
 end if;
end $f$;
create function public.finance_split_validate_payment_correction(own uuid,a uuid,p jsonb) returns void
language plpgsql security invoker set search_path='' as $f$
declare party_id text; d date; method text;
begin
 if own is distinct from auth.uid() or p->>'activityId' is distinct from a::text then raise exception 'Owner or Activity mismatch' using errcode='42501';end if;
 if jsonb_typeof(p) is distinct from 'object' or not(p ?& array['activityId','date','from','to','minor','method']) or (select count(*) from jsonb_object_keys(p))<>6
 or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 or p->>'from' is null or p->>'to' is null or p->>'from'=p->>'to' then raise exception 'Invalid repayment correction';end if;
 d:=(p->>'date')::date;
 if to_char(d,'YYYY-MM-DD')<>p->>'date' or d>(now() at time zone 'Asia/Kuala_Lumpur')::date or public.finance_activity_split_minor(p->'minor')=0 then raise exception 'Invalid correction date or amount';end if;
 foreach party_id in array array[p->>'from',p->>'to'] loop
  if not exists(select 1 from public.finance_activity_split_entries e
   cross join lateral jsonb_array_elements(case when e.kind='expense' then e.payload->'shares' when e.kind='correction' then e.payload->'replacement'->'shares' else null end) sh
   where e.user_id=own and e.activity_id=a and sh->>'id'=party_id) then raise exception 'Unknown historical repayment participant';end if;
 end loop;
 method:=p->>'method';
 if p->>'from'='self' or p->>'to'='self' then
  if jsonb_typeof(p->'method') is distinct from 'string' or length(btrim(method)) not between 1 and 120 or method<>btrim(method) or method~'[[:cntrl:]]' then raise exception 'Actual repayment account required';end if;
 elsif p->'method' is distinct from 'null'::jsonb then raise exception 'Friend-only settlement must not change my cash';end if;
end $f$;
revoke all on function public.finance_split_validate_payment_correction(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.finance_split_validate_payment_correction(uuid,uuid,jsonb) to authenticated;

-- Tombstones contain only owner and request ID. No financial data or deletes.
create table public.finance_split_cancelled_requests(
 user_id uuid not null default auth.uid() references auth.users(id),
 request_id uuid not null,
 cancelled_at timestamptz not null default now(),
 primary key(user_id,request_id)
);
alter table public.finance_split_cancelled_requests enable row level security;
revoke all on public.finance_split_cancelled_requests from public,anon,authenticated;
grant select,insert on public.finance_split_cancelled_requests to authenticated;
create policy split_cancel_read on public.finance_split_cancelled_requests for select to authenticated using ((select auth.uid())=user_id);
create policy split_cancel_insert on public.finance_split_cancelled_requests for insert to authenticated with check ((select auth.uid())=user_id);
create function public.finance_split_request_lock(own uuid,rid uuid) returns void
language plpgsql security invoker set search_path='' as $f$
begin
 if own is null or own is distinct from auth.uid() or rid is null then raise exception 'Invalid request owner' using errcode='42501';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'Use read committed' using errcode='40001';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-split-request:'||own::text||':'||rid::text,0));
end $f$;
create function public.finance_split_cancel_guard() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
 perform public.finance_split_request_lock(new.user_id,new.request_id);
 if exists(select 1 from public.finance_activity_split_entries where user_id=new.user_id and id=new.request_id) then raise exception 'Split request already committed';end if;
 return new;
end $f$;
create trigger split_cancel_guard before insert on public.finance_split_cancelled_requests for each row execute function public.finance_split_cancel_guard();
create function public.finance_split_cancel_request(p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $f$
declare own uuid:=auth.uid(); saved public.finance_activity_split_entries%rowtype;
begin
 perform public.finance_split_request_lock(own,p_id);
 select * into saved from public.finance_activity_split_entries where user_id=own and id=p_id;
 if found then return jsonb_build_object('status','committed','id',p_id,'receipt',to_jsonb(saved));end if;
 insert into public.finance_split_cancelled_requests(request_id) values(p_id) on conflict do nothing;
 return jsonb_build_object('status','cancelled','id',p_id);
end $f$;
revoke all on function public.finance_split_request_lock(uuid,uuid),public.finance_split_cancel_guard(),public.finance_split_cancel_request(uuid) from public,anon,authenticated;
grant execute on function public.finance_split_request_lock(uuid,uuid),public.finance_split_cancel_request(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.finance_activity_split_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare own uuid:=auth.uid();p jsonb:=new.payload; a public.finance_activities%rowtype;
 d date; s jsonb; sid text; name text; ids text[]:='{}'; names text[]:='{}';
 total bigint; original bigint; digits integer; f bigint; m bigint; self_minor bigint;
 sum_f numeric:=0;sum_m numeric:=0;rate numeric; payer text; method text; old_name text; old_id text;
 debtor numeric; creditor numeric; actual bigint; target public.finance_activity_split_effective%rowtype; latest_payment date; edit_action text;
begin
 if own is null or new.user_id is distinct from own or p->>'activityId' is distinct from new.activity_id::text then raise exception 'Split owner or Activity mismatch' using errcode='42501';end if;
 if octet_length(p::text)>50000 then raise exception 'Split payload too large';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-activity-split:'||own::text||':'||new.activity_id::text,0));
 perform public.finance_split_request_lock(own,new.id);
 if exists(select 1 from public.finance_split_cancelled_requests where user_id=own and request_id=new.id) then raise exception 'Split request cancelled' using errcode='P0001';end if;
 select * into a from public.finance_activities where id=new.activity_id and user_id=own for share;
 if not found then raise exception 'Activity not found for this owner' using errcode='42501';end if;
 if coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid split date';end if;
 d:=(p->>'date')::date;
 if d>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Cannot record future payment';end if;
 if new.kind='correction' then
  if not(p ?& array['activityId','date','targetId','expectedVersion','action','replacement']) or (select count(*) from jsonb_object_keys(p))<>6 or coalesce(p->>'action','') not in ('edit','void','restore') or d<>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid correction';end if;
  edit_action:=p->>'action';
  select * into target from public.finance_activity_split_effective where id=(p->>'targetId')::uuid and user_id=own and activity_id=new.activity_id and kind in ('expense','settlement');
  if not found then raise exception 'Split correction target not found' using errcode='42501';end if;
  if public.finance_activity_split_minor(p->'expectedVersion')<>target.effective_version then raise exception 'Split changed; reopen and review' using errcode='40001';end if;
  if (edit_action='restore') is distinct from target.voided then raise exception 'Invalid correction state';end if;
  select max((e.payload->>'date')::date) into latest_payment from public.finance_activity_split_entries e where e.user_id=own and e.activity_id=new.activity_id and e.kind='settlement';
  if edit_action in ('void','restore') then
   if p->'replacement' is distinct from 'null'::jsonb then raise exception 'Unexpected replacement';end if;
   return new;
  end if;
  p:=p->'replacement';
  if target.kind='settlement' then
   perform public.finance_split_validate_payment_correction(own,new.activity_id,p);
   return new;
  end if;
  if jsonb_typeof(p) is distinct from 'object' or p->>'activityId' is distinct from new.activity_id::text or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid replacement';end if;
  d:=(p->>'date')::date;
  if d>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Replacement date is in future';end if;
  if p->>'currency' is distinct from target.payload->>'currency' or (p->>'currency'<>'MYR' and (p->>'date' is distinct from target.payload->>'date' or p->'rate' is distinct from target.payload->'rate' or p->'rateDate' is distinct from target.payload->'rateDate' or p->'rateSource' is distinct from target.payload->'rateSource')) then raise exception 'Original currency and historical FX quote must be retained';end if;
 end if;
 method:=p->>'method';
 if new.kind='expense' or edit_action='edit' then
  if new.kind='expense' and a.status<>'active' then raise exception 'Activity must be active';end if;
  if not (p ?& array['activityId','date','currency','foreignDigits','foreignMinor','totalMinor','rate','rateDate','rateSource','category','note','payerId','method','mode','shares','personalMinor','cashMinor'])
    or (select count(*) from jsonb_object_keys(p))<>17+(case when p ? 'percentBps' then 1 else 0 end)+(case when p ? 'actualCashMinor' then 1 else 0 end)
    or coalesce(p->>'mode','') not in ('equal','amount','percent','ratio')
    or jsonb_typeof(p->'category') is distinct from 'string' or length(btrim(p->>'category')) not between 1 and 100
    or p->>'category'<>btrim(p->>'category') or jsonb_typeof(p->'note') is distinct from 'string' or length(p->>'note')>1000
    or coalesce(p->>'currency','')!~'^[A-Z]{3}$'
    or jsonb_typeof(p->'shares') is distinct from 'array' or jsonb_array_length(p->'shares') not between 2 and 30
    then raise exception 'Invalid split fields';end if;
  total:=public.finance_activity_split_minor(p->'totalMinor');original:=public.finance_activity_split_minor(p->'foreignMinor');
  digits:=public.finance_activity_split_minor(p->'foreignDigits');
  if total=0 or original=0 or digits not between 0 and 4 then raise exception 'Invalid bill amount';end if;
  if p->>'currency'='MYR' then
   if digits<>2 or total<>original or p->'rate'<>'null'::jsonb or p->'rateDate'<>'null'::jsonb or p->'rateSource'<>'null'::jsonb then raise exception 'Invalid MYR split';end if;
  else
   if jsonb_typeof(p->'rate') is distinct from 'string' or coalesce(p->>'rate','')!~'^[0-9]+([.][0-9]{1,12})?$' or coalesce(p->>'rateSource','')<>'frankfurter-v2' or coalesce(p->>'rateDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid reference FX';end if;
   rate:=(p->>'rate')::numeric;
   if rate<=0 or rate>1000000000 or (p->>'rateDate')::date>d or d-(p->>'rateDate')::date>7 or round(original::numeric*rate*100/power(10::numeric,digits))<>total then raise exception 'FX conversion mismatch';end if;
  end if;
  payer:=p->>'payerId';
  for s in select x from jsonb_array_elements(p->'shares') x loop
   if jsonb_typeof(s) is distinct from 'object' or not(s ?& array['id','name','foreignMinor','myrMinor']) or (select count(*) from jsonb_object_keys(s))<>4 then raise exception 'Invalid split share';end if;
   sid:=s->>'id';name:=s->>'name';
   if sid is null or (sid<>'self' and sid!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') or jsonb_typeof(s->'name') is distinct from 'string' or length(name) not between 1 and 80 or name<>btrim(name) or name~'[[:cntrl:]]' or sid=any(ids) or lower(name)=any(names) then raise exception 'Invalid or duplicate participant';end if;
   if (sid='self' and name<>'Me') or (sid<>'self' and lower(name) in ('me','self','我')) then raise exception 'Invalid participant name';end if;
   if exists(select 1 from public.finance_activity_split_entries e cross join lateral jsonb_array_elements(case when e.kind='expense' then e.payload->'shares' when e.kind='correction' then e.payload->'replacement'->'shares' else null end) sh where e.user_id=own and e.activity_id=new.activity_id and e.kind in ('expense','correction') and ((sh->>'id'=sid and sh->>'name'<>name) or (lower(sh->>'name')=lower(name) and sh->>'id'<>sid))) then raise exception 'Participant identity changed; refresh';end if;
   f:=public.finance_activity_split_minor(s->'foreignMinor');m:=public.finance_activity_split_minor(s->'myrMinor');sum_f:=sum_f+f;sum_m:=sum_m+m;
   if sid='self' then self_minor:=m;end if;
   ids:=array_append(ids,sid);names:=array_append(names,lower(name));
  end loop;
  if self_minor is null or payer is null or not(payer=any(ids)) or sum_f<>original or sum_m<>total or public.finance_activity_split_minor(p->'personalMinor')<>self_minor or public.finance_activity_split_minor(p->'cashMinor')<>(case when payer='self' then total else 0 end) then raise exception 'Split shares or cash do not reconcile';end if;
  if exists(
   with raw as (select x,ord, floor(total::numeric*(x->>'foreignMinor')::numeric/original) base,mod(total::numeric*(x->>'foreignMinor')::numeric,original) remainder from jsonb_array_elements(p->'shares') with ordinality v(x,ord)),
   ranked as (select *,row_number() over(order by remainder desc,ord) rn,total-sum(base) over() leftover from raw)
   select 1 from ranked where (x->>'myrMinor')::numeric<>base+case when rn<=leftover then 1 else 0 end
  ) then raise exception 'MYR share rounding mismatch';end if;
  -- Reference shares and debt stay locked. A confirmed bank debit is a
  -- separate cash amount on the original bill, not an Income or repayment.
  if p ? 'actualCashMinor' then
   if p->>'currency'='MYR' or payer<>'self' or new.kind<>'correction' or public.finance_activity_split_minor(p->'actualCashMinor')=0 then raise exception 'Invalid actual FX debit';end if;
  end if;
  if p ? 'percentBps' then
   if p->>'mode'<>'percent' or jsonb_typeof(p->'percentBps') is distinct from 'object' or (select count(*) from jsonb_object_keys(p->'percentBps'))<>cardinality(ids)
    or exists(select 1 from unnest(ids) i where not ((p->'percentBps') ? i)) then raise exception 'Invalid percent evidence';end if;
   if (select sum(public.finance_activity_split_minor(value)) from jsonb_each(p->'percentBps'))<>10000 then raise exception 'Percent evidence must total 10000 basis points';end if;
   if exists(
    with raw as (select x,ord,floor(original::numeric*public.finance_activity_split_minor((p->'percentBps')->(x->>'id'))/10000) base,
      mod(original::numeric*public.finance_activity_split_minor((p->'percentBps')->(x->>'id')),10000) remainder
      from jsonb_array_elements(p->'shares') with ordinality v(x,ord)),
    ranked as (select *,row_number() over(order by remainder desc,ord) rn,original-sum(base) over() leftover from raw)
    select 1 from ranked where (x->>'foreignMinor')::numeric<>base+case when rn<=leftover then 1 else 0 end
   ) then raise exception 'Percent share rounding mismatch';end if;
  end if;
  if (payer='self' and (jsonb_typeof(p->'method') is distinct from 'string' or length(btrim(method)) not between 1 and 120 or method<>btrim(method))) or (payer<>'self' and p->'method' is distinct from 'null'::jsonb) then raise exception 'Invalid actual payment account';end if;
 elsif new.kind='settlement' then
  if not(p ?& array['activityId','date','from','to','minor','method']) or (select count(*) from jsonb_object_keys(p))<>6 or p->>'from' is null or p->>'to' is null or p->>'from'=p->>'to' then raise exception 'Invalid settlement';end if;
  actual:=public.finance_activity_split_minor(p->'minor');
  if actual=0 then raise exception 'Settlement must be positive';end if;
  if (p->>'from'='self' or p->>'to'='self') then
   if jsonb_typeof(p->'method') is distinct from 'string' or length(btrim(method)) not between 1 and 120 or method<>btrim(method) then raise exception 'Actual settlement account required';end if;
  elsif p->'method' is distinct from 'null'::jsonb then raise exception 'Friend-only settlement must not change my cash';end if;
  -- Net group debt as of the payment date. Same-Activity lock serializes concurrent payments.
  with entries as (select kind,payload from public.finance_activity_split_effective where user_id=own and activity_id=new.activity_id and not voided and (payload->>'date')::date<=d),
  movements as (
   select payload->>'payerId' person,(payload->>'totalMinor')::numeric delta from entries where kind='expense'
   union all select sh->>'id',-(sh->>'myrMinor')::numeric from entries cross join lateral jsonb_array_elements(payload->'shares') sh where kind='expense'
   union all select payload->>'from',(payload->>'minor')::numeric from entries where kind='settlement'
   union all select payload->>'to',-(payload->>'minor')::numeric from entries where kind='settlement')
  select coalesce(sum(delta) filter(where person=p->>'from'),0),coalesce(sum(delta) filter(where person=p->>'to'),0) into debtor,creditor from movements;
  if debtor>=0 or creditor<=0 or actual>least(-debtor,creditor) then raise exception 'Settlement exceeds current net debt';end if;
 end if;
 if new.kind in ('expense','settlement') then
  perform public.finance_split_assert_duplicate_context(own,new.activity_id,new.id,new.kind,new.payload);
 end if;
 return new;
end $function$;

create function public.finance_activity_split_save_confirmed(p_id uuid,p_kind text,p_payload jsonb,p_matches jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $f$
declare own uuid:=auth.uid(); a uuid; result jsonb;
begin
 if own is null or p_id is null or p_kind not in ('expense','settlement') or jsonb_typeof(p_matches) is distinct from 'array' then raise exception 'Invalid confirmation' using errcode='42501';end if;
 a:=(p_payload->>'activityId')::uuid;
 if a is null then raise exception 'Activity ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-activity-split:'||own::text||':'||a::text,0));
 perform set_config('mh.split_duplicate_context',jsonb_build_object('owner',own,'activity',a,'request',p_id,'kind',p_kind,'payload',p_payload,'matches',p_matches)::text,true);
 result:=public.finance_activity_split_save(p_id,p_kind,p_payload);
 perform set_config('mh.split_duplicate_context','',true);
 return result;
end $f$;
revoke all on function public.finance_split_comparable(text,jsonb),public.finance_split_duplicate_state(uuid,text,jsonb),public.finance_split_assert_duplicate_context(uuid,uuid,uuid,text,jsonb),public.finance_activity_split_save_confirmed(uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.finance_split_comparable(text,jsonb),public.finance_split_duplicate_state(uuid,text,jsonb),public.finance_split_assert_duplicate_context(uuid,uuid,uuid,text,jsonb),public.finance_activity_split_save_confirmed(uuid,text,jsonb,jsonb) to authenticated;
create function public.finance_split_safety_capability(p_owner uuid) returns boolean
language sql stable security invoker set search_path='' as $f$
 select auth.uid() is not null and auth.uid()=p_owner
$f$;
revoke all on function public.finance_split_safety_capability(uuid) from public,anon,authenticated;
grant execute on function public.finance_split_safety_capability(uuid) to authenticated;
commit;

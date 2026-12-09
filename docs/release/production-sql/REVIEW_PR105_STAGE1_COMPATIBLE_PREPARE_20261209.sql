-- PR105 production STAGE 1 candidate, reviewed exact sources; NO live execution by this file.
-- Execute as ONE atomic migration only after verified current encrypted backup and owner approval.
-- No historical data writes. Old PR98 remains allowed; stage 2 is deliberately NOT included.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='90s';
DO $before$ DECLARE t text; v jsonb; fingerprint jsonb:='{}'; policies text; actual text[]; BEGIN
 SELECT array_agg(c.relname::text ORDER BY c.relname::text) INTO actual FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p');
 IF actual IS DISTINCT FROM ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[] THEN RAISE EXCEPTION 'Unexpected nine-table baseline'; END IF;
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity) THEN RAISE EXCEPTION 'Existing RLS not enabled'; END IF;
 IF EXISTS(SELECT 1 FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) cfg WHERE cfg LIKE 'pgrst.db_pre_request=%') THEN RAISE EXCEPTION 'Existing pre-request hook'; END IF;
 FOREACH t IN ARRAY ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[] LOOP EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE',t); END LOOP;
 IF EXISTS(SELECT 1 FROM public.finance_activity_links l LEFT JOIN public.finance_activities a ON a.id=l.activity_id LEFT JOIN public.records r ON r.id=l.record_id WHERE a.id IS NULL OR r.id IS NULL OR l.user_id IS DISTINCT FROM a.user_id OR l.user_id IS DISTINCT FROM r.user_id) THEN RAISE EXCEPTION 'Legacy Activity link integrity mismatch'; END IF;
 FOREACH t IN ARRAY ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[] LOOP
 EXECUTE format('SELECT jsonb_build_array(count(*),encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(x)%s ORDER BY to_jsonb(x)%s),''[]''::jsonb)::text,''UTF8'')),''hex'')) FROM public.%I x',CASE WHEN t='finance_activities' THEN '-''deleted_at''' ELSE '' END,CASE WHEN t='finance_activities' THEN '-''deleted_at''' ELSE '' END,t) INTO v;
 fingerprint:=fingerprint||jsonb_build_object(t,v);
END LOOP;
SELECT jsonb_build_array(count(*),encode(sha256(convert_to(coalesce(jsonb_agg(id ORDER BY id),'[]'::jsonb)::text,'UTF8')),'hex')) INTO v FROM auth.users;
fingerprint:=fingerprint||jsonb_build_object('auth_identity',v);
SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) ORDER BY tablename,policyname),'[]'::jsonb)::text,'UTF8')),'hex') INTO policies FROM pg_policies p WHERE schemaname='public' AND tablename=ANY(ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[]);
fingerprint:=fingerprint||jsonb_build_object('existing_policies',policies);
SELECT coalesce(jsonb_agg(jsonb_build_array(c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relacl) ORDER BY c.relname),'[]'::jsonb) INTO v FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY(ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[]);
fingerprint:=fingerprint||jsonb_build_object('existing_table_acl',v);
 PERFORM set_config('mh.pr105_original_fingerprint',fingerprint::text,true);
END $before$;

-- Source test_only_activity_split_20261207.sql (blob 9fc659cd82d5a792462aef68d8d2b7abc340739d)
-- TEST ONLY: one isolated Activity split table. No change to existing finance tables or functions.
create table public.finance_activity_split_entries (
 id uuid primary key,
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 activity_id uuid not null references public.finance_activities(id) on delete restrict,
 kind text not null check(kind in ('expense','settlement')),
 payload jsonb not null check(jsonb_typeof(payload)='object'),
 version bigint not null default 1 check(version=1),
 created_at timestamptz not null default statement_timestamp()
);
create index finance_activity_split_owner_activity_idx on public.finance_activity_split_entries(user_id,activity_id);
alter table public.finance_activity_split_entries enable row level security;
revoke all on public.finance_activity_split_entries from public,anon,authenticated;
grant select,insert(id,activity_id,kind,payload) on public.finance_activity_split_entries to authenticated;
create policy activity_split_read on public.finance_activity_split_entries for select to authenticated using ((select auth.uid())=user_id);
create policy activity_split_insert on public.finance_activity_split_entries for insert to authenticated with check ((select auth.uid())=user_id);
create function public.finance_activity_split_minor(v jsonb) returns bigint
language plpgsql immutable security invoker set search_path='' as $$
declare n numeric;
begin
 if jsonb_typeof(v) is distinct from 'number' then raise exception 'Invalid split minor units';end if;
 n:=(v#>>'{}')::numeric;
 if n<0 or n>99999999999999 or n<>trunc(n) then raise exception 'Invalid split minor units';end if;
 return n::bigint;
end $$;
revoke all on function public.finance_activity_split_minor(jsonb) from public,anon;
grant execute on function public.finance_activity_split_minor(jsonb) to authenticated;
create function public.finance_activity_split_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload; a public.finance_activities%rowtype;
 d date; s jsonb; sid text; name text; ids text[]:='{}'; names text[]:='{}';
 total bigint; original bigint; digits integer; f bigint; m bigint; self_minor bigint;
 sum_f numeric:=0;sum_m numeric:=0;rate numeric; payer text; method text; old_name text; old_id text;
 debtor numeric; creditor numeric; actual bigint;
begin
 if own is null or new.user_id is distinct from own or p->>'activityId' is distinct from new.activity_id::text then raise exception 'Split owner or Activity mismatch' using errcode='42501';end if;
 if octet_length(p::text)>50000 then raise exception 'Split payload too large';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-activity-split:'||own::text||':'||new.activity_id::text,0));
 select * into a from public.finance_activities where id=new.activity_id and user_id=own for share;
 if not found then raise exception 'Activity not found for this owner' using errcode='42501';end if;
 if coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid split date';end if;
 d:=(p->>'date')::date;
 if d>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Cannot record future payment';end if;
 method:=p->>'method';
 if new.kind='expense' then
  if a.status<>'active' then raise exception 'Activity must be active';end if;
  if not (p ?& array['activityId','date','currency','foreignDigits','foreignMinor','totalMinor','rate','rateDate','rateSource','category','note','payerId','method','mode','shares','personalMinor','cashMinor'])
    or (select count(*) from jsonb_object_keys(p))<>17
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
   if exists(select 1 from public.finance_activity_split_entries e cross join lateral jsonb_array_elements(e.payload->'shares') sh where e.user_id=own and e.activity_id=new.activity_id and e.kind='expense' and ((sh->>'id'=sid and sh->>'name'<>name) or (lower(sh->>'name')=lower(name) and sh->>'id'<>sid))) then raise exception 'Participant identity changed; refresh';end if;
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
  if (payer='self' and (jsonb_typeof(p->'method') is distinct from 'string' or length(btrim(method)) not between 1 and 120 or method<>btrim(method))) or (payer<>'self' and p->'method' is distinct from 'null'::jsonb) then raise exception 'Invalid actual payment account';end if;
 elsif new.kind='settlement' then
  if not(p ?& array['activityId','date','from','to','minor','method']) or (select count(*) from jsonb_object_keys(p))<>6 or p->>'from' is null or p->>'to' is null or p->>'from'=p->>'to' then raise exception 'Invalid settlement';end if;
  actual:=public.finance_activity_split_minor(p->'minor');
  if actual=0 then raise exception 'Settlement must be positive';end if;
  if (p->>'from'='self' or p->>'to'='self') then
   if jsonb_typeof(p->'method') is distinct from 'string' or length(btrim(method)) not between 1 and 120 or method<>btrim(method) then raise exception 'Actual settlement account required';end if;
  elsif p->'method' is distinct from 'null'::jsonb then raise exception 'Friend-only settlement must not change my cash';end if;
  -- Net group debt as of the payment date. Same-Activity lock serializes concurrent payments.
  with entries as (select kind,payload from public.finance_activity_split_entries where user_id=own and activity_id=new.activity_id and (payload->>'date')::date<=d),
  movements as (
   select payload->>'payerId' person,(payload->>'totalMinor')::numeric delta from entries where kind='expense'
   union all select sh->>'id',-(sh->>'myrMinor')::numeric from entries cross join lateral jsonb_array_elements(payload->'shares') sh where kind='expense'
   union all select payload->>'from',(payload->>'minor')::numeric from entries where kind='settlement'
   union all select payload->>'to',-(payload->>'minor')::numeric from entries where kind='settlement')
  select coalesce(sum(delta) filter(where person=p->>'from'),0),coalesce(sum(delta) filter(where person=p->>'to'),0) into debtor,creditor from movements;
  if debtor>=0 or creditor<=0 or actual>least(-debtor,creditor) then raise exception 'Settlement exceeds current net debt';end if;
 end if;
 return new;
end $$;
revoke all on function public.finance_activity_split_guard() from public,anon,authenticated;
create trigger activity_split_guard before insert on public.finance_activity_split_entries for each row execute function public.finance_activity_split_guard();
create function public.finance_activity_split_save(p_id uuid,p_kind text,p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();a uuid; saved public.finance_activity_split_entries%rowtype;
begin
 if own is null or p_id is null then raise exception 'Sign in and supply request ID' using errcode='42501';end if;
 a:=(p_payload->>'activityId')::uuid;
 if a is null then raise exception 'Activity ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-activity-split:'||own::text||':'||a::text,0));
 select * into saved from public.finance_activity_split_entries where user_id=own and id=p_id;
 if not found then
  insert into public.finance_activity_split_entries(id,activity_id,kind,payload) values(p_id,a,p_kind,p_payload) returning * into saved;
 end if;
 if saved.activity_id is distinct from a or saved.kind is distinct from p_kind or saved.payload is distinct from p_payload then raise exception 'Request ID already used with different split data' using errcode='23505';end if;
 return to_jsonb(saved);
end $$;
revoke all on function public.finance_activity_split_save(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.finance_activity_split_save(uuid,text,jsonb) to authenticated;


-- Source test_only_activity_split_corrections_20261207.sql (blob 7314c1511cd81672fad97223d1726e6768db5bf8)
-- TEST ONLY: append-only corrections to the dedicated split table. No legacy data changes.
alter table public.finance_activity_split_entries drop constraint finance_activity_split_entries_kind_check;
alter table public.finance_activity_split_entries add constraint finance_activity_split_entries_kind_check check(kind in ('expense','settlement','correction'));
create view public.finance_activity_split_effective with (security_invoker=true) as
select e.id,e.user_id,e.activity_id,e.kind,coalesce(ed.payload->'replacement',e.payload) as payload,
 coalesce((last_change.payload->>'expectedVersion')::bigint+1,1) as effective_version,
 coalesce(last_change.payload->>'action'='void',false) as voided
from public.finance_activity_split_entries e
left join lateral (
 select c.payload from public.finance_activity_split_entries c where c.user_id=e.user_id and c.activity_id=e.activity_id and c.kind='correction' and c.payload->>'targetId'=e.id::text
 order by (c.payload->>'expectedVersion')::bigint desc limit 1
) last_change on true
left join lateral (
 select c.payload from public.finance_activity_split_entries c where c.user_id=e.user_id and c.activity_id=e.activity_id and c.kind='correction' and c.payload->>'targetId'=e.id::text and c.payload->>'action'='edit'
 order by (c.payload->>'expectedVersion')::bigint desc limit 1
) ed on true
where e.kind in ('expense','settlement');
revoke all on public.finance_activity_split_effective from public,anon,authenticated;
grant select on public.finance_activity_split_effective to authenticated;
create or replace function public.finance_activity_split_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload; a public.finance_activities%rowtype;
 d date; s jsonb; sid text; name text; ids text[]:='{}'; names text[]:='{}';
 total bigint; original bigint; digits integer; f bigint; m bigint; self_minor bigint;
 sum_f numeric:=0;sum_m numeric:=0;rate numeric; payer text; method text; old_name text; old_id text;
 debtor numeric; creditor numeric; actual bigint; target public.finance_activity_split_effective%rowtype; latest_payment date; edit_action text;
begin
 if own is null or new.user_id is distinct from own or p->>'activityId' is distinct from new.activity_id::text then raise exception 'Split owner or Activity mismatch' using errcode='42501';end if;
 if octet_length(p::text)>50000 then raise exception 'Split payload too large';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-activity-split:'||own::text||':'||new.activity_id::text,0));
 select * into a from public.finance_activities where id=new.activity_id and user_id=own for share;
 if not found then raise exception 'Activity not found for this owner' using errcode='42501';end if;
 if coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid split date';end if;
 d:=(p->>'date')::date;
 if d>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Cannot record future payment';end if;
 if new.kind='correction' then
  if not(p ?& array['activityId','date','targetId','expectedVersion','action','replacement']) or (select count(*) from jsonb_object_keys(p))<>6 or coalesce(p->>'action','') not in ('edit','void','restore') or d<>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid correction';end if;
  edit_action:=p->>'action';
  select * into target from public.finance_activity_split_effective where id=(p->>'targetId')::uuid and user_id=own and activity_id=new.activity_id and kind='expense';
  if not found then raise exception 'Split correction target not found' using errcode='42501';end if;
  if public.finance_activity_split_minor(p->'expectedVersion')<>target.effective_version then raise exception 'Split changed; reopen and review' using errcode='40001';end if;
  if (edit_action='restore') is distinct from target.voided then raise exception 'Invalid correction state';end if;
  select max((e.payload->>'date')::date) into latest_payment from public.finance_activity_split_entries e where e.user_id=own and e.activity_id=new.activity_id and e.kind='settlement';
  if latest_payment is not null and (target.payload->>'date')::date<=latest_payment then raise exception 'Split may affect a recorded settlement; correction blocked';end if;
  if edit_action in ('void','restore') then
   if p->'replacement' is distinct from 'null'::jsonb then raise exception 'Unexpected replacement';end if;
   return new;
  end if;
  p:=p->'replacement';
  if jsonb_typeof(p) is distinct from 'object' or p->>'activityId' is distinct from new.activity_id::text or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid replacement';end if;
  d:=(p->>'date')::date;
  if d>(now() at time zone 'Asia/Kuala_Lumpur')::date or (latest_payment is not null and d<=latest_payment) then raise exception 'Replacement date affects recorded settlement or is in future';end if;
  if p->>'currency' is distinct from target.payload->>'currency' or (p->>'currency'<>'MYR' and (p->>'date' is distinct from target.payload->>'date' or p->'rate' is distinct from target.payload->'rate' or p->'rateDate' is distinct from target.payload->'rateDate' or p->'rateSource' is distinct from target.payload->'rateSource')) then raise exception 'Original currency and historical FX quote must be retained';end if;
 end if;
 method:=p->>'method';
 if new.kind='expense' or edit_action='edit' then
  if new.kind='expense' and a.status<>'active' then raise exception 'Activity must be active';end if;
  if not (p ?& array['activityId','date','currency','foreignDigits','foreignMinor','totalMinor','rate','rateDate','rateSource','category','note','payerId','method','mode','shares','personalMinor','cashMinor'])
    or (select count(*) from jsonb_object_keys(p))<>17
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
   if exists(select 1 from public.finance_activity_split_effective e cross join lateral jsonb_array_elements(e.payload->'shares') sh where e.user_id=own and e.activity_id=new.activity_id and e.kind='expense' and ((sh->>'id'=sid and sh->>'name'<>name) or (lower(sh->>'name')=lower(name) and sh->>'id'<>sid))) then raise exception 'Participant identity changed; refresh';end if;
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
 return new;
end $$;

alter publication supabase_realtime add table public.finance_activity_split_entries;


-- Source test_only_activity_split_settled_corrections_20261207.sql (blob d8800fefd88d0f62eeeb3658837251a7a7fa6d75)
-- TEST ONLY. Preserve all actual repayments during bill corrections. Net obligations may reverse after correction.
create or replace function public.finance_activity_split_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload; a public.finance_activities%rowtype;
 d date; s jsonb; sid text; name text; ids text[]:='{}'; names text[]:='{}';
 total bigint; original bigint; digits integer; f bigint; m bigint; self_minor bigint;
 sum_f numeric:=0;sum_m numeric:=0;rate numeric; payer text; method text; old_name text; old_id text;
 debtor numeric; creditor numeric; actual bigint; target public.finance_activity_split_effective%rowtype; latest_payment date; edit_action text;
begin
 if own is null or new.user_id is distinct from own or p->>'activityId' is distinct from new.activity_id::text then raise exception 'Split owner or Activity mismatch' using errcode='42501';end if;
 if octet_length(p::text)>50000 then raise exception 'Split payload too large';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-activity-split:'||own::text||':'||new.activity_id::text,0));
 select * into a from public.finance_activities where id=new.activity_id and user_id=own for share;
 if not found then raise exception 'Activity not found for this owner' using errcode='42501';end if;
 if coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid split date';end if;
 d:=(p->>'date')::date;
 if d>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Cannot record future payment';end if;
 if new.kind='correction' then
  if not(p ?& array['activityId','date','targetId','expectedVersion','action','replacement']) or (select count(*) from jsonb_object_keys(p))<>6 or coalesce(p->>'action','') not in ('edit','void','restore') or d<>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid correction';end if;
  edit_action:=p->>'action';
  select * into target from public.finance_activity_split_effective where id=(p->>'targetId')::uuid and user_id=own and activity_id=new.activity_id and kind='expense';
  if not found then raise exception 'Split correction target not found' using errcode='42501';end if;
  if public.finance_activity_split_minor(p->'expectedVersion')<>target.effective_version then raise exception 'Split changed; reopen and review' using errcode='40001';end if;
  if (edit_action='restore') is distinct from target.voided then raise exception 'Invalid correction state';end if;
  select max((e.payload->>'date')::date) into latest_payment from public.finance_activity_split_entries e where e.user_id=own and e.activity_id=new.activity_id and e.kind='settlement';
  if edit_action in ('void','restore') then
   if p->'replacement' is distinct from 'null'::jsonb then raise exception 'Unexpected replacement';end if;
   return new;
  end if;
  p:=p->'replacement';
  if jsonb_typeof(p) is distinct from 'object' or p->>'activityId' is distinct from new.activity_id::text or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid replacement';end if;
  d:=(p->>'date')::date;
  if d>(now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Replacement date is in future';end if;
  if p->>'currency' is distinct from target.payload->>'currency' or (p->>'currency'<>'MYR' and (p->>'date' is distinct from target.payload->>'date' or p->'rate' is distinct from target.payload->'rate' or p->'rateDate' is distinct from target.payload->'rateDate' or p->'rateSource' is distinct from target.payload->'rateSource')) then raise exception 'Original currency and historical FX quote must be retained';end if;
 end if;
 method:=p->>'method';
 if new.kind='expense' or edit_action='edit' then
  if new.kind='expense' and a.status<>'active' then raise exception 'Activity must be active';end if;
  if not (p ?& array['activityId','date','currency','foreignDigits','foreignMinor','totalMinor','rate','rateDate','rateSource','category','note','payerId','method','mode','shares','personalMinor','cashMinor'])
    or (select count(*) from jsonb_object_keys(p))<>17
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
   if exists(select 1 from public.finance_activity_split_effective e cross join lateral jsonb_array_elements(e.payload->'shares') sh where e.user_id=own and e.activity_id=new.activity_id and e.kind='expense' and ((sh->>'id'=sid and sh->>'name'<>name) or (lower(sh->>'name')=lower(name) and sh->>'id'<>sid))) then raise exception 'Participant identity changed; refresh';end if;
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
 return new;
end $$;



-- Source test_only_activity_trash_20261208.sql (blob 5c07a26d1c8d994a1c23aec4871d3b800c990e11)
-- TEST ONLY: Activity soft deletion. Never delete any financial record.
alter table public.finance_activities add column deleted_at timestamptz;
create function public.finance_activity_trash_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.deleted_at is not null then raise exception 'Cannot create deleted Activity';end if;
  return new;
 end if;
 if old.deleted_at is null and new.deleted_at is null then return new;end if;
 if auth.uid() is null or auth.uid() is distinct from old.user_id or new.version<>old.version+1 then raise exception 'Activity owner or version mismatch' using errcode='40001';end if;
 -- Deletion and restoration can ONLY change lifecycle metadata.
 if (to_jsonb(new)-array['deleted_at','status','version','updated_at']) is distinct from (to_jsonb(old)-array['deleted_at','status','version','updated_at']) then raise exception 'Activity trash cannot change any original details';end if;
 if old.deleted_at is null then
  if new.status is distinct from (case when old.status='active' then 'paused' else old.status end) then raise exception 'Pause an active Activity when deleting';end if;
  new.deleted_at:=statement_timestamp();
 elsif new.deleted_at is null then
  if statement_timestamp()>=old.deleted_at+interval '720 hours' then raise exception 'Activity recovery period has expired';end if;
  if new.status is distinct from old.status then raise exception 'Restore without changing Activity status';end if;
 else
  raise exception 'Deleted Activity is read-only';
 end if;
 return new;
end $$;
revoke all on function public.finance_activity_trash_guard() from public,anon,authenticated;
create trigger finance_activity_trash_guard before insert or update on public.finance_activities for each row execute function public.finance_activity_trash_guard();

-- Lock the parent row when changing a linked bill, link or split, so a
-- simultaneous deletion on another device cannot change archived contents.
create function public.finance_activity_assert_not_deleted(p_owner uuid,p_activity uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare deleted timestamptz;
begin
 select a.deleted_at into deleted from public.finance_activities a where a.id=p_activity and a.user_id=p_owner for share;
 if not found then raise exception 'Activity not found for owner' using errcode='42501';end if;
 if deleted is not null then raise exception 'Deleted Activity is read-only; restore it first';end if;
end $$;
revoke all on function public.finance_activity_assert_not_deleted(uuid,uuid) from public,anon;
grant execute on function public.finance_activity_assert_not_deleted(uuid,uuid) to authenticated;
create function public.finance_activity_trash_link_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op<>'INSERT' then perform public.finance_activity_assert_not_deleted(old.user_id,old.activity_id);end if;
 if tg_op<>'DELETE' then
  if tg_op='INSERT' or new.activity_id is distinct from old.activity_id then perform public.finance_activity_assert_not_deleted(new.user_id,new.activity_id);end if;
  perform 1 from public.records r where r.id=new.record_id and r.user_id=new.user_id for share;
  return new;
 end if;
 return old;
end $$;
revoke all on function public.finance_activity_trash_link_guard() from public,anon,authenticated;
create trigger finance_activity_trash_link_guard before insert or update or delete on public.finance_activity_links for each row execute function public.finance_activity_trash_link_guard();
create function public.finance_activity_trash_record_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
declare a uuid;
begin
 for a in select l.activity_id from public.finance_activity_links l where l.user_id=old.user_id and l.record_id=old.id and l.removed_at is null loop
  perform public.finance_activity_assert_not_deleted(old.user_id,a);
 end loop;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
revoke all on function public.finance_activity_trash_record_guard() from public,anon,authenticated;
create trigger finance_activity_trash_record_guard before update or delete on public.records for each row execute function public.finance_activity_trash_record_guard();
create function public.finance_activity_trash_split_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 perform public.finance_activity_assert_not_deleted(new.user_id,new.activity_id);
 return new;
end $$;
revoke all on function public.finance_activity_trash_split_guard() from public,anon,authenticated;
create trigger activity_split_trash_guard before insert on public.finance_activity_split_entries for each row execute function public.finance_activity_trash_split_guard();


-- Source REVIEW_ONLY_pr103_duplicate_identity_20261208.sql (blob 63145571f85c805f2a46947519c148c22271a491)
-- REVIEW ONLY: independent TEST. No real data, no permanent apply.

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


-- Source REVIEW_ONLY_pr103_atomic_activity_expense_20261208.sql (blob 09eef6b67d19ca4c6059f69b6d163dd7382ea308)
-- REVIEW ONLY, independent TEST. Requires PR103 split safety functions.
-- Atomic creation of a new ordinary Expense and its original Activity link.
-- No change to existing CRUD, records, RLS, or existing links.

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


-- Source REVIEW_ONLY_pr103_verified_snapshot_20261208.sql (blob 2f014662f16fc073ed8fde5e8e2599b0670eed6e)
-- REVIEW ONLY: independent TEST, read-only stable statement snapshot, never Production.

create function public.finance_pr103_verified_snapshot(p_owner uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $f$
declare own uuid:=auth.uid(); result jsonb; counts jsonb;
begin
 if own is null or own is distinct from p_owner then raise exception 'Snapshot owner mismatch' using errcode='42501';end if;
 -- All SELECTs inside this STABLE function use the calling statement snapshot.
 select jsonb_build_object('records',(select count(*) from public.records where user_id=own),
  'transfers',(select count(*) from public.transfers where user_id=own),
  'finance_activities',(select count(*) from public.finance_activities where user_id=own),
  'finance_activity_links',(select count(*) from public.finance_activity_links where user_id=own),
  'finance_claims',(select count(*) from public.finance_claims where user_id=own),
  'finance_claim_repayments',(select count(*) from public.finance_claim_repayments where user_id=own),
  'finance_activity_split_entries',(select count(*) from public.finance_activity_split_entries where user_id=own),
  'monthly_budgets',(select count(*) from public.monthly_budgets where user_id=own)) into counts;
 if (select sum(value::text::bigint) from jsonb_each(counts))>20000 or (counts->>'monthly_budgets')::bigint>=1000 then
  raise exception 'PR103 atomic snapshot capacity exceeded' using errcode='54000';end if;
 select jsonb_build_object('schema',1,'ownerId',own,'counts',counts,
  'records',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider from public.records where user_id=own) r),
  'transfers',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at from public.transfers where user_id=own) r),
  'finance_activities',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,title,budget,status,started_on,ended_on,version,created_at,updated_at,deleted_at from public.finance_activities where user_id=own) r),
  'finance_activity_links',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,activity_id,record_id,removed_at,version,created_at,updated_at from public.finance_activity_links where user_id=own) r),
  'finance_claims',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,client_request_id,title,claimant,amount,method,paid_on,note,submitted_on,cancelled_at,version,created_at,updated_at from public.finance_claims where user_id=own) r),
  'finance_claim_repayments',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,claim_id,client_request_id,amount,method,received_on,note,voided_at,version,created_at,updated_at from public.finance_claim_repayments where user_id=own) r),
  'finance_activity_split_entries',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,activity_id,kind,payload,version,created_at from public.finance_activity_split_entries where user_id=own) r),
  'monthly_budgets',(select coalesce(jsonb_agg(to_jsonb(r) order by r.month desc),'[]'::jsonb) from (select user_id,month,category_budgets,version,updated_at from public.monthly_budgets where user_id=own) r),
  'settingsRow',(select to_jsonb(r) from (select user_id,category_budgets,custom_options,version,forecast_plans,opening_balances,savings_goals,saved_filters,recurring_bills,review_state,account_checks from public.user_settings where user_id=own) r)) into result;
 if octet_length(result::text)>16777216 then raise exception 'PR103 atomic snapshot capacity exceeded' using errcode='54000';end if;
 return result;
end $f$;
revoke all on function public.finance_pr103_verified_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_pr103_verified_snapshot(uuid) to authenticated;


-- Source REVIEW_ONLY_pr104_protocol_cutover_20261209.sql (blob 69645b4b73c29c137d3290b5651847d11b118656)
-- REVIEW ONLY: rollback-only candidate. NEVER execute on live Production.
-- Requires the existing seven reviewed split / trash / PR103 migrations.
-- This is a compatibility check, not an authentication or RLS replacement.
-- After independent encrypted backup + restore, separately approved TEST HTTP
-- qualification must install the hook in a dedicated transaction and verify
-- real PostgREST requests, CORS, Realtime refresh, and legacy-client rejection.

DO $preflight$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) cfg WHERE cfg LIKE 'pgrst.db_pre_request=%') THEN
  RAISE EXCEPTION 'Existing PostgREST pre-request hook: stop and review, never overwrite';
 END IF;
 IF to_regprocedure('public.finance_split_safety_capability(uuid)') IS NULL OR
    to_regprocedure('public.finance_activity_atomic_capability(uuid)') IS NULL OR
    to_regprocedure('public.finance_pr103_verified_snapshot(uuid)') IS NULL OR
    to_regclass('public.finance_activity_split_entries') IS NULL THEN
  RAISE EXCEPTION 'Required Activity protocol objects are absent';
 END IF;
END $preflight$;
CREATE FUNCTION public.finance_activity_protocol_pre_request() RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $f$
DECLARE headers jsonb:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
BEGIN
 IF current_user='authenticated' THEN
  IF auth.uid() IS NULL OR headers->>'x-client-info' IS DISTINCT FROM 'mh-finance/activity-split-v1' THEN
   RAISE EXCEPTION 'Finance version is no longer compatible. Close and reopen the approved Finance App.' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('mh.activity_protocol_verified','v1',true);
 END IF;
END $f$;
REVOKE ALL ON FUNCTION public.finance_activity_protocol_pre_request() FROM public;
GRANT EXECUTE ON FUNCTION public.finance_activity_protocol_pre_request() TO anon,authenticated,service_role;
CREATE FUNCTION public.finance_activity_release_capability(p_owner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $f$
 SELECT coalesce(auth.uid()=p_owner,false)
   AND coalesce(current_setting('mh.activity_protocol_verified',true)='v1',false)
   AND public.finance_split_safety_capability(p_owner)
   AND public.finance_activity_atomic_capability(p_owner)
$f$;
REVOKE ALL ON FUNCTION public.finance_activity_release_capability(uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_activity_release_capability(uuid) TO authenticated;
-- The hook changes the entire authenticated PostgREST surface in this project.
-- Never install it over an existing hook or before testing all HTTP operations.
-- Do not apply the following settings in this rollback-only review file:
-- ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.finance_activity_protocol_pre_request';
-- NOTIFY pgrst, 'reload config';
-- An explicit approved activation migration is needed. It must preserve the
-- existing setting and prove old REST reads/writes fail, not return zero rows.


DO $after$ DECLARE t text; v jsonb; fingerprint jsonb:='{}'; policies text; BEGIN
 FOREACH t IN ARRAY ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[] LOOP
 EXECUTE format('SELECT jsonb_build_array(count(*),encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(x)%s ORDER BY to_jsonb(x)%s),''[]''::jsonb)::text,''UTF8'')),''hex'')) FROM public.%I x',CASE WHEN t='finance_activities' THEN '-''deleted_at''' ELSE '' END,CASE WHEN t='finance_activities' THEN '-''deleted_at''' ELSE '' END,t) INTO v;
 fingerprint:=fingerprint||jsonb_build_object(t,v);
END LOOP;
SELECT jsonb_build_array(count(*),encode(sha256(convert_to(coalesce(jsonb_agg(id ORDER BY id),'[]'::jsonb)::text,'UTF8')),'hex')) INTO v FROM auth.users;
fingerprint:=fingerprint||jsonb_build_object('auth_identity',v);
SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) ORDER BY tablename,policyname),'[]'::jsonb)::text,'UTF8')),'hex') INTO policies FROM pg_policies p WHERE schemaname='public' AND tablename=ANY(ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[]);
fingerprint:=fingerprint||jsonb_build_object('existing_policies',policies);
SELECT coalesce(jsonb_agg(jsonb_build_array(c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relacl) ORDER BY c.relname),'[]'::jsonb) INTO v FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY(ARRAY['finance_activities','finance_activity_links','finance_claim_repayments','finance_claims','finance_import_items','monthly_budgets','records','transfers','user_settings']::text[]);
fingerprint:=fingerprint||jsonb_build_object('existing_table_acl',v);
 IF fingerprint IS DISTINCT FROM current_setting('mh.pr105_original_fingerprint')::jsonb THEN RAISE EXCEPTION 'Historical rows, Auth identity, policies or ACL changed; abort'; END IF;
 IF EXISTS(SELECT 1 FROM public.finance_activities WHERE deleted_at IS NOT NULL) OR EXISTS(SELECT 1 FROM public.finance_activity_split_entries) OR EXISTS(SELECT 1 FROM public.finance_split_cancelled_requests) THEN RAISE EXCEPTION 'Unexpected new data'; END IF;
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relrowsecurity)<>11 THEN RAISE EXCEPTION 'RLS inventory mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef AND (p.proname LIKE 'finance_split_%' OR p.proname LIKE 'finance_activity_%' OR p.proname='finance_pr103_verified_snapshot')) THEN RAISE EXCEPTION 'Unexpected security definer'; END IF;
 IF has_function_privilege('anon','public.finance_activity_release_capability(uuid)','EXECUTE') OR has_function_privilege('anon','public.finance_pr103_verified_snapshot(uuid)','EXECUTE') OR has_function_privilege('anon','public.finance_activity_create_expense_atomic(uuid,uuid,bigint,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous RPC access'; END IF;
 IF EXISTS(SELECT 1 FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) cfg WHERE cfg LIKE 'pgrst.db_pre_request=%') THEN RAISE EXCEPTION 'Hook activated prematurely'; END IF;
END $after$;
NOTIFY pgrst, 'reload schema';
-- No ALTER ROLE. The old client still reads and writes. New production release capability stays false until stage 2.

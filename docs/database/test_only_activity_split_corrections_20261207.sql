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

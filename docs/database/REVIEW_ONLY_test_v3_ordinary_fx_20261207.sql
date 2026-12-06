-- REVIEW CANDIDATE ONLY. DO NOT APPLY WITHOUT OWNER APPROVAL.
-- TEST project only: qrkaxxdwqgffhkalvtby. No tables/columns/data changed.
-- Based on TEST function source hash 880407b8e6e96592c570658713a830aa.
-- Stop if server function has changed; do not replace a newer function.
begin;
do $guard$ begin
 if (select md5(prosrc) from pg_proc where oid='public.finance_v3_guard_legacy_operation()'::regprocedure)
  is distinct from '880407b8e6e96592c570658713a830aa' then
  raise exception 'Review baseline changed; no migration applied';
 end if;
end $guard$;
create function public.finance_v3_original_fx_evidence(r public.records) returns jsonb
language sql stable security invoker set search_path='' as $fx$
 select case when r.fx_currency is null then null else jsonb_build_object(
 'currency',r.fx_currency,'foreignAmount',trim_scale(r.fx_amount)::text,
 'rate',trim_scale(r.fx_rate)::text,'rateDate',r.fx_rate_date::text,'provider',r.fx_provider) end
$fx$;
revoke all on function public.finance_v3_original_fx_evidence(public.records) from public,anon,authenticated;
grant execute on function public.finance_v3_original_fx_evidence(public.records) to authenticated;
create or replace function public.finance_v3_guard_legacy_operation() returns trigger
language plpgsql security invoker set search_path='' as $$
<<legacy_write>>
declare own uuid:=auth.uid();p jsonb:=new.payload;v jsonb;kind text;source text;act text;eid text;expected bigint;minor bigint;day date;typ text;
 cat text;method text;fmethod text;tmethod text;note text;aid uuid;av bigint;active_id uuid;activity_mode text;
 fx jsonb;fx_before jsonb;fx_currency text;fx_amount numeric;fx_rate numeric;fx_date date;fx_provider text;
 r public.records%rowtype;t public.transfers%rowtype;a public.finance_activities%rowtype;prior jsonb:=null;current_state jsonb;link_id uuid; l public.finance_activity_links%rowtype; link_before jsonb; link_after jsonb;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text
 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','entityId','expectedVersion','value','activityMode','activityId','activityVersion'])
 or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>15000
 then raise exception 'Invalid legacy owner or envelope' using errcode='42501';end if;
 kind:=p->>'kind';source:=split_part(kind,'.',1);act:=split_part(kind,'.',2);
 expected:=public.finance_v3_minor(p->'expectedVersion');eid:=p->>'entityId';v:=p->'value';
 if kind is null or kind not in ('record.create','record.edit','record.trash','record.restore','record.relink','transfer.create','transfer.edit','transfer.trash','transfer.restore') or expected is null or expected>=99999999999999 then raise exception 'Invalid legacy operation';end if;
 if act='create' then
  if expected<>0 or p->'entityId' is distinct from 'null'::jsonb then raise exception 'New entity requires zero revision';end if;
 else
  if expected<1 or jsonb_typeof(p->'entityId') is distinct from 'string' or (source='record' and (eid!~'^[1-9][0-9]{0,18}$' or eid::numeric>9223372036854775807)) or (source='transfer' and eid!~uuid_regex) then raise exception 'Invalid original entity ID or revision';end if;
 end if;
 if act in ('create','edit') then
  if source='record' then
   if v ? 'fx' then
    if not public.finance_v3_exact_keys(v,array['type','amountMinor','category','method','note','date','fx']) then raise exception 'Invalid FX record fields';end if;
    fx:=v->'fx';
    if not public.finance_v3_exact_keys(fx,array['currency','foreignAmount','rate','rateDate','provider'])
     or jsonb_typeof(fx->'currency') is distinct from 'string' or coalesce(fx->>'currency','')!~'^[A-Z]{3}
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
  if fx is not null and (fx_date>day or round(fx_amount*fx_rate,2)*100<>minor) then raise exception 'Reference FX equivalent disagrees with MYR amount';end if;
 elsif act='relink' then
  if v is distinct from 'null'::jsonb and (not public.finance_v3_exact_keys(v,array['id','activityId','version','removed']) or coalesce(v->>'id','')!~uuid_regex or coalesce(v->>'activityId','')!~uuid_regex or public.finance_v3_minor(v->'version') is null or jsonb_typeof(v->'removed') is distinct from 'boolean') then raise exception 'Invalid opening Activity link';end if;
 elsif v is distinct from 'null'::jsonb then raise exception 'Unexpected mutation fields';end if;
 -- Lock in the same order for replay and insert; Activity creation/linking is atomic.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-legacy:'||own::text,0));
 if (kind='record.create' and typ='expense') or kind='record.relink' then
  perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
  activity_mode:=p->>'activityMode';
  if kind='record.relink' and coalesce(activity_mode,'') not in ('explicit','exclude') then raise exception 'Explicit move or unlink required';end if;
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
   insert into public.records(user_id,type,amount,category,method,note,date,client_request_id,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider) values(own,typ,minor::numeric/100,cat,method,note,day::text,(p->>'operationId')::uuid,fx_currency,fx_amount,fx_rate,fx_date,fx_provider) returning * into r;
   if aid is not null then
    insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,r.id) returning id into link_id;
   end if;
  else
   select * into r from public.records where user_id=own and id=eid::bigint for update;
   if not found or r.version<>expected then raise exception 'Record revision conflict' using errcode='40001';end if;
   prior:=public.finance_v3_record_state(r);
   if act='relink' then
    if r.deleted_at is not null or r.type<>'expense' then raise exception 'Only active Expense can be reassociated';end if;
    select * into l from public.finance_activity_links where user_id=own and record_id=r.id for update;
    link_before:=case when found then jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null) else 'null'::jsonb end;
    if link_before is distinct from v then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    if (aid is null and (l.id is null or l.removed_at is not null)) or (aid is not null and l.id is not null and l.removed_at is null and l.activity_id=aid) then raise exception 'Activity association is unchanged';end if;
    if l.id is null then
     insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,r.id) returning * into l;
    else
     update public.finance_activity_links set activity_id=coalesce(aid,l.activity_id),removed_at=case when aid is null then statement_timestamp() else null end,version=l.version+1,updated_at=statement_timestamp() where user_id=own and id=l.id and version=l.version returning * into l;
     if not found then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    end if;
    link_after:=jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null);
    if aid is not null then link_id:=l.id;end if;
    -- Bump the optimistic concurrency revision; no financial fields change.
    update public.records set version=expected where user_id=own and id=r.id and version=expected returning * into r;
   elsif act='edit' then
    if r.deleted_at is not null or r.type<>typ or (r.fx_currency is null)<>(fx is null) then raise exception 'Original currency family or type cannot be changed';end if;
    if fx is not null then
     fx_before:=public.finance_v3_original_fx_evidence(r);
     -- An unchanged currency/date must retain the originally locked rate.
     if r.fx_currency=fx_currency and r.date=day::text and (r.fx_rate<>fx_rate or r.fx_rate_date<>fx_date or r.fx_provider<>fx_provider) then raise exception 'Original locked reference rate cannot be replaced';end if;
     update public.records set amount=minor::numeric/100,category=cat,method=legacy_write.method,note=legacy_write.note,date=day::text,
     fx_currency=legacy_write.fx_currency,fx_amount=legacy_write.fx_amount,fx_rate=legacy_write.fx_rate,fx_rate_date=fx_date,fx_provider=legacy_write.fx_provider
     where user_id=own and id=r.id and version=expected returning * into r;
    else
     update public.records set amount=minor::numeric/100,category=cat,method=legacy_write.method,note=legacy_write.note,date=day::text where user_id=own and id=r.id and version=expected returning * into r;
    end if;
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
 if (current_state->>'version')::bigint is distinct from expected+1 or (act in ('create','edit') and current_state->'value' is distinct from (v-'fx')) then raise exception 'Legacy write verification failed' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=expected+1;
 new.result:=jsonb_build_object('before',prior,'after',current_state,'activityId',aid,'linkId',link_id);
 if fx is not null then
  if public.finance_v3_original_fx_evidence(r) is distinct from fx then raise exception 'FX receipt mismatch';end if;
  new.result:=new.result||jsonb_build_object('fxBefore',fx_before,'fxAfter',fx);
 end if;
 if act='relink' then
  if current_state->'value' is distinct from prior->'value' or current_state->'fxCurrency' is distinct from prior->'fxCurrency' then raise exception 'Reassociation changed financial data';end if;
  new.result:=new.result||jsonb_build_object('linkBefore',link_before,'linkAfter',link_after);
 end if;
 new.created_at:=statement_timestamp();return new;
end $$;
 or fx->>'currency'='MYR'
     or jsonb_typeof(fx->'foreignAmount') is distinct from 'string' or coalesce(fx->>'foreignAmount','')!~'^(0|[1-9][0-9]{0,11})(\.[0-9]{0,2}[1-9])?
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
 elsif act='relink' then
  if v is distinct from 'null'::jsonb and (not public.finance_v3_exact_keys(v,array['id','activityId','version','removed']) or coalesce(v->>'id','')!~uuid_regex or coalesce(v->>'activityId','')!~uuid_regex or public.finance_v3_minor(v->'version') is null or jsonb_typeof(v->'removed') is distinct from 'boolean') then raise exception 'Invalid opening Activity link';end if;
 elsif v is distinct from 'null'::jsonb then raise exception 'Unexpected mutation fields';end if;
 -- Lock in the same order for replay and insert; Activity creation/linking is atomic.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-legacy:'||own::text,0));
 if (kind='record.create' and typ='expense') or kind='record.relink' then
  perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
  activity_mode:=p->>'activityMode';
  if kind='record.relink' and coalesce(activity_mode,'') not in ('explicit','exclude') then raise exception 'Explicit move or unlink required';end if;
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
   if act='relink' then
    if r.deleted_at is not null or r.type<>'expense' then raise exception 'Only active Expense can be reassociated';end if;
    select * into l from public.finance_activity_links where user_id=own and record_id=r.id for update;
    link_before:=case when found then jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null) else 'null'::jsonb end;
    if link_before is distinct from v then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    if (aid is null and (l.id is null or l.removed_at is not null)) or (aid is not null and l.id is not null and l.removed_at is null and l.activity_id=aid) then raise exception 'Activity association is unchanged';end if;
    if l.id is null then
     insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,r.id) returning * into l;
    else
     update public.finance_activity_links set activity_id=coalesce(aid,l.activity_id),removed_at=case when aid is null then statement_timestamp() else null end,version=l.version+1,updated_at=statement_timestamp() where user_id=own and id=l.id and version=l.version returning * into l;
     if not found then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    end if;
    link_after:=jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null);
    if aid is not null then link_id:=l.id;end if;
    -- Bump the optimistic concurrency revision; no financial fields change.
    update public.records set version=expected where user_id=own and id=r.id and version=expected returning * into r;
   elsif act='edit' then
    -- Reference FX metadata is preserved; editing converted amounts/rates is a separate gate.
    if r.deleted_at is not null or r.fx_currency is not null or r.type<>typ then raise exception 'Record cannot be edited by this MYR editor';end if;
    update public.records set amount=minor::numeric/100,category=cat,method=legacy_write.method,note=legacy_write.note,date=day::text where user_id=own and id=r.id and version=expected returning * into r;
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
 if act='relink' then
  if current_state->'value' is distinct from prior->'value' or current_state->'fxCurrency' is distinct from prior->'fxCurrency' then raise exception 'Reassociation changed financial data';end if;
  new.result:=new.result||jsonb_build_object('linkBefore',link_before,'linkAfter',link_after);
 end if;
 new.created_at:=statement_timestamp();return new;
end $$;

     or jsonb_typeof(fx->'rate') is distinct from 'string' or coalesce(fx->>'rate','')!~'^(0|[1-9][0-9]{0,9})(\.[0-9]{0,11}[1-9])?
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
 elsif act='relink' then
  if v is distinct from 'null'::jsonb and (not public.finance_v3_exact_keys(v,array['id','activityId','version','removed']) or coalesce(v->>'id','')!~uuid_regex or coalesce(v->>'activityId','')!~uuid_regex or public.finance_v3_minor(v->'version') is null or jsonb_typeof(v->'removed') is distinct from 'boolean') then raise exception 'Invalid opening Activity link';end if;
 elsif v is distinct from 'null'::jsonb then raise exception 'Unexpected mutation fields';end if;
 -- Lock in the same order for replay and insert; Activity creation/linking is atomic.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-legacy:'||own::text,0));
 if (kind='record.create' and typ='expense') or kind='record.relink' then
  perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
  activity_mode:=p->>'activityMode';
  if kind='record.relink' and coalesce(activity_mode,'') not in ('explicit','exclude') then raise exception 'Explicit move or unlink required';end if;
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
   if act='relink' then
    if r.deleted_at is not null or r.type<>'expense' then raise exception 'Only active Expense can be reassociated';end if;
    select * into l from public.finance_activity_links where user_id=own and record_id=r.id for update;
    link_before:=case when found then jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null) else 'null'::jsonb end;
    if link_before is distinct from v then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    if (aid is null and (l.id is null or l.removed_at is not null)) or (aid is not null and l.id is not null and l.removed_at is null and l.activity_id=aid) then raise exception 'Activity association is unchanged';end if;
    if l.id is null then
     insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,r.id) returning * into l;
    else
     update public.finance_activity_links set activity_id=coalesce(aid,l.activity_id),removed_at=case when aid is null then statement_timestamp() else null end,version=l.version+1,updated_at=statement_timestamp() where user_id=own and id=l.id and version=l.version returning * into l;
     if not found then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    end if;
    link_after:=jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null);
    if aid is not null then link_id:=l.id;end if;
    -- Bump the optimistic concurrency revision; no financial fields change.
    update public.records set version=expected where user_id=own and id=r.id and version=expected returning * into r;
   elsif act='edit' then
    -- Reference FX metadata is preserved; editing converted amounts/rates is a separate gate.
    if r.deleted_at is not null or r.fx_currency is not null or r.type<>typ then raise exception 'Record cannot be edited by this MYR editor';end if;
    update public.records set amount=minor::numeric/100,category=cat,method=legacy_write.method,note=legacy_write.note,date=day::text where user_id=own and id=r.id and version=expected returning * into r;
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
 if act='relink' then
  if current_state->'value' is distinct from prior->'value' or current_state->'fxCurrency' is distinct from prior->'fxCurrency' then raise exception 'Reassociation changed financial data';end if;
  new.result:=new.result||jsonb_build_object('linkBefore',link_before,'linkAfter',link_after);
 end if;
 new.created_at:=statement_timestamp();return new;
end $$;

     or jsonb_typeof(fx->'rateDate') is distinct from 'string' or coalesce(fx->>'rateDate','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}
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
 elsif act='relink' then
  if v is distinct from 'null'::jsonb and (not public.finance_v3_exact_keys(v,array['id','activityId','version','removed']) or coalesce(v->>'id','')!~uuid_regex or coalesce(v->>'activityId','')!~uuid_regex or public.finance_v3_minor(v->'version') is null or jsonb_typeof(v->'removed') is distinct from 'boolean') then raise exception 'Invalid opening Activity link';end if;
 elsif v is distinct from 'null'::jsonb then raise exception 'Unexpected mutation fields';end if;
 -- Lock in the same order for replay and insert; Activity creation/linking is atomic.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-legacy:'||own::text,0));
 if (kind='record.create' and typ='expense') or kind='record.relink' then
  perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
  activity_mode:=p->>'activityMode';
  if kind='record.relink' and coalesce(activity_mode,'') not in ('explicit','exclude') then raise exception 'Explicit move or unlink required';end if;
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
   if act='relink' then
    if r.deleted_at is not null or r.type<>'expense' then raise exception 'Only active Expense can be reassociated';end if;
    select * into l from public.finance_activity_links where user_id=own and record_id=r.id for update;
    link_before:=case when found then jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null) else 'null'::jsonb end;
    if link_before is distinct from v then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    if (aid is null and (l.id is null or l.removed_at is not null)) or (aid is not null and l.id is not null and l.removed_at is null and l.activity_id=aid) then raise exception 'Activity association is unchanged';end if;
    if l.id is null then
     insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,r.id) returning * into l;
    else
     update public.finance_activity_links set activity_id=coalesce(aid,l.activity_id),removed_at=case when aid is null then statement_timestamp() else null end,version=l.version+1,updated_at=statement_timestamp() where user_id=own and id=l.id and version=l.version returning * into l;
     if not found then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    end if;
    link_after:=jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null);
    if aid is not null then link_id:=l.id;end if;
    -- Bump the optimistic concurrency revision; no financial fields change.
    update public.records set version=expected where user_id=own and id=r.id and version=expected returning * into r;
   elsif act='edit' then
    -- Reference FX metadata is preserved; editing converted amounts/rates is a separate gate.
    if r.deleted_at is not null or r.fx_currency is not null or r.type<>typ then raise exception 'Record cannot be edited by this MYR editor';end if;
    update public.records set amount=minor::numeric/100,category=cat,method=legacy_write.method,note=legacy_write.note,date=day::text where user_id=own and id=r.id and version=expected returning * into r;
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
 if act='relink' then
  if current_state->'value' is distinct from prior->'value' or current_state->'fxCurrency' is distinct from prior->'fxCurrency' then raise exception 'Reassociation changed financial data';end if;
  new.result:=new.result||jsonb_build_object('linkBefore',link_before,'linkAfter',link_after);
 end if;
 new.created_at:=statement_timestamp();return new;
end $$;

     or fx->>'provider' is distinct from 'frankfurter-v2' then raise exception 'Invalid reference FX evidence';end if;
    fx_currency:=fx->>'currency';fx_amount:=(fx->>'foreignAmount')::numeric;fx_rate:=(fx->>'rate')::numeric;fx_date:=(fx->>'rateDate')::date;fx_provider:=fx->>'provider';
    if fx_amount<=0 or fx_amount>999999999999.999 or fx_rate<=0 or fx_rate>1000000000 or to_char(fx_date,'YYYY-MM-DD')<>fx->>'rateDate'
     then raise exception 'Reference FX precision exceeds supported range';end if;
   elsif not public.finance_v3_exact_keys(v,array['type','amountMinor','category','method','note','date']) then raise exception 'Invalid record fields';end if;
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
 elsif act='relink' then
  if v is distinct from 'null'::jsonb and (not public.finance_v3_exact_keys(v,array['id','activityId','version','removed']) or coalesce(v->>'id','')!~uuid_regex or coalesce(v->>'activityId','')!~uuid_regex or public.finance_v3_minor(v->'version') is null or jsonb_typeof(v->'removed') is distinct from 'boolean') then raise exception 'Invalid opening Activity link';end if;
 elsif v is distinct from 'null'::jsonb then raise exception 'Unexpected mutation fields';end if;
 -- Lock in the same order for replay and insert; Activity creation/linking is atomic.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-legacy:'||own::text,0));
 if (kind='record.create' and typ='expense') or kind='record.relink' then
  perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
  activity_mode:=p->>'activityMode';
  if kind='record.relink' and coalesce(activity_mode,'') not in ('explicit','exclude') then raise exception 'Explicit move or unlink required';end if;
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
   if act='relink' then
    if r.deleted_at is not null or r.type<>'expense' then raise exception 'Only active Expense can be reassociated';end if;
    select * into l from public.finance_activity_links where user_id=own and record_id=r.id for update;
    link_before:=case when found then jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null) else 'null'::jsonb end;
    if link_before is distinct from v then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    if (aid is null and (l.id is null or l.removed_at is not null)) or (aid is not null and l.id is not null and l.removed_at is null and l.activity_id=aid) then raise exception 'Activity association is unchanged';end if;
    if l.id is null then
     insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,r.id) returning * into l;
    else
     update public.finance_activity_links set activity_id=coalesce(aid,l.activity_id),removed_at=case when aid is null then statement_timestamp() else null end,version=l.version+1,updated_at=statement_timestamp() where user_id=own and id=l.id and version=l.version returning * into l;
     if not found then raise exception 'Activity link revision conflict' using errcode='40001';end if;
    end if;
    link_after:=jsonb_build_object('id',l.id,'activityId',l.activity_id,'version',l.version,'removed',l.removed_at is not null);
    if aid is not null then link_id:=l.id;end if;
    -- Bump the optimistic concurrency revision; no financial fields change.
    update public.records set version=expected where user_id=own and id=r.id and version=expected returning * into r;
   elsif act='edit' then
    -- Reference FX metadata is preserved; editing converted amounts/rates is a separate gate.
    if r.deleted_at is not null or r.fx_currency is not null or r.type<>typ then raise exception 'Record cannot be edited by this MYR editor';end if;
    update public.records set amount=minor::numeric/100,category=cat,method=legacy_write.method,note=legacy_write.note,date=day::text where user_id=own and id=r.id and version=expected returning * into r;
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
 if act='relink' then
  if current_state->'value' is distinct from prior->'value' or current_state->'fxCurrency' is distinct from prior->'fxCurrency' then raise exception 'Reassociation changed financial data';end if;
  new.result:=new.result||jsonb_build_object('linkBefore',link_before,'linkAfter',link_after);
 end if;
 new.created_at:=statement_timestamp();return new;
end $$;

-- Explicit authenticated capability is the sole UI enablement gate.
create function public.finance_v3_ordinary_fx_capability(p_expected_owner uuid) returns boolean
language sql stable security invoker set search_path='' as $cap$
 select auth.uid() is not null and auth.uid()=p_expected_owner
$cap$;
revoke all on function public.finance_v3_ordinary_fx_capability(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_ordinary_fx_capability(uuid) to authenticated;
commit;

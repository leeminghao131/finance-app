-- Exact TEST pre-change trigger definition (schema only; no user data).
-- Source MD5: 880407b8e6e96592c570658713a830aa; existing ACL: {postgres=X/postgres,service_role=X/postgres}
-- Before restoring, disable new FX writes and retain the newer receipt reader if FX operations exist.
CREATE OR REPLACE FUNCTION public.finance_v3_guard_legacy_operation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
<<legacy_write>>
declare own uuid:=auth.uid();p jsonb:=new.payload;v jsonb;kind text;source text;act text;eid text;expected bigint;minor bigint;day date;typ text;
 cat text;method text;fmethod text;tmethod text;note text;aid uuid;av bigint;active_id uuid;activity_mode text;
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
end $function$;

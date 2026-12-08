-- TEST ONLY: synthetic owners and records; transaction is rolled back.
begin;
insert into auth.users(id,email) values
 ('e3680000-0000-4000-8000-000000000001','activity-trash-a@example.invalid'),
 ('e3680000-0000-4000-8000-000000000002','activity-trash-b@example.invalid');
-- Exercise the actual deadline trigger on a private synthetic temporary table.
-- No real Activity timestamp is backdated or changed for the expiry test.
create temp table trash_deadline_fixture (id uuid,user_id uuid,status text,version bigint,deleted_at timestamptz,updated_at timestamptz,title text);
insert into trash_deadline_fixture values
 ('e3680000-0000-4000-8000-000000000006','e3680000-0000-4000-8000-000000000001','paused',2,statement_timestamp()-interval '721 hours',now(),'expired'),
 ('e3680000-0000-4000-8000-000000000007','e3680000-0000-4000-8000-000000000001','paused',2,statement_timestamp()-interval '719 hours',now(),'recoverable');
create trigger deadline_fixture_guard before update on trash_deadline_fixture for each row execute function public.finance_activity_trash_guard();
grant select,update on trash_deadline_fixture to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','e3680000-0000-4000-8000-000000000001',true);
do $$ begin
 begin update trash_deadline_fixture set deleted_at=null,version=version+1 where title='expired';raise exception 'Expired Activity restored';exception when raise_exception then if sqlerrm not like '%recovery period has expired%' then raise;end if;end;
 update trash_deadline_fixture set deleted_at=null,version=version+1 where title='recoverable';
 if not exists(select 1 from trash_deadline_fixture where title='recoverable' and deleted_at is null) then raise exception 'Valid recovery rejected';end if;
end $$;
do $$
declare own uuid:=auth.uid(); a uuid:='e3680000-0000-4000-8000-000000000003'; b uuid:='e3680000-0000-4000-8000-000000000004'; friend text:='e3680000-0000-4000-8000-000000000005';
 rec bigint:=987654321876; bill uuid:=gen_random_uuid(); lid uuid:=gen_random_uuid();
 d text:=((now() at time zone 'Asia/Kuala_Lumpur')::date)::text; p jsonb; old_record jsonb; old_link jsonb; old_splits jsonb; old_activity jsonb;
begin
 insert into public.finance_activities(id,user_id,title,budget,status,started_on) values(a,own,'Synthetic trash trip',4000,'active',d::date);
 insert into public.records(id,user_id,type,amount,category,method,note,date) values(rec,own,'expense',10,'饮食','BANK','ordinary',d);
 insert into public.finance_activity_links(id,user_id,activity_id,record_id) values(lid,own,a,rec);
 p:=jsonb_build_object('activityId',a,'date',d,'currency','MYR','foreignDigits',2,'foreignMinor',20000,'totalMinor',20000,'rate',null,'rateDate',null,'rateSource',null,'category','饮食','note','Dinner','payerId','self','method','BANK','mode','equal','shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',10000,'myrMinor',10000),jsonb_build_object('id',friend,'name','Friend','foreignMinor',10000,'myrMinor',10000)),'personalMinor',10000,'cashMinor',20000);
 perform public.finance_activity_split_save(bill,'expense',p);
 perform public.finance_activity_split_save(gen_random_uuid(),'settlement',jsonb_build_object('activityId',a,'date',d,'from',friend,'to','self','minor',10000,'method','BANK'));
 select to_jsonb(r) into old_record from public.records r where id=rec;
 select to_jsonb(l) into old_link from public.finance_activity_links l where id=lid;
 select jsonb_agg(to_jsonb(e) order by id) into old_splits from public.finance_activity_split_entries e where activity_id=a;
 select to_jsonb(x)-array['deleted_at','status','version','updated_at'] into old_activity from public.finance_activities x where id=a;
 update public.finance_activities set status='paused',deleted_at=now()-interval '50 days',version=version+1 where id=a and version=1;
 if not exists(select 1 from public.finance_activities where id=a and status='paused' and deleted_at=statement_timestamp() and version=2) then raise exception 'Delete timestamp or pause mismatch';end if;
 begin update public.records set amount=999 where id=rec;raise exception 'Record update accepted';exception when raise_exception then if sqlerrm not like '%read-only%' then raise;end if;end;
 begin update public.records set deleted_at=now() where id=rec;raise exception 'Record delete accepted';exception when raise_exception then if sqlerrm not like '%read-only%' then raise;end if;end;
 begin update public.finance_activity_links set removed_at=now() where id=lid;raise exception 'Unlink accepted';exception when raise_exception then if sqlerrm not like '%read-only%' then raise;end if;end;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'correction',jsonb_build_object('activityId',a,'date',d,'targetId',bill,'expectedVersion',1,'action','void','replacement',null));raise exception 'Correction accepted';exception when raise_exception then if sqlerrm not like '%read-only%' then raise;end if;end;
 begin update public.finance_activities set title='changed',version=version+1 where id=a;raise exception 'Archive update accepted';exception when raise_exception then if sqlerrm not like '%cannot change%' then raise;end if;end;
 insert into public.finance_activities(id,user_id,title,status,started_on) values(b,own,'Other active trip','active',d::date);
 update public.finance_activities set deleted_at=null,version=version+1 where id=a and version=2;
 if not exists(select 1 from public.finance_activities where id=a and status='paused' and deleted_at is null and version=3) then raise exception 'Restore mismatch';end if;
 if not exists(select 1 from public.finance_activities where id=b and status='active') then raise exception 'Other active Activity changed';end if;
 if (select to_jsonb(r) from public.records r where id=rec) is distinct from old_record or (select to_jsonb(l) from public.finance_activity_links l where id=lid) is distinct from old_link or (select jsonb_agg(to_jsonb(e) order by id) from public.finance_activity_split_entries e where activity_id=a) is distinct from old_splits or (select to_jsonb(x)-array['deleted_at','status','version','updated_at'] from public.finance_activities x where id=a) is distinct from old_activity then raise exception 'Original contents changed';end if;
 -- Normal editing works again after restoration.
 update public.records set note='after restore' where id=rec;
 if not exists(select 1 from public.records where id=rec and note='after restore') then raise exception 'Restored record still locked';end if;
end $$;
select set_config('request.jwt.claim.sub','e3680000-0000-4000-8000-000000000002',true);
do $$ begin
 if exists(select 1 from public.finance_activities where id='e3680000-0000-4000-8000-000000000003') then raise exception 'Cross-owner read';end if;
 update public.finance_activities set deleted_at=now(),version=version+1 where id='e3680000-0000-4000-8000-000000000003';
 if found then raise exception 'Cross-owner mutation';end if;
end $$;
select 'Activity delete/restore, authoritative timestamp, immutable contents, linked record lock, another active Activity, owner isolation passed' as verified;
rollback;

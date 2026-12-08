-- TEST only, synthetic read and owner checks; rollback.
begin;
insert into auth.users(id,email) values('e3700000-0000-4000-8000-000000000001','snapshot-a@example.invalid'),('e3700000-0000-4000-8000-000000000002','snapshot-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3700000-0000-4000-8000-000000000001',true);
do $test$
declare own uuid:=auth.uid(); a uuid:='e3700000-0000-4000-8000-000000000003'; rid bigint; s jsonb; d text:=((now() at time zone 'Asia/Kuala_Lumpur')::date)::text;
begin
 insert into public.finance_activities(id,user_id,title,status,started_on) values(a,own,'Synthetic snapshot','active',d::date);
 insert into public.records(user_id,type,amount,category,method,note,date) values(own,'expense',24.55,'Food','BANK','Synthetic snapshot',d) returning id into rid;
 insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,a,rid);
 s:=public.finance_pr103_verified_snapshot(own);
 if s->>'ownerId'<>own::text or s->'counts'->>'records'<>'1' or s->'counts'->>'finance_activity_links'<>'1' or jsonb_array_length(s->'records')<>1 or (s->'records'->0->>'amount')::numeric<>24.55 or s->'finance_activity_links'->0->>'record_id'<>rid::text then raise exception 'Snapshot data mismatch';end if;
 begin perform public.finance_pr103_verified_snapshot('e3700000-0000-4000-8000-000000000002');raise exception 'Wrong owner snapshot accepted';exception when insufficient_privilege then null;end;
end $test$;
select set_config('request.jwt.claim.sub','e3700000-0000-4000-8000-000000000002',true);
do $test$ declare s jsonb; begin
 s:=public.finance_pr103_verified_snapshot(auth.uid());
 if jsonb_array_length(s->'records')<>0 or jsonb_array_length(s->'finance_activities')<>0 or jsonb_array_length(s->'finance_activity_links')<>0 then raise exception 'Cross owner snapshot visible';end if;
 if has_function_privilege('anon','public.finance_pr103_verified_snapshot(uuid)','EXECUTE') then raise exception 'Anonymous snapshot grant';end if;
end $test$;
select 'Atomic snapshot synthetic completeness, amount precision and owner isolation passed' as verified;
rollback;

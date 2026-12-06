-- TEST ONLY synthetic owner fixtures, rollback.
begin;
insert into auth.users(id,email) values('da000000-0000-4000-8000-000000000001','v3-activity-edit-a@example.invalid'),('da000000-0000-4000-8000-000000000002','v3-activity-edit-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','da000000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid();aid uuid:='da000000-0000-4000-8000-000000000003';p jsonb;q jsonb;r jsonb;old_ack jsonb;active_ack jsonb;rid bigint;
begin
 p:=jsonb_build_object('ownerId',own,'operationId','da000000-0000-4000-8000-000000000004','activityId',aid,'expectedVersion',0,'kind','activity.plan','title','Trip','budgetMinor',100000,'plannedMonth','2027-06','plannedOn','2027-06-12','defaultCurrency','CNY','contactIds','[]'::jsonb);
 old_ack:=public.finance_v3_apply_activity_operation(p);
 insert into public.records(user_id,type,amount,category,method,note,date) values(own,'expense',123.45,'交通','BANK','Prepayment','2026-12-01') returning id into rid;
 insert into public.finance_activity_links(user_id,activity_id,record_id) values(own,aid,rid);
 q:=p||jsonb_build_object('operationId','da000000-0000-4000-8000-000000000005','kind','activity.edit','expectedVersion',1,'title','Revised trip','budgetMinor',150000,'plannedMonth','2027-07','plannedOn',null,'defaultCurrency','MYR');
 r:=public.finance_v3_apply_activity_operation(q);
 if r->'result'->>'status'<>'planned' or r->'result'->>'planned_month'<>'2027-07-01' or r->'result'->>'version'<>'2' or r->'result'->>'budget'<>'1500.0000000000000000' and (r->'result'->>'budget')::numeric<>1500 then raise exception 'Metadata edit mismatch';end if;
 if public.finance_v3_apply_activity_operation(p) is distinct from old_ack or public.finance_v3_apply_activity_operation(q) is distinct from r then raise exception 'Metadata exact replay failed';end if;
 begin perform public.finance_v3_apply_activity_operation(q||jsonb_build_object('operationId','da000000-0000-4000-8000-000000000006'));raise exception 'Stale edit accepted';exception when serialization_failure then null;end;
 active_ack:=public.finance_v3_apply_activity_operation(jsonb_build_object('ownerId',own,'operationId','da000000-0000-4000-8000-000000000007','activityId',aid,'expectedVersion',2,'kind','activity.transition','nextStatus','active','date','2026-12-06'));
 q:=q||jsonb_build_object('operationId','da000000-0000-4000-8000-000000000008','expectedVersion',3,'title','Active trip','plannedMonth',null,'plannedOn',null,'budgetMinor',null);
 r:=public.finance_v3_apply_activity_operation(q);
 if r->'result'->>'status'<>'active' or r->'result'->>'started_on'<>'2026-12-06' or r->'result'->>'version'<>'4' or r->'result'->'planned_month' is distinct from 'null'::jsonb then raise exception 'Metadata changed lifecycle';end if;
 if not exists(select 1 from public.records where user_id=own and id=rid and amount=123.45 and date='2026-12-01' and version=1) or not exists(select 1 from public.finance_activity_links where user_id=own and record_id=rid and activity_id=aid and version=1) then raise exception 'Metadata changed original financial history';end if;
 if public.finance_v3_apply_activity_operation(p) is distinct from old_ack then raise exception 'Historical receipt changed';end if;
end $$;
select set_config('request.jwt.claim.sub','da000000-0000-4000-8000-000000000002',true);
do $$ begin
 if exists(select 1 from public.finance_v3_activity_operations) or exists(select 1 from public.finance_activities) then raise exception 'Cross owner metadata exposed';end if;
 begin perform public.finance_v3_apply_activity_operation('{"ownerId":"da000000-0000-4000-8000-000000000001","operationId":"da000000-0000-4000-8000-000000000004"}');raise exception 'Cross owner edit accepted';exception when insufficient_privilege then null;end;
end $$;
select 'Activity metadata version, replay, actual dates, prepayment, owner isolation passed' as verified;
rollback;

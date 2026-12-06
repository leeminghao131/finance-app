-- TEST ONLY; synthetic accounts and rollback.
begin;
insert into auth.users(id,email) values('df000000-0000-4000-8000-000000000001','v3-relink-a@example.invalid'),('df000000-0000-4000-8000-000000000002','v3-relink-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','df000000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid();aid uuid:='df000000-0000-4000-8000-000000000003';bid uuid:='df000000-0000-4000-8000-000000000004';rid bigint;p jsonb;q jsonb;ack jsonb;old_ack jsonb;link jsonb;lid uuid;initial jsonb;current jsonb;
begin
 foreach aid in array array['df000000-0000-4000-8000-000000000003'::uuid,bid] loop
  perform public.finance_v3_apply_activity_operation(jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'activityId',aid,'expectedVersion',0,'kind','activity.plan','title','Synthetic trip','budgetMinor',100000,'plannedMonth','2027-06','plannedOn',null,'defaultCurrency','CNY','contactIds','[]'::jsonb));
 end loop;
 aid:='df000000-0000-4000-8000-000000000003';
 insert into public.records(user_id,type,amount,category,method,note,date,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider) values(own,'expense',24.55,'交通','BANK','Synthetic prepayment','2026-12-01','CNY',49.10,0.5,'2026-12-01','frankfurter-v2') returning id into rid;
 select to_jsonb(r)-'version'-'updated_at' into initial from public.records r where r.id=rid and r.user_id=own;
 p:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','record.relink','entityId',rid::text,'expectedVersion',1,'value',null,'activityMode','explicit','activityId',aid,'activityVersion',1);
 old_ack:=public.finance_v3_apply_legacy_operation(p);
 link:=old_ack->'result'->'linkAfter';lid:=(link->>'id')::uuid;
 if link->>'activityId'<>aid::text or link->>'version'<>'1' or old_ack->'result'->'linkBefore' is distinct from 'null'::jsonb then raise exception 'Initial link failed';end if;
 q:=p||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',2,'value',link,'activityId',bid);
 ack:=public.finance_v3_apply_legacy_operation(q);
 if ack->'result'->'linkBefore' is distinct from link or ack->'result'->'linkAfter'->>'activityId'<>bid::text or ack->'result'->'linkAfter'->>'id'<>lid::text or public.finance_v3_apply_legacy_operation(q) is distinct from ack then raise exception 'Move or exact retry failed';end if;
 begin perform public.finance_v3_apply_legacy_operation(q||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',3));raise exception 'Stale link accepted';exception when serialization_failure then null;end;
 link:=ack->'result'->'linkAfter';
 q:=q||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',3,'value',link,'activityMode','exclude','activityId',null,'activityVersion',null);
 ack:=public.finance_v3_apply_legacy_operation(q);
 if ack->'result'->'linkAfter'->>'removed'<>'true' or ack->'result'->'linkAfter'->>'id'<>lid::text or ack->'result'->'linkId' is distinct from 'null'::jsonb then raise exception 'Unlink failed';end if;
 q:=p||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',4,'value',ack->'result'->'linkAfter');
 ack:=public.finance_v3_apply_legacy_operation(q);
 if ack->'result'->'linkAfter'->>'removed'<>'false' or ack->'result'->'linkAfter'->>'version'<>'4' or ack->'result'->'linkAfter'->>'id'<>lid::text then raise exception 'Relink failed';end if;
 select to_jsonb(r)-'version'-'updated_at' into current from public.records r where r.id=rid and r.user_id=own;
 if current is distinct from initial or public.finance_v3_apply_legacy_operation(p) is distinct from old_ack then raise exception 'Original financial fields or receipt changed';end if;
 if (public.finance_v3_snapshot(own)->'counts'->>'legacyOperations')::int<>4 or (select count(*) from public.finance_activity_links where user_id=own and record_id=rid)<>1 then raise exception 'Duplicated Activity linkage or incomplete audit history';end if;
end $$;
select set_config('request.jwt.claim.sub','df000000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_legacy_operations) or exists(select 1 from public.finance_activity_links) then raise exception 'Cross owner link history visible';end if;end $$;
select 'Ordinary FX Expense link/move/unlink/relink, exact replay, stale link, financial fields and owner isolation passed' as verified;
rollback;

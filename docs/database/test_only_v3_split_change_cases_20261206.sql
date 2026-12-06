-- TEST ONLY, all fixtures roll back.
begin;
insert into auth.users(id,email) values('e3400000-0000-4000-8000-000000000001','split-change-a@example.invalid'),('e3400000-0000-4000-8000-000000000002','split-change-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3400000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid(); friend uuid:=gen_random_uuid();sid uuid:=gen_random_uuid();pid uuid:=gen_random_uuid();p jsonb;op uuid:=gen_random_uuid();c jsonb;ack jsonb;rep jsonb;rid uuid:=gen_random_uuid();rop uuid:=gen_random_uuid();d jsonb;
begin
 perform public.finance_v3_create_contact(own,friend,'Synthetic friend');
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic original','totalMinor',10000,'participantIds',jsonb_build_array('self',friend::text),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',10000)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId','self','minor',5000),jsonb_build_object('paymentId',pid,'participantId',friend,'minor',5000)),'activityMode','exclude','activityId',null,'activityVersion',null);
 perform public.finance_v3_create_split(op,p);
 c:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','split.void','splitId',sid,'expectedVersion',1,'replacementId',null,'replacementOperationId',null,'replacement',null);
 ack:=public.finance_v3_change_split(c);
 if public.finance_v3_change_split(c) is distinct from ack then raise exception 'Void retry mismatch';end if;
 begin perform public.finance_v3_change_split(c||jsonb_build_object('operationId',gen_random_uuid()));raise exception 'Stale void accepted';exception when serialization_failure then null;end;
 d:=jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','settlement','direction','receivable','method','BANK','cashMinor',1000,'allocations',jsonb_build_array(jsonb_build_object('debtKey','split:'||sid::text||':debt:'||friend::text||':receivable','minor',1000,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null);
 begin perform public.finance_v3_append_debt_event(d);raise exception 'Inactive debt accepted';exception when serialization_failure then null;end;
 c:=c||jsonb_build_object('operationId',gen_random_uuid(),'kind','split.restore','expectedVersion',2);perform public.finance_v3_change_split(c);
 rep:=p||jsonb_build_object('splitId',rid,'note','Synthetic edited','totalMinor',8000,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',8000)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId','self','minor',4000),jsonb_build_object('paymentId',pid,'participantId',friend,'minor',4000)));
 c:=c||jsonb_build_object('operationId',gen_random_uuid(),'kind','split.replace','expectedVersion',3,'replacementId',rid,'replacementOperationId',rop,'replacement',rep);
 begin perform public.finance_v3_change_split(jsonb_set(c,'{replacement,totalMinor}','8001'));raise exception 'Invalid replacement accepted';exception when raise_exception then if sqlerrm='Invalid replacement accepted' then raise;end if;end;
 if (select count(*) from public.finance_v3_split_changes where user_id=own)<>2 or (select count(*) from public.finance_v3_splits where user_id=own)<>1 then raise exception 'Replacement not atomic';end if;
 ack:=public.finance_v3_change_split(c);
 if public.finance_v3_change_split(c) is distinct from ack then raise exception 'Replace retry mismatch';end if;
 if (select payload from public.finance_v3_splits where user_id=own and id=sid) is distinct from p or (select payload from public.finance_v3_splits where user_id=own and id=rid) is distinct from rep then raise exception 'Original or replacement payload mismatch';end if;
 d:=jsonb_set(d,'{allocations,0,debtKey}',to_jsonb('split:'||rid::text||':debt:'||friend::text||':receivable'));
 perform public.finance_v3_append_debt_event(d);
 begin perform public.finance_v3_change_split(jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','split.void','splitId',rid,'expectedVersion',1,'replacementId',null,'replacementOperationId',null,'replacement',null));raise exception 'Settled split void accepted';exception when raise_exception then if sqlerrm not like '%dependent history%' then raise;end if;end;
 if (public.finance_v3_snapshot(own)->'counts'->>'splitChanges')::int<>3 or (public.finance_v3_snapshot(own)->'counts'->>'splits')::int<>2 then raise exception 'Incomplete correction snapshot';end if;
 if has_table_privilege('authenticated','public.finance_v3_split_changes','UPDATE') or has_table_privilege('authenticated','public.finance_v3_split_changes','DELETE') or has_function_privilege('anon','public.finance_v3_change_split(jsonb)','EXECUTE') then raise exception 'Unsafe correction permissions';end if;
end $$;
select set_config('request.jwt.claim.sub','e3400000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_split_changes) or exists(select 1 from public.finance_v3_splits) then raise exception 'Cross owner correction visible';end if;end $$;
select 'Split void, restore, atomic edit, stale retry, dependent guard and owner isolation passed' as verified;
rollback;

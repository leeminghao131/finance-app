-- TEST ONLY: synthetic users and complete rollback.
begin;
insert into auth.users(id,email) values('e0000000-0000-4000-8000-000000000001','v3-split-move-a@example.invalid'),('e0000000-0000-4000-8000-000000000002','v3-split-move-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e0000000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text;friend text:='e0000000-0000-4000-8000-000000000003';sid text:='e0000000-0000-4000-8000-000000000010';pid text:='e0000000-0000-4000-8000-000000000011';a text:='e0000000-0000-4000-8000-000000000004';b text:='e0000000-0000-4000-8000-000000000005';aid text;p jsonb;m jsonb;ack jsonb;old_ack jsonb;d jsonb;k text;original jsonb;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 foreach aid in array array[a,b] loop
  perform public.finance_v3_apply_activity_operation(jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'activityId',aid,'expectedVersion',0,'kind','activity.plan','title','Synthetic trip','budgetMinor',100000,'plannedMonth','2027-06','plannedOn',null,'defaultCurrency','MYR','contactIds',jsonb_build_array(friend)));
 end loop;
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic prepayment','totalMinor',20000,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',20000)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',10000),jsonb_build_object('paymentId',pid,'participantId','self','minor',10000)),'activityMode','explicit','activityId',a,'activityVersion',1);
 perform public.finance_v3_create_split(gen_random_uuid(),p);
 select to_jsonb(s) into original from public.finance_v3_splits s where user_id=own::uuid and id=sid::uuid;
 k:='split:'||sid||':debt:'||friend||':receivable';
 m:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','split.relink','splitId',sid,'expectedVersion',1,'fromActivityId',a,'activityId',b,'activityVersion',1);
 old_ack:=public.finance_v3_relink_split(m);
 if old_ack->>'version'<>'2' or public.finance_v3_relink_split(m) is distinct from old_ack or public.finance_v3_debt_origin(k)->>'activityId'<>b then raise exception 'Move or replay failed';end if;
 begin perform public.finance_v3_relink_split(m||jsonb_build_object('operationId',gen_random_uuid()));raise exception 'Stale move accepted';exception when serialization_failure then null;end;
 m:=m||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',2,'fromActivityId',b,'activityId',null,'activityVersion',null);
 ack:=public.finance_v3_relink_split(m);
 if public.finance_v3_debt_origin(k)->'activityId' is distinct from 'null'::jsonb then raise exception 'Unlink failed';end if;
 m:=m||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',3,'fromActivityId',null,'activityId',a,'activityVersion',1);
 ack:=public.finance_v3_relink_split(m);
 if public.finance_v3_debt_origin(k)->>'associationVersion'<>'4' then raise exception 'Reassociation version missing';end if;
 d:=jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','settlement','direction','receivable','method','BANK','cashMinor',1000,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',1000,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null);
 begin perform public.finance_v3_append_debt_event(d);raise exception 'Stale settlement accepted after move';exception when serialization_failure then null;end;
 d:=jsonb_set(d,'{allocations,0,expectedVersion}','4');
 perform public.finance_v3_append_debt_event(d);
 m:=m||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',4,'fromActivityId',a,'activityId',b,'activityVersion',1);
 begin perform public.finance_v3_relink_split(m);raise exception 'Settled split moved';exception when raise_exception then if sqlerrm not like '%settlement history%' then raise;end if;end;
 if (select to_jsonb(s) from public.finance_v3_splits s where user_id=own::uuid and id=sid::uuid) is distinct from original or (public.finance_v3_snapshot(own::uuid)->'counts'->>'splitMoves')::int<>3 or exists(select 1 from public.records where user_id=own::uuid) then raise exception 'Original bill changed or move history incomplete';end if;
end $$;
select set_config('request.jwt.claim.sub','e0000000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_split_moves) then raise exception 'Cross-owner split move visible';end if;end $$;
select 'Split move/unlink/relink, exact replay, stale debt, settlement-history protection, immutable bill and RLS passed' as verified;
rollback;

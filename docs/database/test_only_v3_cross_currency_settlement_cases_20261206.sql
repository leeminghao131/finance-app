-- TEST ONLY: synthetic FX bills in transaction; rollback every fixture.
begin;
insert into auth.users(id,email) values('de000000-0000-4000-8000-000000000001','v3-cross-fx-a@example.invalid'),('de000000-0000-4000-8000-000000000002','v3-cross-fx-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','de000000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text;friend text:='de000000-0000-4000-8000-000000000003';sid text:='de000000-0000-4000-8000-000000000010';pid text:='de000000-0000-4000-8000-000000000011';p jsonb;d jsonb;r jsonb;q jsonb;k text;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic MYR bill','totalMinor',20000,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',20000)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',10000),jsonb_build_object('paymentId',pid,'participantId','self','minor',10000)),'activityMode','exclude','activityId',null,'activityVersion',null);
 perform public.finance_v3_create_split(gen_random_uuid(),p);
 k:='split:'||sid||':debt:'||friend||':receivable';
 d:=jsonb_build_object('id',gen_random_uuid()::text,'operationId',gen_random_uuid()::text,'sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','settlement','direction','receivable','method','BANK','cashMinor',5800,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',6000,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null,'fx',jsonb_build_object('currency','CNY','foreignMinor',10000,'rate','0.6','actualMyrMinor',5800,'confirmDifference',true));
 begin perform public.finance_v3_append_debt_event(d-'fx');raise exception 'Unclassified difference accepted';exception when raise_exception then if sqlerrm not like '%cash/direction mismatch%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(d,'{fx,confirmDifference}','false'));raise exception 'Unconfirmed difference accepted';exception when raise_exception then if sqlerrm not like '%confirmation required%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(d,'{fx,rate}','"0.61"'));raise exception 'Changed agreed principal accepted';exception when raise_exception then if sqlerrm not like '%principal does not match%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(d,'{fx,actualMyrMinor}','5801'));raise exception 'Fake cash accepted';exception when raise_exception then if sqlerrm not like '%cash mismatch%' then raise;end if;end;
 r:=public.finance_v3_append_debt_event(d);
 if public.finance_v3_append_debt_event(d) is distinct from r then raise exception 'Exact FX settlement replay failed';end if;
 q:=(d-'fx')||jsonb_build_object('id',gen_random_uuid()::text,'operationId',gen_random_uuid()::text,'sequence',2,'date','2026-12-03','kind','reverse','cashMinor',-5800,'reversesEventId',d->>'id','allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',6000,'expectedVersion',2)));
 perform public.finance_v3_append_debt_event(q);
 if (select sum((payload->>'cashMinor')::bigint) from public.finance_v3_debt_events where user_id=own::uuid)<>0 then raise exception 'Reversal did not restore cash';end if;
 q:=d||jsonb_build_object('id',gen_random_uuid()::text,'operationId',gen_random_uuid()::text,'sequence',3,'date','2026-12-04','cashMinor',10020,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',10000,'expectedVersion',3)),'fx',jsonb_build_object('currency','JPY','foreignMinor',2000,'rate','0.05','actualMyrMinor',10020,'confirmDifference',true));
 perform public.finance_v3_append_debt_event(q);
 if exists(select 1 from public.records where user_id=own::uuid) or (select payload from public.finance_v3_splits where user_id=own::uuid and id=sid::uuid) is distinct from p then raise exception 'Historical expense duplicated or changed';end if;
 if (select sum((a->>'minor')::bigint*case when e.payload->>'kind'='reverse' then -1 else 1 end) from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own::uuid and a->>'debtKey'=k)<>10000 then raise exception 'Locked MYR debt not fully settled';end if;
end $$;
select set_config('request.jwt.claim.sub','de000000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_debt_events) then raise exception 'Foreign owner settlement visible';end if;end $$;
select 'Cross-currency principal, actual cash, explicit FX difference, reversal, exact retry and RLS passed' as verified;
rollback;

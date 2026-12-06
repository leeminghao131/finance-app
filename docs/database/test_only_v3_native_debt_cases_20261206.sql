-- TEST ONLY: synthetic FX bills in transaction; rollback every fixture.
begin;
insert into auth.users(id,email) values('e2000000-0000-4000-8000-000000000001','v3-native-debt-a@example.invalid'),('e2000000-0000-4000-8000-000000000002','v3-native-debt-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e2000000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text;friend text:='e2000000-0000-4000-8000-000000000003';sid text:='e2000000-0000-4000-8000-000000000010';pid text:='e2000000-0000-4000-8000-000000000011';p jsonb;d jsonb;r jsonb;q jsonb;k text;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic MYR bill','totalMinor',20000,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',20000)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',10000),jsonb_build_object('paymentId',pid,'participantId','self','minor',10000)),'activityMode','exclude','activityId',null,'activityVersion',null);
 perform public.finance_v3_create_split(gen_random_uuid(),p);
 k:='split:'||sid||':debt:'||friend||':receivable';
 d:=jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','denominate','direction','receivable','method',null,'cashMinor',0,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',10000,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null,'native',jsonb_build_object('currency','CNY','foreignMinor',16000,'confirmed',true));
 begin perform public.finance_v3_append_debt_event(jsonb_set(d,'{native,confirmed}','false'));raise exception 'Unconfirmed agreement accepted';exception when raise_exception then if sqlerrm not like '%agreement required%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(d,'{allocations,0,minor}','9999'));raise exception 'Partial denomination accepted';exception when raise_exception then if sqlerrm not like '%untouched original debt%' then raise;end if;end;
 r:=public.finance_v3_append_debt_event(d);
 if public.finance_v3_append_debt_event(d) is distinct from r then raise exception 'Agreement exact replay failed';end if;
 q:=(d-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',2,'date','2026-12-03','kind','settlement','method','BANK','cashMinor',6250,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',6250,'expectedVersion',2)));
 begin perform public.finance_v3_append_debt_event(q);raise exception 'MYR repayment on native debt accepted';exception when raise_exception then if sqlerrm not like '%original-currency repayment%' then raise;end if;end;
 q:=q||jsonb_build_object('cashMinor',6200,'native',jsonb_build_object('currency','CNY','foreignMinor',10000,'confirmed',true));
 begin perform public.finance_v3_append_debt_event(jsonb_set(q,'{allocations,0,minor}','6200'));raise exception 'Fake book principal accepted';exception when raise_exception then if sqlerrm not like '%book release mismatch%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(q,'{native,currency}','"JPY"'));raise exception 'Wrong denomination accepted';exception when raise_exception then if sqlerrm not like '%original-currency repayment%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(q,'{native,foreignMinor}','16001'));raise exception 'Nominal overpayment accepted';exception when raise_exception then if sqlerrm not like '%exceeds outstanding%' then raise;end if;end;
 r:=public.finance_v3_append_debt_event(q);
 if public.finance_v3_append_debt_event(q) is distinct from r then raise exception 'Native repayment exact replay failed';end if;
 d:=(q-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',3,'date','2026-12-04','kind','reverse','cashMinor',-6200,'reversesEventId',q->>'id','allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',6250,'expectedVersion',3)));
 perform public.finance_v3_append_debt_event(d);
 q:=q||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',4,'date','2026-12-05','cashMinor',9800,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',10000,'expectedVersion',4)),'native',jsonb_build_object('currency','CNY','foreignMinor',16000,'confirmed',true));
 perform public.finance_v3_append_debt_event(q);
 if (select sum((payload->>'cashMinor')::bigint) from public.finance_v3_debt_events where user_id=own::uuid)<>9800 or (select sum((a->>'minor')::bigint*case when e.payload->>'kind'='reverse' then -1 when e.payload->>'kind'='denominate' then 0 else 1 end) from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own::uuid and a->>'debtKey'=k)<>10000 then raise exception 'Native principal/cash conservation failed';end if;
 d:=q||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',5,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',1,'expectedVersion',5)),'native',jsonb_build_object('currency','CNY','foreignMinor',1,'confirmed',true),'cashMinor',1);
 begin perform public.finance_v3_append_debt_event(d);raise exception 'Closed native debt accepted more cash';exception when raise_exception then if sqlerrm not like '%exceeds outstanding%' then raise;end if;end;
 if exists(select 1 from public.records where user_id=own::uuid) or (select payload from public.finance_v3_splits where user_id=own::uuid and id=sid::uuid) is distinct from p or (public.finance_v3_snapshot(own::uuid)->'counts'->>'debtEvents')::int<>4 then raise exception 'Original bill changed or snapshot missing native events';end if;
end $$;
select set_config('request.jwt.claim.sub','e2000000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_debt_events) then raise exception 'Foreign owner settlement visible';end if;end $$;
select 'Native agreement, partial/full nominal repayment, exact reversal, book conservation, stale/overpay protection and RLS passed' as verified;
rollback;

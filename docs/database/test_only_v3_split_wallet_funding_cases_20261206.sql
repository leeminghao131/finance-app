-- TEST ONLY, synthetic fixtures, all rolled back.
begin;
insert into auth.users(id,email) values('e3100000-0000-4000-8000-000000000001','v3-wallet-split-a@example.invalid'),('e3100000-0000-4000-8000-000000000002','v3-wallet-split-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3100000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text;friend text:='e3100000-0000-4000-8000-000000000003';sid text:='e3100000-0000-4000-8000-000000000010';pid text:='e3100000-0000-4000-8000-000000000011';op uuid:=gen_random_uuid();w jsonb;p jsonb;fx jsonb;ack jsonb;bad jsonb;calc jsonb;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 w:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','wallet.acquire','currency','CNY','expectedVersion',0,'date','2026-12-01','foreignMinor',100000,'myrMinor',60000,'method','BANK','category',null,'note','Synthetic exchange','activityMode','exclude','activityId',null,'activityVersion',null);
 perform public.finance_v3_apply_wallet(w);
 perform public.finance_v3_apply_wallet(w||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1,'date','2026-12-02','myrMinor',64000));
 fx:=jsonb_build_object('currency','CNY','rate','0.6','rateDate','2026-12-04','source','manual','settlementCurrency','MYR','totalMinor',10000,'rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','WALLET:CNY','minor',10000)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',5000),jsonb_build_object('paymentId',pid,'participantId','self','minor',5000)),'costs',jsonb_build_array(jsonb_build_object('paymentId',pid,'status','actual','actualDebitMinor',6200,'feeMinor',0,'feeIncluded',false,'rule','{"mode":"proportional"}'::jsonb)));
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-04','currency','MYR','category','饮食','note','Synthetic wallet split','totalMinor',6200,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule',jsonb_build_object('mode','custom','allocations',jsonb_build_array(jsonb_build_object('participantId',friend,'minor',3100),jsonb_build_object('participantId','self','minor',3100))),'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','WALLET:CNY','minor',6200)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',3100),jsonb_build_object('paymentId',pid,'participantId','self','minor',3100)),'activityMode','exclude','activityId',null,'activityVersion',null,'fx',fx,'walletFunding',jsonb_build_object('paymentId',pid,'expectedVersion',2));
 -- Internally consistent but fabricated MYR cost must still fail physical wallet authority.
 bad:=jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(p,'{totalMinor}','6000'),'{payments,0,minor}','6000'),'{rule,allocations,0,minor}','3000'),'{rule,allocations,1,minor}','3000'),'{funding,0,minor}','3000'),'{funding,1,minor}','3000'),'{fx,costs,0,actualDebitMinor}','6000');
 begin perform public.finance_v3_create_split(op,bad);raise exception 'Forged wallet cost accepted';exception when raise_exception then if sqlerrm not like '%book cost mismatch%' then raise;end if;end;
 if exists(select 1 from public.finance_v3_splits where user_id=own::uuid) or (select count(*) from public.finance_v3_wallet_events where user_id=own::uuid)<>2 then raise exception 'Atomic rollback failed';end if;
 begin perform public.finance_v3_create_split(op,jsonb_set(p,'{walletFunding,expectedVersion}','1'));raise exception 'Stale wallet version accepted';exception when serialization_failure then null;end;
 ack:=public.finance_v3_create_split(op,p);
 if public.finance_v3_create_split(op,p) is distinct from ack then raise exception 'Linked split exact retry mismatch';end if;
 select computed into calc from public.finance_v3_splits where id=sid::uuid and user_id=own::uuid;
 if calc->>'personalExpenseMinor'<>'3100' or calc->>'receivableMinor'<>'3100' then raise exception 'Split allocation mismatch';end if;
 select computed into calc from public.finance_v3_wallet_events where id=pid::uuid and user_id=own::uuid;
 if calc->'after'->>'foreignMinor'<>'190000' or calc->'after'->>'costMinor'<>'117800' or calc->>'myrCashDeltaMinor'<>'0' then raise exception 'Wallet asset movement mismatch';end if;
 if (select count(*) from public.finance_v3_wallet_events where user_id=own::uuid)<>3 or (select count(*) from public.finance_v3_splits where user_id=own::uuid)<>1 or exists(select 1 from public.records where user_id=own::uuid) then raise exception 'Duplicate or legacy write';end if;
 if (public.finance_v3_snapshot(own::uuid)->'counts'->>'walletEvents')::int<>3 or (public.finance_v3_snapshot(own::uuid)->'counts'->>'splits')::int<>1 then raise exception 'Incomplete atomic snapshot';end if;
end $$;
select set_config('request.jwt.claim.sub','e3100000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_splits) or exists(select 1 from public.finance_v3_wallet_events) then raise exception 'Cross owner linked data exposed';end if;end $$;
select 'Atomic split wallet payment, cost forgery and stale revision rollback, exact retry and owner isolation passed' as verified;
rollback;

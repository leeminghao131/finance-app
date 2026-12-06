-- TEST ONLY: synthetic FX bills in transaction; rollback every fixture.
begin;
insert into auth.users(id,email) values('dd000000-0000-4000-8000-000000000001','v3-fx-a@example.invalid'),('dd000000-0000-4000-8000-000000000002','v3-fx-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','dd000000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text;friend text:='dd000000-0000-4000-8000-000000000003';sid text:='dd000000-0000-4000-8000-000000000010';pid text:='dd000000-0000-4000-8000-000000000011';pid2 text:='dd000000-0000-4000-8000-000000000012';op uuid:='dd000000-0000-4000-8000-000000000013';p jsonb;fx jsonb;ack jsonb;calc jsonb;bad jsonb;rp jsonb;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 fx:=jsonb_build_object('currency','CNY','rate','0.6','rateDate','2026-12-01','source','manual','settlementCurrency','MYR','totalMinor',10000,'rule','{"mode":"equal"}'::jsonb,
 'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',6000),jsonb_build_object('id',pid2,'payerId',friend,'methodId',null,'minor',4000)),
 'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',3000),jsonb_build_object('paymentId',pid,'participantId','self','minor',3000),jsonb_build_object('paymentId',pid2,'participantId',friend,'minor',2000),jsonb_build_object('paymentId',pid2,'participantId','self','minor',2000)),
 'costs',jsonb_build_array(jsonb_build_object('paymentId',pid,'status','actual','actualDebitMinor',3700,'feeMinor',100,'feeIncluded',false,'rule','{"mode":"equal"}'::jsonb),jsonb_build_object('paymentId',pid2,'status','estimated','actualDebitMinor',null,'feeMinor',0,'feeIncluded',false,'rule',null)));
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic CNY','totalMinor',6200,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule',jsonb_build_object('mode','custom','allocations',jsonb_build_array(jsonb_build_object('participantId',friend,'minor',3100),jsonb_build_object('participantId','self','minor',3100))),
 'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',3800),jsonb_build_object('id',pid2,'payerId',friend,'methodId',null,'minor',2400)),
 'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',1900),jsonb_build_object('paymentId',pid,'participantId','self','minor',1900),jsonb_build_object('paymentId',pid2,'participantId',friend,'minor',1200),jsonb_build_object('paymentId',pid2,'participantId','self','minor',1200)),
 'activityMode','exclude','activityId',null,'activityVersion',null,'fx',fx);
 perform public.finance_v3_verify_fx_split(p);
 ack:=public.finance_v3_create_split(op,p);
 if public.finance_v3_create_split(op,p) is distinct from ack then raise exception 'FX exact replay mismatch';end if;
 select computed into calc from public.finance_v3_splits where user_id=own::uuid and id=sid::uuid;
 if (calc->>'personalExpenseMinor')::bigint<>3100 or (calc->>'selfMerchantPaidMinor')::bigint<>3800 or (calc->>'receivableMinor')::bigint<>1900 or (calc->>'payableMinor')::bigint<>1200 then raise exception 'Incorrect FX ledger';end if;
 bad:=p||jsonb_build_object('splitId',gen_random_uuid()::text,'totalMinor',6201);
 begin perform public.finance_v3_create_split(gen_random_uuid(),bad);raise exception 'Tampered ledger accepted';exception when raise_exception then if sqlerrm not like '%disagrees%' then raise;end if;end;
 bad:=jsonb_set(p,'{fx,rateDate}','"2026-12-02"'::jsonb)||jsonb_build_object('splitId',gen_random_uuid()::text);
 begin perform public.finance_v3_create_split(gen_random_uuid(),bad);raise exception 'Future FX rate accepted';exception when raise_exception then if sqlerrm not like '%rate date%' then raise;end if;end;
 bad:=jsonb_set(p,'{fx,costs,0,feeIncluded}','true'::jsonb)||jsonb_build_object('splitId',gen_random_uuid()::text);
 begin perform public.finance_v3_create_split(gen_random_uuid(),bad);raise exception 'Duplicate fee accepted';exception when raise_exception then if sqlerrm not like '%disagrees%' then raise;end if;end;
 rp:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid()::text,'kind','refund.create','refundId',gen_random_uuid()::text,'splitId',sid,'expectedVersion',0,'date','2026-12-02','currency','MYR','originalMinor',100,'totalMinor',100,'recipientId','self','method','BANK','shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',100)),'note','Must not treat foreign original as MYR');
 begin perform public.finance_v3_create_refund(rp);raise exception 'Native MYR refund accepted for FX';exception when raise_exception then if sqlerrm not like '%outside original%' then raise;end if;end;
 if exists(select 1 from public.records where user_id=own::uuid) or (select count(*) from public.finance_v3_splits where user_id=own::uuid)<>1 then raise exception 'Unexpected duplicate ledger';end if;
end $$;
select set_config('request.jwt.claim.sub','dd000000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_splits) then raise exception 'Cross-owner FX evidence exposed';end if;end $$;
select 'FX original bill, independent per-payment conversion, fee treatment, exact retry, tamper rejection and RLS passed' as verified;
rollback;

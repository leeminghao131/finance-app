-- TEST ONLY, synthetic user and rollback.
begin;
insert into auth.users(id,email) values('e1000000-0000-4000-8000-000000000001','v3-wallet-a@example.invalid'),('e1000000-0000-4000-8000-000000000002','v3-wallet-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e1000000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid();p jsonb;q jsonb;r jsonb;first_ack jsonb;aid uuid:='e1000000-0000-4000-8000-000000000003';cost bigint;cash bigint;expense bigint;gain bigint;
begin
 perform public.finance_v3_apply_activity_operation(jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'activityId',aid,'expectedVersion',0,'kind','activity.plan','title','Synthetic trip','budgetMinor',100000,'plannedMonth','2027-06','plannedOn',null,'defaultCurrency','CNY','contactIds','[]'::jsonb));
 p:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','wallet.acquire','currency','CNY','expectedVersion',0,'date','2026-12-01','foreignMinor',100000,'myrMinor',60000,'method','BANK','category',null,'note','Synthetic exchange','activityMode','exclude','activityId',null,'activityVersion',null);
 first_ack:=public.finance_v3_apply_wallet(p);
 if first_ack->'computed'->>'personalExpenseMinor'<>'0' or first_ack->'computed'->>'myrCashDeltaMinor'<>'-60000' or first_ack->'computed'->'after'->>'costMinor'<>'60000' then raise exception 'Initial acquisition mismatch';end if;
 q:=p||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1,'date','2026-12-02','myrMinor',64000);
 r:=public.finance_v3_apply_wallet(q);
 if r->'computed'->'after'->>'costMinor'<>'124000' or r->'computed'->'after'->>'foreignMinor'<>'200000' then raise exception 'Second acquisition mismatch';end if;
 q:=p||jsonb_build_object('operationId',gen_random_uuid(),'kind','wallet.spend','expectedVersion',2,'date','2026-12-03','foreignMinor',50000,'myrMinor',null,'method',null,'category','饮食','activityMode','explicit','activityId',aid,'activityVersion',1);
 r:=public.finance_v3_apply_wallet(q);
 if r->'computed'->>'personalExpenseMinor'<>'31000' or r->'computed'->>'myrCashDeltaMinor'<>'0' or r->'computed'->'after'->>'costMinor'<>'93000' then raise exception 'Weighted average spend mismatch';end if;
 if public.finance_v3_apply_wallet(p) is distinct from first_ack or public.finance_v3_apply_wallet(q) is distinct from r then raise exception 'Wallet replay mismatch';end if;
 begin perform public.finance_v3_apply_wallet(q||jsonb_build_object('operationId',gen_random_uuid()));raise exception 'Stale wallet revision accepted';exception when serialization_failure then null;end;
 begin perform public.finance_v3_apply_wallet(q||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',3,'foreignMinor',150001));raise exception 'Overspending accepted';exception when raise_exception then if sqlerrm not like '%Insufficient foreign cash%' then raise;end if;end;
 begin perform public.finance_v3_apply_wallet(q||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',3,'myrMinor',1234));raise exception 'Double debit accepted';exception when raise_exception then if sqlerrm not like '%must not debit MYR%' then raise;end if;end;
 q:=p||jsonb_build_object('operationId',gen_random_uuid(),'kind','wallet.exchange-back','expectedVersion',3,'date','2026-12-04','foreignMinor',150000,'myrMinor',95000);
 r:=public.finance_v3_apply_wallet(q);
 if r->'computed'->'after'->>'foreignMinor'<>'0' or r->'computed'->'after'->>'costMinor'<>'0' or r->'computed'->>'realizedFxDeltaMinor'<>'2000' or r->'computed'->>'personalExpenseMinor'<>'0' then raise exception 'Exchange back mismatch';end if;
 select sum((computed->>'myrCashDeltaMinor')::bigint),sum((computed->>'personalExpenseMinor')::bigint),sum((computed->>'realizedFxDeltaMinor')::bigint) into cash,expense,gain from public.finance_v3_wallet_events where user_id=own;
 if cash<>-29000 or expense<>31000 or gain<>2000 or (public.finance_v3_snapshot(own)->'counts'->>'walletEvents')::int<>4 or exists(select 1 from public.records where user_id=own) then raise exception 'Wallet conservation or snapshot mismatch';end if;
 if has_table_privilege('authenticated','public.finance_v3_wallet_events','UPDATE') or has_table_privilege('authenticated','public.finance_v3_wallet_events','DELETE') or has_function_privilege('anon','public.finance_v3_apply_wallet(jsonb)','EXECUTE') then raise exception 'Unsafe wallet grants';end if;
end $$;
select set_config('request.jwt.claim.sub','e1000000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_wallet_events) then raise exception 'Cross-owner foreign cash visible';end if;end $$;
select 'Wallet acquisition, weighted spend, exchange back, stale version, duplicate debit protection and RLS passed' as verified;
rollback;

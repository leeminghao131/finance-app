-- TEST ONLY; rollback synthetic metadata.
begin;
insert into auth.users(id,email) values('e3500000-0000-4000-8000-000000000001','v3-prefs-a@example.invalid'),('e3500000-0000-4000-8000-000000000002','v3-prefs-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3500000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid();p jsonb;r jsonb;opts jsonb;goals jsonb;filters jsonb;
begin
 opts:='{"expenseCategories":["旅行"],"incomeCategories":[],"expenseMethods":["Travel card"],"incomeMethods":["Travel card"]}';
 goals:='[{"id":"synthetic-goal","title":"Trip","target":3000,"saved":100,"deadline":"2027-06-01","savedMode":"auto","budgetMultiplier":2}]';
 filters:='[{"id":"synthetic-filter","name":"Travel","filters":{"from":"2026-12-01","to":"","type":"expense","categories":["旅行"],"methods":["Travel card"],"min":"10.00","max":"","keyword":"","sort":"newest"}}]';
 p:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','options.custom','expectedVersion',0,'month',null,'value',opts);
 r:=public.finance_v3_apply_settings_operation(p);
 if public.finance_v3_apply_settings_operation(p) is distinct from r then raise exception 'Exact retry mismatch';end if;
 begin perform public.finance_v3_apply_settings_operation(p||jsonb_build_object('operationId',gen_random_uuid(),'expectedVersion',1,'value',jsonb_set(opts,'{expenseMethods}','["X","X"]')));raise exception 'Duplicate accepted';exception when raise_exception then if sqlerrm='Duplicate accepted' then raise;end if;end;
 p:=p||jsonb_build_object('operationId',gen_random_uuid(),'kind','goals.savings','expectedVersion',1,'value',goals);
 perform public.finance_v3_apply_settings_operation(p);
 begin perform public.finance_v3_apply_settings_operation(p||jsonb_build_object('operationId',gen_random_uuid()));raise exception 'Stale accepted';exception when serialization_failure then null;end;
 p:=p||jsonb_build_object('operationId',gen_random_uuid(),'kind','filters.saved','expectedVersion',2,'value',filters);
 perform public.finance_v3_apply_settings_operation(p);
 if not exists(select 1 from public.user_settings where user_id=own and version=3 and custom_options=opts and savings_goals=goals and saved_filters=filters) then raise exception 'Settings mismatch';end if;
 if exists(select 1 from public.records where user_id=own) or exists(select 1 from public.transfers where user_id=own) then raise exception 'Metadata generated money';end if;
 if (public.finance_v3_snapshot(own)->'counts'->>'settingsOperations')::int<>3 then raise exception 'Incomplete receipts';end if;
end $$;
select set_config('request.jwt.claim.sub','e3500000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.user_settings) or exists(select 1 from public.finance_v3_settings_operations) then raise exception 'Cross owner settings exposed';end if;end $$;
select 'Preferences, savings goals, saved filters, CAS, exact retry, no money mutations and RLS passed' as verified;
rollback;

-- TEST only, synthetic fixtures, transaction rolled back.
begin;
insert into auth.users(id,email) values('d8000000-0000-4000-8000-000000000001','v3-settings-a@example.invalid'),('d8000000-0000-4000-8000-000000000002','v3-settings-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','d8000000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid();p jsonb;q jsonb;r jsonb;historical jsonb;initial_count bigint;s jsonb;
begin
 select count(*) into initial_count from public.records where user_id=own;
 p:=jsonb_build_object('ownerId',own,'operationId','d8000000-0000-4000-8000-000000000011','kind','budget.month','expectedVersion',0,'month','2026-12','value',jsonb_build_object('饮食','300.00','交通','100.00'));
 r:=public.finance_v3_apply_settings_operation(p);
 if r->'result'->>'version'<>'1' or r->'result'->'value' is distinct from p->'value' then raise exception 'Monthly budget create mismatch';end if;
 historical:=r;
 if public.finance_v3_apply_settings_operation(p) is distinct from r then raise exception 'Monthly budget exact replay failed';end if;
 begin perform public.finance_v3_apply_settings_operation(p||'{"value":{"饮食":"1.00"}}');raise exception 'Operation overwrite accepted';exception when unique_violation then null;end;
 q:=p||jsonb_build_object('operationId','d8000000-0000-4000-8000-000000000012','expectedVersion',1,'value',jsonb_build_object('饮食','400.00'));
 r:=public.finance_v3_apply_settings_operation(q);
 if r->'result'->>'version'<>'2' or public.finance_v3_apply_settings_operation(p) is distinct from historical then raise exception 'Monthly budget history changed';end if;
 begin perform public.finance_v3_apply_settings_operation(q||jsonb_build_object('operationId','d8000000-0000-4000-8000-000000000013'));raise exception 'Stale month update accepted';exception when serialization_failure then null;end;
 p:=jsonb_build_object('ownerId',own,'operationId','d8000000-0000-4000-8000-000000000021','kind','budget.template','expectedVersion',0,'month',null,'value',jsonb_build_object('饮食','600.00'));
 r:=public.finance_v3_apply_settings_operation(p);
 if r->'result'->>'version'<>'1' then raise exception 'Template version mismatch';end if;
 q:=jsonb_build_object('ownerId',own,'operationId','d8000000-0000-4000-8000-000000000022','kind','forecast.plans','expectedVersion',1,'month',null,'value',jsonb_build_array(jsonb_build_object('id','synthetic-plan','date','2026-12-20','amount',1200.50,'note','Synthetic')));
 r:=public.finance_v3_apply_settings_operation(q);
 if r->'result'->>'version'<>'2' or (select category_budgets from public.user_settings where user_id=own) is distinct from p->'value' then raise exception 'Expected income modified another setting';end if;
 if (select count(*) from public.records where user_id=own)<>initial_count then raise exception 'Expected income wrote a real record';end if;
 begin perform public.finance_v3_apply_settings_operation(q||jsonb_build_object('operationId','d8000000-0000-4000-8000-000000000023'));raise exception 'Stale global update accepted';exception when serialization_failure then null;end;
 begin perform public.finance_v3_apply_settings_operation(p||jsonb_build_object('operationId','d8000000-0000-4000-8000-000000000024','expectedVersion',2,'value','{"饮食":"1.001"}'::jsonb));raise exception 'Invalid precision accepted';exception when raise_exception then if sqlerrm='Invalid precision accepted' then raise;end if;end;
 s:=public.finance_v3_snapshot(own);
 if (s->'counts'->>'settingsOperations')::int<>4 or (s->'counts'->>'monthRows')::int<>1 or s->'sources'->'settingsRow'->>'version'<>'2' then raise exception 'Settings atomic snapshot mismatch';end if;
 if has_table_privilege('authenticated','public.finance_v3_settings_operations','UPDATE') or has_table_privilege('authenticated','public.finance_v3_settings_operations','DELETE') or has_function_privilege('anon','public.finance_v3_apply_settings_operation(jsonb)','EXECUTE') then raise exception 'Settings operation grants unsafe';end if;
end $$;
select set_config('request.jwt.claim.sub','d8000000-0000-4000-8000-000000000002',true);
do $$
begin
 if exists(select 1 from public.finance_v3_settings_operations) or exists(select 1 from public.monthly_budgets) or exists(select 1 from public.user_settings) then raise exception 'Cross-owner settings visible';end if;
 begin perform public.finance_v3_apply_settings_operation('{"ownerId":"d8000000-0000-4000-8000-000000000001","operationId":"d8000000-0000-4000-8000-000000000011"}');raise exception 'Cross-owner write accepted';exception when insufficient_privilege then null;end;
end $$;
select 'Settings atomic CAS, exact retry, old history, no real income, RLS isolation passed' as verified;
rollback;

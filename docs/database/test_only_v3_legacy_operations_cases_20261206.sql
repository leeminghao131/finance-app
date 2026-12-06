-- TEST only; synthetic users, rollback every financial row.
begin;
insert into auth.users(id,email) values('d9000000-0000-4000-8000-000000000001','v3-legacy-a@example.invalid'),('d9000000-0000-4000-8000-000000000002','v3-legacy-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','d9000000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid();p jsonb;q jsonb;r jsonb;orig jsonb;tid text;rid text;aid uuid:='d9000000-0000-4000-8000-000000000003';s jsonb;fxid bigint;
begin
 perform public.finance_v3_apply_activity_operation(jsonb_build_object('ownerId',own,'operationId','d9000000-0000-4000-8000-000000000004','activityId',aid,'expectedVersion',0,'kind','activity.plan','title','Synthetic trip','budgetMinor',100000,'plannedMonth','2027-06','plannedOn',null,'defaultCurrency','MYR','contactIds','[]'::jsonb));
 p:=jsonb_build_object('ownerId',own,'operationId','d9000000-0000-4000-8000-000000000011','kind','record.create','entityId',null,'expectedVersion',0,'value',jsonb_build_object('type','expense','amountMinor',2455,'category','饮食','method','BANK','note','Prepayment','date','2026-12-01'),'activityMode','explicit','activityId',aid,'activityVersion',1);
 r:=public.finance_v3_apply_legacy_operation(p);orig:=r;rid:=r->'result'->'after'->>'entityId';
 if (r->'result'->'after'->'value'->>'amountMinor')::numeric<>2455 or r->'result'->'after'->>'version'<>'1' or r->'result'->>'activityId'<>aid::text or not exists(select 1 from public.finance_activity_links where user_id=own and record_id=rid::bigint and activity_id=aid) then raise exception 'Record amount/Activity mismatch';end if;
 if public.finance_v3_apply_legacy_operation(p) is distinct from r or (select count(*) from public.records where user_id=own)<>1 then raise exception 'Lost ACK retry duplicated expense';end if;
 q:=p||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000012','kind','record.edit','entityId',rid,'expectedVersion',1,'value',(p->'value')||'{"amountMinor":10000,"note":"Edit"}','activityMode',null,'activityId',null,'activityVersion',null);
 r:=public.finance_v3_apply_legacy_operation(q);
 if (r->'result'->'after'->'value'->>'amountMinor')::numeric<>10000 or r->'result'->'after'->>'entityId'<>rid or r->'result'->'after'->>'version'<>'2' or public.finance_v3_apply_legacy_operation(p) is distinct from orig then raise exception 'Edit changed ID or old receipt';end if;
 begin perform public.finance_v3_apply_legacy_operation(q||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000013'));raise exception 'Stale edit accepted';exception when serialization_failure then null;end;
 q:=q||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000014','kind','record.trash','expectedVersion',2,'value',null);
 r:=public.finance_v3_apply_legacy_operation(q);
 if (r->'result'->'after'->>'deleted')::boolean is not true or r->'result'->'before'->'value' is distinct from r->'result'->'after'->'value' then raise exception 'Trash modified financial data';end if;
 q:=q||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000015','kind','record.restore','expectedVersion',3);
 r:=public.finance_v3_apply_legacy_operation(q);
 if (r->'result'->'after'->>'deleted')::boolean is not false or r->'result'->'before'->'value' is distinct from r->'result'->'after'->'value' or r->'result'->'after'->>'version'<>'4' then raise exception 'Restore mismatch';end if;
 p:=p||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000016','activityVersion',2);
 begin perform public.finance_v3_apply_legacy_operation(p);raise exception 'Stale Activity accepted';exception when serialization_failure then null;end;
 if (select count(*) from public.records where user_id=own)<>1 then raise exception 'Failed Activity association left partial record';end if;
 p:=jsonb_build_object('ownerId',own,'operationId','d9000000-0000-4000-8000-000000000021','kind','transfer.create','entityId',null,'expectedVersion',0,'value',jsonb_build_object('amountMinor',2500,'fromMethod','BANK','toMethod','TNG','note','Move','date','2026-12-02'),'activityMode',null,'activityId',null,'activityVersion',null);
 r:=public.finance_v3_apply_legacy_operation(p);tid:=r->'result'->'after'->>'entityId';
 if public.finance_v3_apply_legacy_operation(p) is distinct from r then raise exception 'Transfer replay mismatch';end if;
 q:=p||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000022','kind','transfer.edit','entityId',tid,'expectedVersion',1,'value',(p->'value')||'{"amountMinor":5000}');
 r:=public.finance_v3_apply_legacy_operation(q);
 if (r->'result'->'after'->'value'->>'amountMinor')::numeric<>5000 or r->'result'->'after'->>'entityId'<>tid then raise exception 'Transfer edit mismatch';end if;
 q:=q||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000023','kind','transfer.trash','expectedVersion',2,'value',null);
 r:=public.finance_v3_apply_legacy_operation(q);
 if (r->'result'->'after'->>'deleted')::boolean is not true then raise exception 'Transfer trash failed';end if;
 q:=q||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000024','kind','transfer.restore','expectedVersion',3);
 r:=public.finance_v3_apply_legacy_operation(q);
 if (r->'result'->'after'->>'deleted')::boolean is not false then raise exception 'Transfer restore failed';end if;
 begin perform public.finance_v3_apply_legacy_operation(p||jsonb_build_object('operationId','d9000000-0000-4000-8000-000000000025','value',(p->'value')||'{"toMethod":"DEBIT CARD"}'));raise exception 'Same-account transfer accepted';exception when raise_exception then if sqlerrm='Same-account transfer accepted' then raise;end if;end;
 insert into public.records(user_id,type,amount,category,method,note,date,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider) values(own,'expense',10,'交通','BANK','','2026-12-01','CNY',20,0.5,'2026-12-01','frankfurter-v2') returning id into fxid;
 p:=jsonb_build_object('ownerId',own,'operationId','d9000000-0000-4000-8000-000000000031','kind','record.edit','entityId',fxid::text,'expectedVersion',1,'value',jsonb_build_object('type','expense','amountMinor',100,'category','交通','method','BANK','note','','date','2026-12-01'),'activityMode',null,'activityId',null,'activityVersion',null);
 begin perform public.finance_v3_apply_legacy_operation(p);raise exception 'FX was overwritten';exception when raise_exception then if sqlerrm='FX was overwritten' then raise;end if;end;
 if not exists(select 1 from public.records where user_id=own and id=fxid and amount=10 and fx_amount=20 and fx_rate=0.5 and version=1) then raise exception 'FX changed';end if;
 s:=public.finance_v3_snapshot(own);
 if (s->'counts'->>'legacyOperations')::int<>8 or (s->'counts'->>'records')::int<>2 or (s->'counts'->>'transfers')::int<>1 then raise exception 'Atomic legacy authority count mismatch';end if;
 if has_table_privilege('authenticated','public.finance_v3_legacy_operations','UPDATE') or has_table_privilege('authenticated','public.finance_v3_legacy_operations','DELETE') or has_function_privilege('anon','public.finance_v3_apply_legacy_operation(jsonb)','EXECUTE') then raise exception 'Legacy grants unsafe';end if;
end $$;
select set_config('request.jwt.claim.sub','d9000000-0000-4000-8000-000000000002',true);
do $$
begin
 if exists(select 1 from public.finance_v3_legacy_operations) or exists(select 1 from public.records) or exists(select 1 from public.transfers) then raise exception 'Cross-owner data visible';end if;
 begin perform public.finance_v3_apply_legacy_operation('{"ownerId":"d9000000-0000-4000-8000-000000000001","operationId":"d9000000-0000-4000-8000-000000000011"}');raise exception 'Cross-owner operation accepted';exception when insufficient_privilege then null;end;
end $$;
select 'Legacy record and transfer CAS, exact retry, atomic Activity, soft deletion, FX protection and owner RLS passed' as verified;
rollback;

-- TEST only. Synthetic users, no committed test financial rows.
begin;
insert into auth.users(id,email) values('d9070000-0000-4000-8000-000000000001','v3-fx-parity-a@example.invalid'),('d9070000-0000-4000-8000-000000000002','v3-fx-parity-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','d9070000-0000-4000-8000-000000000001',true);
do $test$
declare own uuid:=auth.uid();other uuid:='d9070000-0000-4000-8000-000000000002';aid uuid:='d9070000-0000-4000-8000-000000000003';p jsonb;q jsonb;r jsonb;original jsonb;fx jsonb;rid bigint;state jsonb;edit_receipt jsonb;bad jsonb;
begin
 if public.finance_v3_ordinary_fx_capability(own) is not true or public.finance_v3_ordinary_fx_capability(other) is not false then raise exception 'Capability owner mismatch';end if;
 if has_function_privilege('anon','public.finance_v3_ordinary_fx_capability(uuid)','EXECUTE') then raise exception 'Anonymous capability grant';end if;
 perform public.finance_v3_apply_activity_operation(jsonb_build_object('ownerId',own,'operationId','d9070000-0000-4000-8000-000000000004','activityId',aid,'expectedVersion',0,'kind','activity.plan','title','Synthetic FX trip','budgetMinor',100000,'plannedMonth','2027-06','plannedOn',null,'defaultCurrency','CNY','contactIds','[]'::jsonb));
 fx:=jsonb_build_object('currency','CNY','foreignAmount','100','rate','0.6','rateDate','2026-12-01','provider','frankfurter-v2');
 p:=jsonb_build_object('ownerId',own,'operationId','d9070000-0000-4000-8000-000000000011','kind','record.create','entityId',null,'expectedVersion',0,'value',jsonb_build_object('type','expense','amountMinor',6000,'category','饮食','method','BANK','note','Synthetic FX only','date','2026-12-01','fx',fx),'activityMode','explicit','activityId',aid,'activityVersion',1);
 r:=public.finance_v3_apply_legacy_operation(p);original:=r;rid:=(r->'result'->'after'->>'entityId')::bigint;
 if r->'result'->'fxAfter' is distinct from fx or r->'result'->'fxBefore' is distinct from 'null'::jsonb or not exists(select 1 from public.records where user_id=own and id=rid and amount=60 and fx_currency='CNY' and fx_amount=100 and fx_rate=0.6 and version=1) or not exists(select 1 from public.finance_activity_links where user_id=own and record_id=rid and activity_id=aid) then raise exception 'FX create or Activity mismatch';end if;
 if public.finance_v3_apply_legacy_operation(p) is distinct from original or (select count(*) from public.records where user_id=own)<>1 then raise exception 'FX retry duplicated';end if;
 begin perform public.finance_v3_apply_legacy_operation(p||jsonb_build_object('value',(p->'value')||jsonb_build_object('note','Different payload')));raise exception 'Changed payload accepted';exception when others then if sqlerrm='Changed payload accepted' then raise;end if;end;
 q:=p||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000012','kind','record.edit','entityId',rid::text,'expectedVersion',1,'value',(p->'value')||jsonb_build_object('amountMinor',7200,'fx',fx||'{"foreignAmount":"120"}'),'activityMode',null,'activityId',null,'activityVersion',null);
 r:=public.finance_v3_apply_legacy_operation(q);edit_receipt:=r;
 if r->'result'->'fxBefore' is distinct from fx or r->'result'->'fxAfter' is distinct from (fx||'{"foreignAmount":"120"}') or r->'result'->'after'->>'entityId'<>rid::text or not exists(select 1 from public.records where user_id=own and id=rid and amount=72 and fx_amount=120 and version=2) then raise exception 'FX edit mismatch';end if;
 if public.finance_v3_apply_legacy_operation(q) is distinct from edit_receipt or public.finance_v3_apply_legacy_operation(p) is distinct from original then raise exception 'FX receipt replay mismatch';end if;
 begin perform public.finance_v3_apply_legacy_operation(q||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000013'));raise exception 'Stale FX accepted';exception when serialization_failure then null;end;
 bad:=q||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000014','expectedVersion',2,'value',(q->'value')||jsonb_build_object('amountMinor',8400,'fx',fx||'{"foreignAmount":"120","rate":"0.7"}'));
 begin perform public.finance_v3_apply_legacy_operation(bad);raise exception 'Locked FX rate changed';exception when others then if sqlerrm='Locked FX rate changed' then raise;end if;end;
 bad:=q||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000015','expectedVersion',2,'value',(q->'value')||'{"amountMinor":720}');
 begin perform public.finance_v3_apply_legacy_operation(bad);raise exception 'Wrong MYR equivalent accepted';exception when others then if sqlerrm='Wrong MYR equivalent accepted' then raise;end if;end;
 bad:=q||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000016','expectedVersion',2,'value',(q->'value')-'fx');
 begin perform public.finance_v3_apply_legacy_operation(bad);raise exception 'FX lost';exception when others then if sqlerrm='FX lost' then raise;end if;end;
 q:=q||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000017','expectedVersion',2,'value',(q->'value')||jsonb_build_object('date','2026-12-02','amountMinor',7800,'fx',fx||'{"foreignAmount":"120","rate":"0.65","rateDate":"2026-12-02"}'));
 r:=public.finance_v3_apply_legacy_operation(q);
 if not exists(select 1 from public.records where user_id=own and id=rid and amount=78 and fx_amount=120 and fx_rate=0.65 and version=3) then raise exception 'FX date edit mismatch';end if;
 q:=q||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000018','kind','record.trash','expectedVersion',3,'value',null);
 perform public.finance_v3_apply_legacy_operation(q);
 q:=q||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000019','kind','record.restore','expectedVersion',4);
 perform public.finance_v3_apply_legacy_operation(q);
 if not exists(select 1 from public.records where user_id=own and id=rid and deleted_at is null and amount=78 and fx_currency='CNY' and fx_rate=0.65 and version=5) then raise exception 'FX restore changed financial data';end if;
 p:=p||jsonb_build_object('operationId','d9070000-0000-4000-8000-000000000020','value',(p->'value')||'{"type":"income","category":"Salary"}','activityMode',null,'activityId',null,'activityVersion',null);
 perform public.finance_v3_apply_legacy_operation(p);
 if (select count(*) from public.records where user_id=own)<>2 or not exists(select 1 from public.records where user_id=own and type='income' and amount=60 and fx_currency='CNY') then raise exception 'FX income mismatch';end if;
 state:=public.finance_v3_snapshot(own);
 if (state->'counts'->>'records')::int<>2 or (state->'counts'->>'legacyOperations')::int<>6 then raise exception 'FX atomic snapshot mismatch';end if;
end $test$;
select set_config('request.jwt.claim.sub','d9070000-0000-4000-8000-000000000002',true);
do $test$
begin
 if exists(select 1 from public.records) or exists(select 1 from public.finance_v3_legacy_operations) then raise exception 'Cross owner FX visibility';end if;
 begin perform public.finance_v3_apply_legacy_operation('{"ownerId":"d9070000-0000-4000-8000-000000000001","operationId":"d9070000-0000-4000-8000-000000000011"}');raise exception 'Cross owner FX accepted';exception when insufficient_privilege then null;end;
end $test$;
select 'FX create expense/income, Activity, exact replay, changed payload, CAS, locked rate, MYR precision, date edit, soft delete/restore, snapshot and owner RLS passed' as verified;
rollback;

-- TEST ONLY: synthetic identities and all financial fixtures roll back.
begin;
insert into auth.users(id,aud,role,email,created_at,updated_at) values
('d6000000-0000-4000-8000-000000000001','authenticated','authenticated','v3-debt-a@example.invalid',now(),now()),
('d6000000-0000-4000-8000-000000000002','authenticated','authenticated','v3-debt-b@example.invalid',now(),now());
do $$ begin
 if has_table_privilege('anon','public.finance_v3_debt_events','SELECT') or
 has_table_privilege('authenticated','public.finance_v3_debt_events','UPDATE') or
 has_table_privilege('authenticated','public.finance_v3_debt_events','DELETE') or
 has_table_privilege('authenticated','public.finance_v3_debt_events','TRUNCATE') or
 has_column_privilege('authenticated','public.finance_v3_debt_events','user_id','INSERT') or
 has_column_privilege('authenticated','public.finance_v3_debt_events','sequence','INSERT') or
 has_function_privilege('anon','public.finance_v3_append_debt_event(jsonb)','EXECUTE') then raise exception 'Unsafe grants';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','d6000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"d6000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
declare
 own text:='d6000000-0000-4000-8000-000000000001'; friend text:='d6000000-0000-4000-8000-000000000003';
 splitid text:='d6000000-0000-4000-8000-000000000005'; payid text:='d6000000-0000-4000-8000-000000000006';
 dk text; p jsonb; e jsonb; r jsonb; second jsonb; rev jsonb; failed boolean; n integer;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic debt contact');
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',splitid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic','totalMinor',20000,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"custom","allocations":[{"participantId":"self","minor":6000},{"participantId":"d6000000-0000-4000-8000-000000000003","minor":14000}]}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',payid,'payerId','self','minor',20000,'methodId','BANK')),'funding',jsonb_build_array(jsonb_build_object('paymentId',payid,'participantId','self','minor',6000),jsonb_build_object('paymentId',payid,'participantId',friend,'minor',14000)));
 perform public.finance_v3_create_split('d6000000-0000-4000-8000-000000000004',p);
 dk:='split:'||splitid||':debt:'||friend||':receivable';
 e:=jsonb_build_object('id','d6000000-0000-4000-8000-000000000011','operationId','d6000000-0000-4000-8000-000000000012','sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-05','currency','MYR','kind','settlement','direction','receivable','method','BANK','cashMinor',5000,'allocations',jsonb_build_array(jsonb_build_object('debtKey',dk,'minor',5000,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null);
 r:=public.finance_v3_append_debt_event(e);
 if r->>'status'<>'committed' or r->'payload' is distinct from e or public.finance_v3_append_debt_event(e) is distinct from r then raise exception 'Receipt or replay mismatch';end if;
 begin perform public.finance_v3_append_debt_event(e||'{"method":"CASH"}');raise exception 'Conflicting retry accepted';
 exception when unique_violation then null;end;
 second:=e||jsonb_build_object('id','d6000000-0000-4000-8000-000000000013','operationId','d6000000-0000-4000-8000-000000000014','sequence',2,'cashMinor',9000,'allocations',jsonb_build_array(jsonb_build_object('debtKey',dk,'minor',9000,'expectedVersion',2)));
 failed:=false;
 begin insert into public.finance_v3_debt_events(payload) values(second||jsonb_build_object('cashMinor',9001,'allocations',jsonb_build_array(jsonb_build_object('debtKey',dk,'minor',9001,'expectedVersion',2))));
 exception when others then if sqlerrm not like '%overpayment%' then raise;end if;failed:=true;end;
 if not failed then raise exception 'Overpayment accepted';end if;
 begin perform public.finance_v3_append_debt_event(second||jsonb_build_object('allocations',jsonb_build_array(jsonb_build_object('debtKey',dk,'minor',9000,'expectedVersion',1))));raise exception 'Stale debt version accepted';
 exception when serialization_failure then null;end;
 failed:=false;
 begin perform public.finance_v3_append_debt_event(second||'{"cashMinor":8999}');
 exception when others then if sqlerrm not like '%cash/direction%' then raise;end if;failed:=true;end;
 if not failed then raise exception 'Cash mismatch accepted';end if;
 if (public.finance_v3_append_debt_event(second)->>'sequence')<>'2' then raise exception 'Second settlement failed';end if;
 rev:=second||jsonb_build_object('id','d6000000-0000-4000-8000-000000000015','operationId','d6000000-0000-4000-8000-000000000016','sequence',3,'kind','reverse','cashMinor',-5000,'reversesEventId',e->>'id','allocations',jsonb_build_array(jsonb_build_object('debtKey',dk,'minor',5000,'expectedVersion',3)));
 if (public.finance_v3_append_debt_event(rev)->>'sequence')<>'3' then raise exception 'Reversal failed';end if;
 failed:=false;
 begin perform public.finance_v3_append_debt_event(rev||jsonb_build_object('id','d6000000-0000-4000-8000-000000000017','operationId','d6000000-0000-4000-8000-000000000018','sequence',4,'allocations',jsonb_build_array(jsonb_build_object('debtKey',dk,'minor',5000,'expectedVersion',4))));
 exception when others then if sqlerrm not like '%repeated reversal%' then raise;end if;failed:=true;end;
 if not failed then raise exception 'Repeated reversal accepted';end if;
 if (select count(*) from public.finance_v3_debt_events)<>3 or (select sum((payload->>'cashMinor')::bigint) from public.finance_v3_debt_events)<>9000 then raise exception 'Invalid atomic settlement history';end if;
end $$;
select set_config('request.jwt.claim.sub','d6000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"d6000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$ begin
 if exists(select 1 from public.finance_v3_debt_events) then raise exception 'Cross owner debt read';end if;
 begin perform public.finance_v3_append_debt_event('{"ownerId":"d6000000-0000-4000-8000-000000000001","operationId":"d6000000-0000-4000-8000-000000000012"}');raise exception 'Cross owner retry accepted';
 exception when insufficient_privilege then null;end;
end $$;
reset role;
select 'MYR debt append, partial/full repayment, lost ACK, conflicts, reversal, grants and owner isolation passed' as result;
rollback;

-- TEST ONLY synthetic fixtures; all data rolled back.
begin;
insert into auth.users(id,email) values('db000000-0000-4000-8000-000000000001','v3-refund-a@example.invalid'),('db000000-0000-4000-8000-000000000002','v3-refund-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','db000000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text; friend text:='db000000-0000-4000-8000-000000000003';sid text:='db000000-0000-4000-8000-000000000010';pid text:='db000000-0000-4000-8000-000000000011';rid text:='db000000-0000-4000-8000-000000000030';p jsonb;r jsonb;original jsonb;settled jsonb;first jsonb;q jsonb;d jsonb;s jsonb;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic bill','totalMinor',20000,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','minor',20000,'methodId','BANK')),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId','self','minor',10000),jsonb_build_object('paymentId',pid,'participantId',friend,'minor',10000)),'activityMode','exclude','activityId',null,'activityVersion',null);
 original:=public.finance_v3_create_split('db000000-0000-4000-8000-000000000012',p);
 d:=jsonb_build_object('id','db000000-0000-4000-8000-000000000020','operationId','db000000-0000-4000-8000-000000000021','sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','settlement','direction','receivable','method','BANK','cashMinor',10000,'allocations',jsonb_build_array(jsonb_build_object('debtKey','split:'||sid||':debt:'||friend||':receivable','minor',10000,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null);
 settled:=public.finance_v3_append_debt_event(d);
 p:=jsonb_build_object('ownerId',own,'operationId','db000000-0000-4000-8000-000000000031','kind','refund.create','refundId',rid,'splitId',sid,'expectedVersion',0,'date','2026-12-03','currency','MYR','originalMinor',8000,'totalMinor',8000,'recipientId','self','method','BANK','shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',4000),jsonb_build_object('participantId',friend,'minor',4000)),'note','Partial refund after full settlement');
 first:=public.finance_v3_create_refund(p);
 if first->'computed' is distinct from '{"personalExpenseMinor":-4000,"cashMinor":8000,"receivableMinor":0,"payableMinor":4000,"obligations":[{"contactId":"db000000-0000-4000-8000-000000000003","direction":"payable","minor":4000}]}'::jsonb then raise exception 'Refund calculation mismatch';end if;
 if public.finance_v3_create_refund(p) is distinct from first or public.finance_v3_append_debt_event(d) is distinct from settled then raise exception 'Refund/settlement replay mismatch';end if;
 begin perform public.finance_v3_create_refund(p||'{"note":"Changed"}');raise exception 'Refund retry overwritten';exception when unique_violation then null;end;
 begin perform public.finance_v3_create_refund(p||jsonb_build_object('operationId','db000000-0000-4000-8000-000000000032','refundId','db000000-0000-4000-8000-000000000033'));raise exception 'Stale refund accepted';exception when serialization_failure then null;end;
 q:=p||jsonb_build_object('operationId','db000000-0000-4000-8000-000000000034','refundId','db000000-0000-4000-8000-000000000035','expectedVersion',1,'originalMinor',14000,'totalMinor',14000,'shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',7000),jsonb_build_object('participantId',friend,'minor',7000)));
 begin perform public.finance_v3_create_refund(q);raise exception 'Excess refund accepted';exception when raise_exception then if sqlerrm not like '%exceeds original%' then raise;end if;end;
 q:=q||jsonb_build_object('originalMinor',12000,'totalMinor',12000,'recipientId',friend,'method',null,'shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',6000),jsonb_build_object('participantId',friend,'minor',6000)));
 r:=public.finance_v3_create_refund(q);
 if (r->'computed'->>'cashMinor')::bigint<>0 or (r->'computed'->>'personalExpenseMinor')::bigint<>-6000 or (r->'computed'->>'receivableMinor')::bigint<>6000 then raise exception 'Friend refund mismatch';end if;
 -- Refund-generated debts may be settled or explicitly offset. No auto netting.
 d:=d||jsonb_build_object('id','db000000-0000-4000-8000-000000000040','operationId','db000000-0000-4000-8000-000000000041','sequence',2,'date','2026-12-04','kind','offset','direction',null,'method',null,'cashMinor',0,'allocations',jsonb_build_array(jsonb_build_object('debtKey','refund:'||rid||':debt:'||friend||':payable','minor',4000,'expectedVersion',1),jsonb_build_object('debtKey','refund:'||(q->>'refundId')||':debt:'||friend||':receivable','minor',4000,'expectedVersion',1)));
 perform public.finance_v3_append_debt_event(d);
 perform public.finance_v3_apply_debt_state(jsonb_build_object('ownerId',own,'operationId','db000000-0000-4000-8000-000000000042','kind','debt.state','debtKey','refund:'||(q->>'refundId')||':debt:'||friend||':receivable','expectedVersion',0,'dueDate','2026-12-06','readRevision',null));
 if (select (payload->>'totalMinor')::bigint from public.finance_v3_splits where user_id=own::uuid and id=sid::uuid)<>20000 or (select count(*) from public.finance_v3_refunds where user_id=own::uuid)<>2 or (select count(*) from public.records where user_id=own::uuid)<>0 then raise exception 'Refund rewrote original bill or duplicated legacy transaction';end if;
 s:=public.finance_v3_snapshot(own::uuid);
 if (s->'counts'->>'refunds')::int<>2 or (s->'counts'->>'debtEvents')::int<>2 then raise exception 'Incomplete refund snapshot';end if;
 if has_function_privilege('anon','public.finance_v3_create_refund(jsonb)','EXECUTE') or has_table_privilege('authenticated','public.finance_v3_refunds','UPDATE') or has_table_privilege('authenticated','public.finance_v3_refunds','DELETE') then raise exception 'Unsafe refund grants';end if;
end $$;
select set_config('request.jwt.claim.sub','db000000-0000-4000-8000-000000000002',true);
do $$ begin
 if exists(select 1 from public.finance_v3_refunds) then raise exception 'Cross-owner refunds visible';end if;
 begin perform public.finance_v3_debt_origin('refund:db000000-0000-4000-8000-000000000030:debt:db000000-0000-4000-8000-000000000003:payable');raise exception 'Cross-owner refund debt visible';exception when insufficient_privilege then null;end;
end $$;
select 'Refund partial/full, after settlement, actual recipient, caps, offset, reminder, immutable history and RLS passed' as verified;
rollback;

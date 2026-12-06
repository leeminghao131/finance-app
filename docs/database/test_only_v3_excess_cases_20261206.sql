-- TEST ONLY. Synthetic accounts; all writes rolled back.
begin;
insert into auth.users(id,email) values('dc000000-0000-4000-8000-000000000001','v3-excess-a@example.invalid'),('dc000000-0000-4000-8000-000000000002','v3-excess-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','dc000000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text; friend text:='dc000000-0000-4000-8000-000000000003';sid text:='dc000000-0000-4000-8000-000000000010';pid text:='dc000000-0000-4000-8000-000000000011';p jsonb;d jsonb;q jsonb;r jsonb;key text;parent text;child text;choice text;seq bigint:=1;ver bigint:=1;extra text;id1 text;id2 text;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic bill','totalMinor',20000,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','minor',20000,'methodId','BANK')),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId','self','minor',10000),jsonb_build_object('paymentId',pid,'participantId',friend,'minor',10000)),'activityMode','exclude','activityId',null,'activityVersion',null);
 perform public.finance_v3_create_split('dc000000-0000-4000-8000-000000000012',p);
 key:='split:'||sid||':debt:'||friend||':receivable';
 foreach choice in array array['refundable','gift','credit','rounding'] loop
  parent:=gen_random_uuid()::text;
  d:=jsonb_build_object('id',parent,'operationId',gen_random_uuid()::text,'sequence',seq,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','settlement','direction','receivable','method','BANK','cashMinor',10500,'allocations',jsonb_build_array(jsonb_build_object('debtKey',key,'minor',10000,'expectedVersion',ver)),'allowCrossActivity',false,'reversesEventId',null,'excess',jsonb_build_object('minor',500,'disposition',choice,'activityId',null));
  begin perform public.finance_v3_append_debt_event(d-'excess');raise exception 'Unclassified overpayment accepted';exception when raise_exception then if sqlerrm not like '%cash/direction mismatch%' then raise;end if;end;
  begin perform public.finance_v3_append_debt_event(d||'{"excess":{"minor":500,"disposition":"unknown","activityId":null}}');raise exception 'Invalid excess accepted';exception when raise_exception then if sqlerrm not like '%disposition required%' then raise;end if;end;
  r:=public.finance_v3_append_debt_event(d);
  if public.finance_v3_append_debt_event(d) is distinct from r then raise exception 'Excess replay mismatch';end if;
  extra:='overpayment:'||parent||':debt:'||friend||':payable';
  if choice in ('refundable','credit') then
   if (public.finance_v3_debt_origin(extra)->>'minor')::bigint<>500 then raise exception 'Wrong excess debt';end if;
   perform public.finance_v3_apply_debt_state(jsonb_build_object('ownerId',own,'operationId',gen_random_uuid()::text,'kind','debt.state','debtKey',extra,'expectedVersion',0,'dueDate','2026-12-06','readRevision',null));
  else
   begin perform public.finance_v3_debt_origin(extra);raise exception 'Gift created debt';exception when insufficient_privilege then null;end;
  end if;
  seq:=seq+1;ver:=ver+1;
  q:=(d-'excess')||jsonb_build_object('id',gen_random_uuid()::text,'operationId',gen_random_uuid()::text,'kind','reverse','cashMinor',-10500,'sequence',seq,'reversesEventId',parent,'allocations',jsonb_build_array(jsonb_build_object('debtKey',key,'minor',10000,'expectedVersion',ver)));
  perform public.finance_v3_append_debt_event(q);
  if choice in ('refundable','credit') and not (public.finance_v3_debt_origin(extra)->>'cancelled')::boolean then raise exception 'Excess debt not cancelled';end if;
  seq:=seq+1;ver:=ver+1;
 end loop;
 parent:=gen_random_uuid()::text;
 d:=d||jsonb_build_object('id',parent,'operationId',gen_random_uuid()::text,'sequence',seq,'allocations',jsonb_build_array(jsonb_build_object('debtKey',key,'minor',10000,'expectedVersion',ver)),'excess',jsonb_build_object('minor',500,'disposition','credit','activityId',null));
 perform public.finance_v3_append_debt_event(d);seq:=seq+1;ver:=ver+1;
 extra:='overpayment:'||parent||':debt:'||friend||':payable';child:=gen_random_uuid()::text;
 q:=(d-'excess')||jsonb_build_object('id',child,'operationId',gen_random_uuid()::text,'sequence',seq,'direction','payable','cashMinor',-500,'allocations',jsonb_build_array(jsonb_build_object('debtKey',extra,'minor',500,'expectedVersion',1)));
 perform public.finance_v3_append_debt_event(q);seq:=seq+1;
 p:=(d-'excess')||jsonb_build_object('id',gen_random_uuid()::text,'operationId',gen_random_uuid()::text,'kind','reverse','cashMinor',-10500,'sequence',seq,'reversesEventId',parent,'allocations',jsonb_build_array(jsonb_build_object('debtKey',key,'minor',10000,'expectedVersion',ver)));
 begin perform public.finance_v3_append_debt_event(p);raise exception 'Used excess reversed';exception when raise_exception then if sqlerrm not like '%Reverse applications%' then raise;end if;end;
 perform public.finance_v3_append_debt_event(q||jsonb_build_object('id',gen_random_uuid()::text,'operationId',gen_random_uuid()::text,'kind','reverse','sequence',seq,'cashMinor',500,'reversesEventId',child,'allocations',jsonb_build_array(jsonb_build_object('debtKey',extra,'minor',500,'expectedVersion',2))));
 seq:=seq+1;perform public.finance_v3_append_debt_event(p||jsonb_build_object('sequence',seq));
 if (select sum((payload->>'cashMinor')::bigint) from public.finance_v3_debt_events where user_id=own::uuid)<>0 then raise exception 'Reversal cash mismatch';end if;
 if exists(select 1 from public.records where user_id=own::uuid) then raise exception 'Duplicate legacy record';end if;
end $$;
select set_config('request.jwt.claim.sub','dc000000-0000-4000-8000-000000000002',true);
do $$ begin
 if exists(select 1 from public.finance_v3_debt_events) then raise exception 'Cross owner debt events visible';end if;
end $$;
select 'All four excess dispositions, immutable retry, reversal ordering, reminders, cash conservation and isolation passed' as verified;
rollback;

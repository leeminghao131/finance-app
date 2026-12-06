-- TEST ONLY. All synthetic owners and financial fixtures roll back.
begin;
insert into auth.users(id,email) values('e2100000-0000-4000-8000-000000000001','v3-native-batch-a@example.invalid'),('e2100000-0000-4000-8000-000000000002','v3-native-batch-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e2100000-0000-4000-8000-000000000001',true);
do $$
declare
 own text:=auth.uid()::text; friend text:='e2100000-0000-4000-8000-000000000003';
 sid text; pid text; payer text; dir text; p jsonb; base jsonb; e jsonb; r jsonb; rev jsonb; off jsonb;
 keys text[]:='{}'; books integer[]:=array[1800,900,700]; noms integer[]:=array[3000,2000,1000];
 before_rows jsonb; i integer; k text; expected integer;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic native batch friend');
 for i in 1..3 loop
  sid:=gen_random_uuid()::text;pid:=gen_random_uuid()::text;
  payer:=case when i=3 then friend else 'self' end;dir:=case when i=3 then 'payable' else 'receivable' end;
  p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic native batch','totalMinor',books[i]*2,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId',payer,'methodId',case when payer='self' then 'BANK' else null end,'minor',books[i]*2)),'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',books[i]),jsonb_build_object('paymentId',pid,'participantId','self','minor',books[i])),'activityMode','exclude','activityId',null,'activityVersion',null);
  perform public.finance_v3_create_split(gen_random_uuid(),p);
  k:='split:'||sid||':debt:'||friend||':'||dir;keys:=array_append(keys,k);
  base:=jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',i,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','denominate','direction',dir,'method',null,'cashMinor',0,'allocations',jsonb_build_array(jsonb_build_object('debtKey',k,'minor',books[i],'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null,'native',jsonb_build_object('currency','CNY','foreignMinor',noms[i],'confirmed',true));
  perform public.finance_v3_append_debt_event(base);
 end loop;
 select jsonb_agg(to_jsonb(s) order by s.id) into before_rows from public.finance_v3_splits s where s.user_id=own::uuid;
 e:=(base-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',4,'date','2026-12-03','kind','settlement','direction','receivable','method','BANK','cashMinor',1550,'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'minor',600,'expectedVersion',2),jsonb_build_object('debtKey',keys[2],'minor',900,'expectedVersion',2)),'native',jsonb_build_object('currency','CNY','confirmed',true,'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'foreignMinor',1000),jsonb_build_object('debtKey',keys[2],'foreignMinor',2000))));
 begin perform public.finance_v3_append_debt_event(jsonb_set(e,'{allocations,0,minor}','601'));raise exception 'Fake book release accepted';exception when raise_exception then if sqlerrm not like '%book release mismatch%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(e,'{native,allocations,0,debtKey}',to_jsonb(keys[2])));raise exception 'Wrong nominal mapping accepted';exception when raise_exception then if sqlerrm not like '%allocation identity%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(e,'{allocations,0,expectedVersion}','1'));raise exception 'Stale batch version accepted';exception when serialization_failure then null;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(e,'{native,allocations,1,foreignMinor}','2001'));raise exception 'Nominal overpayment accepted';exception when raise_exception then if sqlerrm not like '%exceeds outstanding%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(e,'{cashMinor}','0'));raise exception 'Zero actual settlement accepted';exception when raise_exception then if sqlerrm not like '%direction or cash%' then raise;end if;end;
 r:=public.finance_v3_append_debt_event(e);
 if r->'payload' is distinct from e or public.finance_v3_append_debt_event(e) is distinct from r then raise exception 'Batch receipt/retry mismatch';end if;
 rev:=(e-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',5,'kind','reverse','cashMinor',-1550,'reversesEventId',e->>'id','allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'minor',600,'expectedVersion',3),jsonb_build_object('debtKey',keys[2],'minor',900,'expectedVersion',3)));
 perform public.finance_v3_append_debt_event(rev);
 off:=e||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',6,'kind','offset','direction',null,'method',null,'cashMinor',0,'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'minor',600,'expectedVersion',4),jsonb_build_object('debtKey',keys[3],'minor',700,'expectedVersion',2)),'native',jsonb_build_object('currency','CNY','confirmed',true,'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'foreignMinor',1000),jsonb_build_object('debtKey',keys[3],'foreignMinor',1000))));
 begin perform public.finance_v3_append_debt_event(jsonb_set(off,'{native,allocations,0,foreignMinor}','999'));raise exception 'Unequal nominal offset accepted';exception when raise_exception then if sqlerrm not like '%book release mismatch%' and sqlerrm not like '%equal opposite nominal%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(off,'{cashMinor}','1'));raise exception 'Offset with cash accepted';exception when raise_exception then if sqlerrm not like '%without cash%' then raise;end if;end;
 r:=public.finance_v3_append_debt_event(off);if public.finance_v3_append_debt_event(off) is distinct from r then raise exception 'Offset replay mismatch';end if;
 rev:=(off-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',7,'kind','reverse','reversesEventId',off->>'id','allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'minor',600,'expectedVersion',5),jsonb_build_object('debtKey',keys[3],'minor',700,'expectedVersion',3)));
 perform public.finance_v3_append_debt_event(rev);
 -- All nominal balances restored. The original single-debt wire format must still work.
 e:=(base-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',8,'kind','settlement','direction','receivable','method','BANK','cashMinor',1800,'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'minor',1800,'expectedVersion',6)),'native',jsonb_build_object('currency','CNY','confirmed',true,'foreignMinor',3000));
 perform public.finance_v3_append_debt_event(e);
 if (select sum((payload->>'cashMinor')::bigint) from public.finance_v3_debt_events where user_id=own::uuid)<>1800 then raise exception 'Cash conservation failed';end if;
 for i in 1..3 loop
  expected:=case when i=1 then 1800 else 0 end;
  if (select coalesce(sum((a->>'minor')::bigint*case when e.payload->>'kind'='reverse' then -1 when e.payload->>'kind'='denominate' then 0 else 1 end),0) from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own::uuid and a->>'debtKey'=keys[i])<>expected then raise exception 'Per-debt book conservation failed';end if;
 end loop;
 if (select jsonb_agg(to_jsonb(s) order by s.id) from public.finance_v3_splits s where s.user_id=own::uuid) is distinct from before_rows or exists(select 1 from public.records where user_id=own::uuid) or (public.finance_v3_snapshot(own::uuid)->'counts'->>'debtEvents')::int<>8 then raise exception 'Original ledger changed or snapshot missing events';end if;
end $$;
select set_config('request.jwt.claim.sub','e2100000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_debt_events) then raise exception 'Cross owner event visible';end if;end $$;
select 'Native batch settlement, offset, exact reversals, single-format compatibility, conservation and RLS passed' as verified;
rollback;

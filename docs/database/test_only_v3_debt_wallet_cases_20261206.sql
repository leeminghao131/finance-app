-- TEST ONLY. All synthetic owners and financial fixtures roll back.
begin;
insert into auth.users(id,email) values('e3300000-0000-4000-8000-000000000001','v3-wallet-debt-a@example.invalid'),('e3300000-0000-4000-8000-000000000002','v3-wallet-debt-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3300000-0000-4000-8000-000000000001',true);
do $$
declare
 own text:=auth.uid()::text; friend text:='e3300000-0000-4000-8000-000000000003';
 sid text; pid text; payer text; dir text; p jsonb; base jsonb; e jsonb; r jsonb; rev jsonb; off jsonb;
 keys text[]:='{}'; books integer[]:=array[1800,900,700]; noms integer[]:=array[3000,2000,1000];
 before_rows jsonb; i integer; k text; expected integer; w jsonb; calc jsonb;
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
 w:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','wallet.acquire','currency','CNY','expectedVersion',0,'date','2026-12-02','foreignMinor',100000,'myrMinor',62000,'method','BANK','category',null,'note','Synthetic exchange','activityMode','exclude','activityId',null,'activityVersion',null);
 perform public.finance_v3_apply_wallet(w);
 e:=(base-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',4,'date','2026-12-03','kind','settlement','direction','payable','method','WALLET:CNY','cashMinor',-620,'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[3],'minor',700,'expectedVersion',2)),'native',jsonb_build_object('currency','CNY','confirmed',true,'foreignMinor',1000),'walletFunding',jsonb_build_object('expectedVersion',1));
 begin perform public.finance_v3_append_debt_event(jsonb_set(e,'{cashMinor}','-621'));raise exception 'Forged wallet cost accepted';exception when raise_exception then if sqlerrm not like '%weighted cost mismatch%' then raise;end if;end;
 begin perform public.finance_v3_append_debt_event(jsonb_set(e,'{walletFunding,expectedVersion}','0'));raise exception 'Stale wallet revision accepted';exception when serialization_failure then null;end;
 if (select count(*) from public.finance_v3_debt_events where user_id=own::uuid)<>3 or (select count(*) from public.finance_v3_wallet_events where user_id=own::uuid)<>1 then raise exception 'Atomic rollback failed';end if;
 r:=public.finance_v3_append_debt_event(e);if public.finance_v3_append_debt_event(e) is distinct from r then raise exception 'Wallet settlement retry mismatch';end if;
 select computed into calc from public.finance_v3_wallet_events where user_id=own::uuid and id=(e->>'id')::uuid;
 if calc->'after'->>'foreignMinor'<>'99000' or calc->'after'->>'costMinor'<>'61380' or calc->>'myrCashDeltaMinor'<>'0' or calc->>'personalExpenseMinor'<>'0' then raise exception 'Wallet payment mismatch';end if;
 rev:=(e-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',5,'kind','reverse','cashMinor',620,'reversesEventId',e->>'id','walletFunding',jsonb_build_object('expectedVersion',2),'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[3],'minor',700,'expectedVersion',3)));
 perform public.finance_v3_append_debt_event(rev);
 select computed into calc from public.finance_v3_wallet_events where user_id=own::uuid and id=(rev->>'id')::uuid;
 if calc->'after'->>'foreignMinor'<>'100000' or calc->'after'->>'costMinor'<>'62000' then raise exception 'Wallet payment reversal mismatch';end if;
 e:=e||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',6,'direction','receivable','cashMinor',650,'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'minor',600,'expectedVersion',2)),'walletFunding',jsonb_build_object('expectedVersion',3));
 perform public.finance_v3_append_debt_event(e);
 select computed into calc from public.finance_v3_wallet_events where user_id=own::uuid and id=(e->>'id')::uuid;
 if calc->'after'->>'foreignMinor'<>'101000' or calc->'after'->>'costMinor'<>'62650' then raise exception 'Wallet receipt mismatch';end if;
 rev:=(e-'native')||jsonb_build_object('id',gen_random_uuid(),'operationId',gen_random_uuid(),'sequence',7,'kind','reverse','cashMinor',-650,'reversesEventId',e->>'id','walletFunding',jsonb_build_object('expectedVersion',4),'allocations',jsonb_build_array(jsonb_build_object('debtKey',keys[1],'minor',600,'expectedVersion',3)));
 perform public.finance_v3_append_debt_event(rev);
 select computed into calc from public.finance_v3_wallet_events where user_id=own::uuid and id=(rev->>'id')::uuid;
 if calc->'after'->>'foreignMinor'<>'100000' or calc->'after'->>'costMinor'<>'62000' then raise exception 'Wallet receipt reversal mismatch';end if;
 if (public.finance_v3_snapshot(own::uuid)->'counts'->>'walletEvents')::int<>5 or (public.finance_v3_snapshot(own::uuid)->'counts'->>'debtEvents')::int<>7 or exists(select 1 from public.records where user_id=own::uuid) then raise exception 'Incomplete or duplicate wallet settlement';end if;
end $$;
select set_config('request.jwt.claim.sub','e3300000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_debt_events) or exists(select 1 from public.finance_v3_wallet_events) then raise exception 'Cross owner wallet debt visible';end if;end $$;
select 'Wallet debt outgoing/incoming, exact reversal, stale and forged cost rollback, retry and RLS passed' as verified;
rollback;

-- TEST ONLY: synthetic FX bills in transaction; rollback every fixture.
begin;
insert into auth.users(id,email) values('e3200000-0000-4000-8000-000000000001','v3-wallet-refund-a@example.invalid'),('e3200000-0000-4000-8000-000000000002','v3-wallet-refund-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3200000-0000-4000-8000-000000000001',true);
do $$
declare own text:=auth.uid()::text;friend text:='e3200000-0000-4000-8000-000000000003';sid text:='e3200000-0000-4000-8000-000000000010';pid text:='e3200000-0000-4000-8000-000000000011';pid2 text:='e3200000-0000-4000-8000-000000000012';op uuid:='e3200000-0000-4000-8000-000000000013';p jsonb;fx jsonb;ack jsonb;calc jsonb;bad jsonb;rp jsonb;d jsonb;fc jsonb;confirmed jsonb;new_id text;second jsonb;fx2 jsonb; refund_ack jsonb; q jsonb;
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic friend');
 fx:=jsonb_build_object('currency','CNY','rate','0.6','rateDate','2026-12-01','source','manual','settlementCurrency','MYR','totalMinor',10000,'rule','{"mode":"equal"}'::jsonb,
 'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',6000),jsonb_build_object('id',pid2,'payerId',friend,'methodId',null,'minor',4000)),
 'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',3000),jsonb_build_object('paymentId',pid,'participantId','self','minor',3000),jsonb_build_object('paymentId',pid2,'participantId',friend,'minor',2000),jsonb_build_object('paymentId',pid2,'participantId','self','minor',2000)),
 'costs',jsonb_build_array(jsonb_build_object('paymentId',pid,'status','actual','actualDebitMinor',3700,'feeMinor',100,'feeIncluded',false,'rule','{"mode":"equal"}'::jsonb),jsonb_build_object('paymentId',pid2,'status','estimated','actualDebitMinor',null,'feeMinor',0,'feeIncluded',false,'rule',null)));
 p:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId',sid,'expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic CNY','totalMinor',6200,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule',jsonb_build_object('mode','custom','allocations',jsonb_build_array(jsonb_build_object('participantId',friend,'minor',3100),jsonb_build_object('participantId','self','minor',3100))),
 'payments',jsonb_build_array(jsonb_build_object('id',pid,'payerId','self','methodId','BANK','minor',3800),jsonb_build_object('id',pid2,'payerId',friend,'methodId',null,'minor',2400)),
 'funding',jsonb_build_array(jsonb_build_object('paymentId',pid,'participantId',friend,'minor',1900),jsonb_build_object('paymentId',pid,'participantId','self','minor',1900),jsonb_build_object('paymentId',pid2,'participantId',friend,'minor',1200),jsonb_build_object('paymentId',pid2,'participantId','self','minor',1200)),
 'activityMode','exclude','activityId',null,'activityVersion',null,'fx',fx);
 perform public.finance_v3_verify_fx_split(p);
 ack:=public.finance_v3_create_split(op,p);
 if public.finance_v3_create_split(op,p) is distinct from ack then raise exception 'FX exact replay mismatch';end if;
 select computed into calc from public.finance_v3_splits where user_id=own::uuid and id=sid::uuid;
 if (calc->>'personalExpenseMinor')::bigint<>3100 or (calc->>'selfMerchantPaidMinor')::bigint<>3800 or (calc->>'receivableMinor')::bigint<>1900 or (calc->>'payableMinor')::bigint<>1200 then raise exception 'Incorrect FX ledger';end if;
 bad:=p||jsonb_build_object('splitId',gen_random_uuid()::text,'totalMinor',6201);
 begin perform public.finance_v3_create_split(gen_random_uuid(),bad);raise exception 'Tampered ledger accepted';exception when raise_exception then if sqlerrm not like '%disagrees%' then raise;end if;end;
 bad:=jsonb_set(p,'{fx,rateDate}','"2026-12-02"'::jsonb)||jsonb_build_object('splitId',gen_random_uuid()::text);
 begin perform public.finance_v3_create_split(gen_random_uuid(),bad);raise exception 'Future FX rate accepted';exception when raise_exception then if sqlerrm not like '%rate date%' then raise;end if;end;
 bad:=jsonb_set(p,'{fx,costs,0,feeIncluded}','true'::jsonb)||jsonb_build_object('splitId',gen_random_uuid()::text);
 begin perform public.finance_v3_create_split(gen_random_uuid(),bad);raise exception 'Duplicate fee accepted';exception when raise_exception then if sqlerrm not like '%disagrees%' then raise;end if;end;
 rp:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid()::text,'kind','refund.create','refundId',gen_random_uuid()::text,'splitId',sid,'expectedVersion',0,'date','2026-12-02','currency','MYR','originalMinor',100,'totalMinor',100,'recipientId','self','method','BANK','shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',100)),'note','Must not treat foreign original as MYR');
 begin perform public.finance_v3_create_refund(rp);raise exception 'Native MYR refund accepted for FX';exception when raise_exception then if sqlerrm not like '%outside original%' then raise;end if;end;
 if exists(select 1 from public.records where user_id=own::uuid) or (select count(*) from public.finance_v3_splits where user_id=own::uuid)<>1 then raise exception 'Unexpected duplicate ledger';end if;
 rp:=rp||jsonb_build_object('fx',jsonb_build_object('currency','CNY','originalShares',jsonb_build_array(jsonb_build_object('participantId','self','minor',200))),'originalMinor',200);
 begin perform public.finance_v3_create_refund(rp);raise exception 'Unconfirmed FX refund accepted';exception when raise_exception then if sqlerrm not like '%Confirm every%' then raise;end if;end;
 -- Settle the original estimated payable before confirmation. Do not rewrite it.
 d:=jsonb_build_object('id',gen_random_uuid()::text,'operationId',gen_random_uuid()::text,'sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-02','currency','MYR','kind','settlement','direction','payable','method','BANK','cashMinor',-1200,'allocations',jsonb_build_array(jsonb_build_object('debtKey','split:'||sid||':debt:'||friend||':payable','minor',1200,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null);
 perform public.finance_v3_append_debt_event(d);
 fc:=jsonb_build_object('ownerId',own,'operationId',gen_random_uuid()::text,'kind','fx.confirm','confirmationId',gen_random_uuid()::text,'splitId',sid,'paymentId',pid2,'date','2026-12-03','actualDebitMinor',2100,'feeMinor',0,'feeIncluded',true,'rule','{"mode":"equal"}'::jsonb);
 confirmed:=public.finance_v3_confirm_fx(fc);
 if confirmed->'computed' is distinct from jsonb_build_object('referenceMinor',2400,'actualMinor',2100,'merchantCostMinor',-300,'personalExpenseMinor',-150,'cashMinor',0,'method',null,'payerId',friend,'deltaShares',jsonb_build_array(jsonb_build_object('participantId',friend,'minor',-150),jsonb_build_object('participantId','self','minor',-150)),'obligations',jsonb_build_array(jsonb_build_object('contactId',friend,'direction','receivable','minor',150)),'receivableMinor',150,'payableMinor',0) then raise exception 'Wrong friend FX confirmation';end if;
 if public.finance_v3_confirm_fx(fc) is distinct from confirmed then raise exception 'FX confirmation exact replay mismatch';end if;
 begin perform public.finance_v3_confirm_fx(fc||jsonb_build_object('operationId',gen_random_uuid()::text,'confirmationId',gen_random_uuid()::text));raise exception 'Double FX confirmation accepted';exception when serialization_failure then null;end;
 begin perform public.finance_v3_confirm_fx(fc||'{"actualDebitMinor":2200}');raise exception 'Conflicting FX confirmation accepted';exception when unique_violation then null;end;
 if (select payload from public.finance_v3_splits where user_id=own::uuid and id=sid::uuid) is distinct from p or (select payload from public.finance_v3_debt_events where user_id=own::uuid and id=(d->>'id')::uuid) is distinct from d then raise exception 'Historical bill or repayment rewritten';end if;
 if (public.finance_v3_debt_origin('fx-confirmation:'||(fc->>'confirmationId')||':debt:'||friend||':receivable')->>'minor')::bigint<>150 then raise exception 'Missing FX debt origin';end if;
 rp:=rp||jsonb_build_object('date','2026-12-04','originalMinor',2000,'totalMinor',1100,'shares',jsonb_build_array(jsonb_build_object('participantId',friend,'minor',550),jsonb_build_object('participantId','self','minor',550)),'fx',jsonb_build_object('currency','CNY','originalShares',jsonb_build_array(jsonb_build_object('participantId',friend,'minor',1000),jsonb_build_object('participantId','self','minor',1000))));
 rp:=rp||jsonb_build_object('method','WALLET:CNY','walletFunding',jsonb_build_object('expectedVersion',0));
 begin perform public.finance_v3_create_refund(jsonb_set(rp,'{walletFunding,expectedVersion}','1'));raise exception 'Stale wallet refund accepted';exception when serialization_failure then null;end;
 if exists(select 1 from public.finance_v3_refunds where user_id=own::uuid) or exists(select 1 from public.finance_v3_wallet_events where user_id=own::uuid) then raise exception 'Failed wallet refund not atomic';end if;
 refund_ack:=public.finance_v3_create_refund(rp);
 select computed into calc from public.finance_v3_wallet_events where user_id=own::uuid and id=(rp->>'refundId')::uuid;
 if calc->'after'->>'foreignMinor'<>'2000' or calc->'after'->>'costMinor'<>'1100' or calc->>'myrCashDeltaMinor'<>'0' or calc->>'personalExpenseMinor'<>'0' then raise exception 'Wallet refund credits wrong amount';end if;
 if (select count(*) from public.finance_v3_wallet_events where user_id=own::uuid)<>1 then raise exception 'Duplicate wallet refund';end if;
 begin perform public.finance_v3_apply_wallet(jsonb_build_object('ownerId',own,'operationId',gen_random_uuid(),'kind','wallet.refund','currency','CNY','expectedVersion',1,'date','2026-12-04','foreignMinor',100,'myrMinor',100,'method',null,'category',null,'note','Linked refund: '||(rp->>'refundId'),'activityMode','exclude','activityId',null,'activityVersion',null));raise exception 'Orphan wallet refund accepted';exception when raise_exception then if sqlerrm not like '%Missing linked foreign wallet refund%' then raise;end if;end;
 if refund_ack->'computed' is distinct from jsonb_build_object('personalExpenseMinor',-550,'cashMinor',1100,'receivableMinor',0,'payableMinor',550,'obligations',jsonb_build_array(jsonb_build_object('contactId',friend,'direction','payable','minor',550))) or public.finance_v3_create_refund(rp) is distinct from refund_ack then raise exception 'Foreign refund or replay mismatch';end if;
 q:=(rp-'walletFunding')||jsonb_build_object('method','BANK')||jsonb_build_object('operationId',gen_random_uuid(),'refundId',gen_random_uuid(),'expectedVersion',1,'originalMinor',4001,'totalMinor',100,'shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',100)),'fx',jsonb_build_object('currency','CNY','originalShares',jsonb_build_array(jsonb_build_object('participantId','self','minor',4001))));
 begin perform public.finance_v3_create_refund(q);raise exception 'Foreign nominal overrefund accepted';exception when raise_exception then if sqlerrm not like '%original foreign participant share%' then raise;end if;end;
 q:=q||jsonb_build_object('originalMinor',4000,'totalMinor',2401,'shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',2401)),'fx',jsonb_build_object('currency','CNY','originalShares',jsonb_build_array(jsonb_build_object('participantId','self','minor',4000))));
 begin perform public.finance_v3_create_refund(q);raise exception 'MYR overrefund accepted';exception when raise_exception then if sqlerrm not like '%original participant share%' then raise;end if;end;
 q:=q||jsonb_build_object('recipientId',friend,'method',null,'totalMinor',2400,'shares',jsonb_build_array(jsonb_build_object('participantId','self','minor',2400)));
 refund_ack:=public.finance_v3_create_refund(q);
 if refund_ack->'computed'->>'cashMinor'<>'0' or refund_ack->'computed'->>'receivableMinor'<>'2400' or (public.finance_v3_snapshot(own::uuid)->'counts'->>'refunds')::int<>2 then raise exception 'Friend foreign refund or snapshot mismatch';end if;
 if (select payload from public.finance_v3_splits where user_id=own::uuid and id=sid::uuid) is distinct from p or (select payload from public.finance_v3_debt_events where user_id=own::uuid and id=(d->>'id')::uuid) is distinct from d then raise exception 'Historical bill or repayment rewritten by refund';end if;
 -- Owner payment estimated -> actual lower cost. Cash correction is +100, not another entire debit.
 new_id:=gen_random_uuid()::text;
 fx2:=jsonb_set(fx,'{costs,0}',jsonb_build_object('paymentId',pid,'status','estimated','actualDebitMinor',null,'feeMinor',0,'feeIncluded',false,'rule',null));
 second:=p||jsonb_build_object('splitId',new_id,'fx',fx2);
 second:=second||public.finance_v3_derive_fx_split(second);
 perform public.finance_v3_create_split(gen_random_uuid(),second);
 fc:=fc||jsonb_build_object('operationId',gen_random_uuid()::text,'confirmationId',gen_random_uuid()::text,'splitId',new_id,'paymentId',pid,'actualDebitMinor',3500,'feeMinor',100,'feeIncluded',true);
 confirmed:=public.finance_v3_confirm_fx(fc);
 if (confirmed->'computed'->>'cashMinor')::bigint<>100 or (confirmed->'computed'->>'personalExpenseMinor')::bigint<>-50 or (confirmed->'computed'->>'payableMinor')::bigint<>50 then raise exception 'Wrong owner FX correction';end if;
 if (public.finance_v3_snapshot(own::uuid)->'counts'->>'fxConfirmations')::int<>2 then raise exception 'Incomplete FX confirmations snapshot';end if;
 if exists(select 1 from public.records where user_id=own::uuid) then raise exception 'FX confirmation fabricated legacy record';end if;

end $$;
select set_config('request.jwt.claim.sub','e3200000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_v3_splits) or exists(select 1 from public.finance_v3_fx_confirmations) or exists(select 1 from public.finance_v3_refunds) or exists(select 1 from public.finance_v3_wallet_events) then raise exception 'Cross-owner FX evidence exposed';end if;end $$;
select 'Atomic wallet refund, stale revision rollback, orphan rejection, original refund caps, exact retry and RLS passed' as verified;
rollback;

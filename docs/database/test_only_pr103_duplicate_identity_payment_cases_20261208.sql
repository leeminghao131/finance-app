-- TEST only. All synthetic rows and candidate DDL rolled back.
begin;
insert into auth.users(id,email) values('e3680000-0000-4000-8000-000000000001','split-safety-a@example.invalid'),('e3680000-0000-4000-8000-000000000002','split-safety-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3680000-0000-4000-8000-000000000001',true);
do $test$
declare own uuid:=auth.uid(); a uuid:='e3680000-0000-4000-8000-000000000003'; friend text:='e3680000-0000-4000-8000-000000000004'; another text:='e3680000-0000-4000-8000-000000000005'; bill uuid:=gen_random_uuid(); duplicate uuid:=gen_random_uuid(); payment uuid:=gen_random_uuid(); r jsonb; p jsonb; q jsonb; c jsonb; m jsonb;
 d text:=((now() at time zone 'Asia/Kuala_Lumpur')::date)::text;
begin
 insert into public.finance_activities(id,user_id,title,status,started_on) values(a,own,'Synthetic safety trip','active',d::date);
 p:=jsonb_build_object('activityId',a,'date',d,'currency','MYR','foreignDigits',2,'foreignMinor',60000,'totalMinor',60000,'rate',null,'rateDate',null,'rateSource',null,'category','饮食','note','Dinner','payerId','self','method','BANK','mode','equal','shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',30000,'myrMinor',30000),jsonb_build_object('id',friend,'name','Friend','foreignMinor',30000,'myrMinor',30000)),'personalMinor',30000,'cashMinor',60000);
 r:=public.finance_activity_split_save(bill,'expense',p);
 if public.finance_activity_split_save(bill,'expense',p) is distinct from r then raise exception 'Replay mismatch';end if;
 if public.finance_split_cancel_request(bill)->>'status'<>'committed' then raise exception 'Committed request cancellation lost receipt';end if;
 if public.finance_split_cancel_request(duplicate)->>'status'<>'cancelled' or public.finance_split_cancel_request(duplicate)->>'status'<>'cancelled' then raise exception 'Cancellation is not idempotent';end if;
 begin perform public.finance_activity_split_save(duplicate,'expense',p);raise exception 'Cancelled request accepted';exception when raise_exception then if sqlerrm<>'Split request cancelled' then raise;end if;end;
 duplicate:=gen_random_uuid();
 begin perform public.finance_activity_split_save(duplicate,'expense',p);raise exception 'Duplicate accepted';exception when raise_exception then if sqlerrm not like 'Possible duplicate%' then raise;end if;end;
 m:=public.finance_split_duplicate_state(a,'expense',p);
 perform public.finance_activity_split_save_confirmed(duplicate,'expense',p,m);
 begin perform public.finance_activity_split_save_confirmed(gen_random_uuid(),'expense',p,m);raise exception 'Stale confirmation accepted';exception when raise_exception then if sqlerrm not like 'Possible duplicate%' then raise;end if;end;
 q:=jsonb_build_object('activityId',a,'date',d,'from',friend,'to','self','minor',10000,'method','BANK');
 perform public.finance_activity_split_save(payment,'settlement',q);
 begin perform public.finance_activity_split_save(gen_random_uuid(),'settlement',q);raise exception 'Duplicate payment accepted';exception when raise_exception then if sqlerrm not like 'Possible duplicate%' then raise;end if;end;
 c:=jsonb_build_object('activityId',a,'date',d,'targetId',payment,'expectedVersion',1,'action','edit','replacement',q||'{"minor":8000,"method":"CASH"}');
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);
 if not exists(select 1 from public.finance_activity_split_effective where id=payment and effective_version=2 and payload=c->'replacement' and not voided) then raise exception 'Repayment edit mismatch';end if;
 if not exists(select 1 from public.finance_activity_split_entries where id=payment and payload=q and version=1) then raise exception 'Original repayment changed';end if;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);raise exception 'Stale repayment correction accepted';exception when serialization_failure then null;end;
 c:=c||'{"expectedVersion":2,"action":"void","replacement":null}';
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);
 if not exists(select 1 from public.finance_activity_split_effective where id=payment and voided) then raise exception 'Repayment void mismatch';end if;
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c||'{"expectedVersion":3,"action":"restore"}');
 if not exists(select 1 from public.finance_activity_split_effective where id=payment and effective_version=4 and not voided and payload->>'minor'='8000') then raise exception 'Repayment restore mismatch';end if;
 -- Remove the friend from every effective bill; immutable history still binds identity.
 c:=jsonb_build_object('activityId',a,'date',d,'targetId',bill,'expectedVersion',1,'action','void','replacement',null);
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c||jsonb_build_object('targetId',duplicate));
 q:=p||jsonb_build_object('shares',jsonb_build_array(p->'shares'->0,(p->'shares'->1)||jsonb_build_object('id',another)));
 begin perform public.finance_activity_split_save(gen_random_uuid(),'expense',q);raise exception 'Historic identity changed';exception when raise_exception then if sqlerrm not like 'Participant identity changed%' then raise;end if;end;
 q:=p||jsonb_build_object('currency','CNY','rate','0.6','rateDate',d,'rateSource','frankfurter-v2','totalMinor',36000,'personalMinor',25200,'cashMinor',36000,'mode','percent',
 'shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',42000,'myrMinor',25200),jsonb_build_object('id',friend,'name','Friend','foreignMinor',18000,'myrMinor',10800)),
 'percentBps',jsonb_build_object('self',7000,friend,3000));
 bill:=gen_random_uuid();
 perform public.finance_activity_split_save(bill,'expense',q);
 begin perform public.finance_activity_split_save(gen_random_uuid(),'expense',q||jsonb_build_object('percentBps',jsonb_build_object('self',6000,friend,4000)));raise exception 'Forged percentages accepted';exception when raise_exception then if sqlerrm<>'Percent share rounding mismatch' then raise;end if;end;
 c:=jsonb_build_object('activityId',a,'date',d,'targetId',bill,'expectedVersion',1,'action','edit','replacement',q||'{"actualCashMinor":36500}');
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);
 if not exists(select 1 from public.finance_activity_split_effective where id=bill and payload->>'actualCashMinor'='36500' and payload->>'totalMinor'='36000' and payload->>'personalMinor'='25200') then raise exception 'FX cash confirmation mismatch';end if;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'correction',c||jsonb_build_object('expectedVersion',2,'replacement',(q||'{"actualCashMinor":0}')));raise exception 'Zero debit accepted';exception when raise_exception then if sqlerrm<>'Invalid actual FX debit' then raise;end if;end;
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c||jsonb_build_object('expectedVersion',2,'replacement',q));
 if exists(select 1 from public.finance_activity_split_effective where id=bill and payload ? 'actualCashMinor') then raise exception 'FX reset mismatch';end if;
 if exists(select 1 from public.records where user_id=own) or exists(select 1 from public.transfers where user_id=own) then raise exception 'Legacy rows touched';end if;
 if public.finance_split_safety_capability(own) is not true or public.finance_split_safety_capability('e3680000-0000-4000-8000-000000000002') is not false then raise exception 'Capability mismatch';end if;
end $test$;
select set_config('request.jwt.claim.sub','e3680000-0000-4000-8000-000000000002',true);
do $$ begin
 if exists(select 1 from public.finance_activity_split_effective) or exists(select 1 from public.finance_activity_split_entries) then raise exception 'Cross-owner read';end if;
 if has_function_privilege('anon','public.finance_activity_split_save_confirmed(uuid,text,jsonb,jsonb)','EXECUTE') then raise exception 'Anonymous confirmation';end if;
end $$;
select 'PR103 duplicate, stale confirmation, historic identity and payment correction rollback cases passed' as verified;
rollback;

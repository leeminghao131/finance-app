-- TEST ONLY; all synthetic fixtures rolled back.
begin;
insert into auth.users(id,email) values
 ('e3600000-0000-4000-8000-000000000001','activity-split-a@example.invalid'),
 ('e3600000-0000-4000-8000-000000000002','activity-split-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3600000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid(); a uuid:='e3600000-0000-4000-8000-000000000003'; friend text:='e3600000-0000-4000-8000-000000000004';
 d text:=((now() at time zone 'Asia/Kuala_Lumpur')::date)::text; p jsonb; q jsonb; r jsonb; first_id uuid:=gen_random_uuid(); pay_id uuid:=gen_random_uuid();
begin
 insert into public.finance_activities(id,user_id,title,status,started_on) values(a,own,'Synthetic trip','active',d::date);
 p:=jsonb_build_object('activityId',a,'date',d,'currency','MYR','foreignDigits',2,'foreignMinor',20000,'totalMinor',20000,'rate',null,'rateDate',null,'rateSource',null,'category','饮食','note','Dinner','payerId','self','method','BANK','mode','equal','shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',10000,'myrMinor',10000),jsonb_build_object('id',friend,'name','Friend','foreignMinor',10000,'myrMinor',10000)),'personalMinor',10000,'cashMinor',20000);
 r:=public.finance_activity_split_save(first_id,'expense',p);
 if public.finance_activity_split_save(first_id,'expense',p) is distinct from r then raise exception 'Exact retry mismatch';end if;
 begin perform public.finance_activity_split_save(first_id,'expense',p||jsonb_build_object('note','different'));raise exception 'Different retry accepted';exception when unique_violation then null;end;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'expense',p||jsonb_build_object('personalMinor',20000));raise exception 'Forged share accepted';exception when raise_exception then if sqlerrm not like '%reconcile%' then raise;end if;end;
 q:=p||jsonb_build_object('note','Hotel','payerId',friend,'method',null,'foreignMinor',30000,'totalMinor',30000,'personalMinor',15000,'cashMinor',0,'shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',15000,'myrMinor',15000),jsonb_build_object('id',friend,'name','Friend','foreignMinor',15000,'myrMinor',15000)));
 perform public.finance_activity_split_save(gen_random_uuid(),'expense',q);
 q:=jsonb_build_object('activityId',a,'date',d,'from','self','to',friend,'minor',2000,'method','BANK');
 r:=public.finance_activity_split_save(pay_id,'settlement',q);
 if public.finance_activity_split_save(pay_id,'settlement',q) is distinct from r then raise exception 'Settlement retry mismatch';end if;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'settlement',q||jsonb_build_object('minor',3001));raise exception 'Overpayment accepted';exception when raise_exception then if sqlerrm not like '%exceeds current net debt%' then raise;end if;end;
 perform public.finance_activity_split_save(gen_random_uuid(),'settlement',q||jsonb_build_object('minor',3000));
 q:=p||jsonb_build_object('currency','CNY','rate','0.62','rateDate',d,'rateSource','frankfurter-v2','totalMinor',12400,'personalMinor',6200,'cashMinor',12400,'shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',10000,'myrMinor',6200),jsonb_build_object('id',friend,'name','Friend','foreignMinor',10000,'myrMinor',6200)));
 perform public.finance_activity_split_save(gen_random_uuid(),'expense',q);
 begin perform public.finance_activity_split_save(gen_random_uuid(),'expense',q||jsonb_build_object('rate','0.63'));raise exception 'Forged FX accepted';exception when raise_exception then if sqlerrm not like '%FX conversion mismatch%' then raise;end if;end;
 if (select count(*) from public.finance_activity_split_entries where user_id=own)<>5 then raise exception 'Duplicate or missing events';end if;
 if exists(select 1 from public.records where user_id=own) or exists(select 1 from public.transfers where user_id=own) or exists(select 1 from public.finance_activity_links where user_id=own) or exists(select 1 from public.finance_claims where user_id=own) then raise exception 'Split wrote original finance data';end if;
 if has_table_privilege('authenticated','public.finance_activity_split_entries','UPDATE') or has_table_privilege('authenticated','public.finance_activity_split_entries','DELETE') or has_function_privilege('anon','public.finance_activity_split_save(uuid,text,jsonb)','EXECUTE') then raise exception 'Unsafe permissions';end if;
end $$;
select set_config('request.jwt.claim.sub','e3600000-0000-4000-8000-000000000002',true);
do $$ begin
 if exists(select 1 from public.finance_activity_split_entries) then raise exception 'Cross owner split visible';end if;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'settlement',jsonb_build_object('activityId','e3600000-0000-4000-8000-000000000003','date',((now() at time zone 'Asia/Kuala_Lumpur')::date)::text,'from','self','to','e3600000-0000-4000-8000-000000000004','minor',1,'method','BANK'));raise exception 'Cross owner write accepted';exception when insufficient_privilege then null;end;
end $$;
select 'Split, alternating payment, exact retry, partial/full settlement, FX, invalid inputs and owner isolation passed; no original finance writes' as verified;
rollback;

-- TEST ONLY, rollback all synthetic data.
begin;
insert into auth.users(id,email) values('e3610000-0000-4000-8000-000000000001','split-correct-a@example.invalid'),('e3610000-0000-4000-8000-000000000002','split-correct-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3610000-0000-4000-8000-000000000001',true);
do $$
declare own uuid:=auth.uid(); a uuid:='e3610000-0000-4000-8000-000000000003'; friend text:='e3610000-0000-4000-8000-000000000004'; bill uuid:=gen_random_uuid(); change_id uuid:=gen_random_uuid();
 d text:=((now() at time zone 'Asia/Kuala_Lumpur')::date)::text;p jsonb;q jsonb;c jsonb;r jsonb;
begin
 insert into public.finance_activities(id,user_id,title,status,started_on) values(a,own,'Synthetic correction trip','active',d::date);
 p:=jsonb_build_object('activityId',a,'date',d,'currency','MYR','foreignDigits',2,'foreignMinor',20000,'totalMinor',20000,'rate',null,'rateDate',null,'rateSource',null,'category','饮食','note','Dinner','payerId','self','method','BANK','mode','equal','shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',10000,'myrMinor',10000),jsonb_build_object('id',friend,'name','Friend','foreignMinor',10000,'myrMinor',10000)),'personalMinor',10000,'cashMinor',20000);
 perform public.finance_activity_split_save(bill,'expense',p);
 q:=p||jsonb_build_object('foreignMinor',30000,'totalMinor',30000,'personalMinor',15000,'cashMinor',30000,'shares',jsonb_build_array(jsonb_build_object('id','self','name','Me','foreignMinor',15000,'myrMinor',15000),jsonb_build_object('id',friend,'name','Friend','foreignMinor',15000,'myrMinor',15000)));
 c:=jsonb_build_object('activityId',a,'date',d,'targetId',bill,'expectedVersion',1,'action','edit','replacement',q);
 r:=public.finance_activity_split_save(change_id,'correction',c);
 if public.finance_activity_split_save(change_id,'correction',c) is distinct from r then raise exception 'Correction retry mismatch';end if;
 if not exists(select 1 from public.finance_activity_split_effective where id=bill and effective_version=2 and payload=q and not voided) then raise exception 'Edit projection mismatch';end if;
 if not exists(select 1 from public.finance_activity_split_entries where id=bill and payload=p and version=1) then raise exception 'Original bill changed';end if;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);raise exception 'Stale correction accepted';exception when serialization_failure then null;end;
 c:=c||jsonb_build_object('expectedVersion',2,'action','void','replacement',null);
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);
 if not exists(select 1 from public.finance_activity_split_effective where id=bill and effective_version=3 and voided and payload=q) then raise exception 'Void projection mismatch';end if;
 begin perform public.finance_activity_split_save(gen_random_uuid(),'settlement',jsonb_build_object('activityId',a,'date',d,'from',friend,'to','self','minor',1,'method','BANK'));raise exception 'Voided debt paid';exception when raise_exception then if sqlerrm not like '%exceeds current net debt%' then raise;end if;end;
 c:=c||jsonb_build_object('expectedVersion',3,'action','restore');
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c);
 if not exists(select 1 from public.finance_activity_split_effective where id=bill and effective_version=4 and not voided and payload=q) then raise exception 'Restore mismatch';end if;
 perform public.finance_activity_split_save(gen_random_uuid(),'settlement',jsonb_build_object('activityId',a,'date',d,'from',friend,'to','self','minor',15000,'method','BANK'));
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c||jsonb_build_object('expectedVersion',4,'action','void'));
 if not exists(select 1 from public.finance_activity_split_effective where id=bill and effective_version=5 and voided) then raise exception 'Settled correction missing';end if;
 if (select count(*) from public.finance_activity_split_effective where activity_id=a and kind='settlement' and not voided)<>1 then raise exception 'Actual repayment changed';end if;
 -- With the bill removed, the actual RM150 receipt remains, so self owes friend RM150.
 perform public.finance_activity_split_save(gen_random_uuid(),'settlement',jsonb_build_object('activityId',a,'date',d,'from','self','to',friend,'minor',15000,'method','BANK'));
 perform public.finance_activity_split_save(gen_random_uuid(),'correction',c||jsonb_build_object('expectedVersion',5,'action','restore'));
 if not exists(select 1 from public.finance_activity_split_effective where id=bill and effective_version=6 and not voided and payload=q) then raise exception 'Settled restore missing';end if;
 if (select count(*) from public.finance_activity_split_entries where user_id=own)<>8 then raise exception 'Unexpected history size';end if;
 if exists(select 1 from public.records where user_id=own) or exists(select 1 from public.transfers where user_id=own) or exists(select 1 from public.finance_activity_links where user_id=own) then raise exception 'Original ledger changed';end if;
 if has_table_privilege('authenticated','public.finance_activity_split_entries','UPDATE') or has_table_privilege('authenticated','public.finance_activity_split_entries','DELETE') or has_table_privilege('anon','public.finance_activity_split_effective','SELECT') then raise exception 'Unsafe correction access';end if;
end $$;
select set_config('request.jwt.claim.sub','e3610000-0000-4000-8000-000000000002',true);
do $$ begin if exists(select 1 from public.finance_activity_split_effective) or exists(select 1 from public.finance_activity_split_entries) then raise exception 'Cross-owner read';end if;end $$;
select 'Edit, void, restore, stale conflict, exact retry, settled correction retains actual repayments, source immutability and owner isolation passed' as verified;
rollback;

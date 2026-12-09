-- TEST synthetic rollback only.
begin;
insert into auth.users(id,email) values('e3690000-0000-4000-8000-000000000001','activity-atomic-a@example.invalid'),('e3690000-0000-4000-8000-000000000002','activity-atomic-b@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','e3690000-0000-4000-8000-000000000001',true);
do $test$
declare own uuid:=auth.uid(); a uuid:='e3690000-0000-4000-8000-000000000003'; request uuid:=gen_random_uuid(); request2 uuid:=gen_random_uuid(); p jsonb; r jsonb; q jsonb; d text:=((now() at time zone 'Asia/Kuala_Lumpur')::date)::text;
begin
 insert into public.finance_activities(id,user_id,title,status,started_on) values(a,own,'Synthetic atomic trip','active',d::date);
 p:=jsonb_build_object('user_id',own,'type','expense','amount',100,'category','饮食','method','BANK','note','Synthetic atomic','date',d);
 r:=public.finance_activity_create_expense_atomic(request,a,1,p);
 if (r->'record'->>'amount')::numeric<>100 or r->'link'->>'activity_id'<>a::text or r->'record'->>'id'<>r->'link'->>'record_id' then raise exception 'Atomic result mismatch';end if;
 if public.finance_activity_create_expense_atomic(request,a,1,p) is distinct from r then raise exception 'Retry mismatch';end if;
 begin perform public.finance_activity_create_expense_atomic(request,a,1,p||'{"amount":101}');raise exception 'Wrong retry accepted';exception when unique_violation then null;end;
 begin perform public.finance_activity_create_expense_atomic(gen_random_uuid(),a,99,p);raise exception 'Stale Activity accepted';exception when serialization_failure then null;end;
 if (select count(*) from public.records where user_id=own)<>1 or (select count(*) from public.finance_activity_links where user_id=own)<>1 then raise exception 'Partial write';end if;
 if public.finance_activity_resolve_expense_request(request)->>'status'<>'committed' then raise exception 'Committed request lost';end if;
 if public.finance_activity_resolve_expense_request(request2)->>'status'<>'cancelled' then raise exception 'Cancellation mismatch';end if;
 begin perform public.finance_activity_create_expense_atomic(request2,a,1,p);raise exception 'Cancelled request accepted';exception when raise_exception then if sqlerrm<>'Expense request cancelled' then raise;end if;end;
 q:=p||jsonb_build_object('amount',60,'fx_currency','CNY','fx_amount','100','fx_rate','0.6','fx_rate_date',d,'fx_provider','frankfurter-v2');
 r:=public.finance_activity_create_expense_atomic(gen_random_uuid(),a,1,q);
 if (r->'record'->>'amount')::numeric<>60 or r->'record'->>'fx_currency'<>'CNY' then raise exception 'FX atomic mismatch';end if;
 begin perform public.finance_activity_create_expense_atomic(gen_random_uuid(),a,1,q||'{"amount":600}');raise exception 'Wrong FX accepted';exception when check_violation then null;end;
 if (select count(*) from public.records where user_id=own)<>2 or (select count(*) from public.finance_activity_links where user_id=own)<>2 then raise exception 'Unexpected ledger changes';end if;
end $test$;
select set_config('request.jwt.claim.sub','e3690000-0000-4000-8000-000000000002',true);
do $$ begin
 if exists(select 1 from public.records) or exists(select 1 from public.finance_activity_links) or exists(select 1 from public.finance_split_cancelled_requests) then raise exception 'Cross-owner read';end if;
 if has_function_privilege('anon','public.finance_activity_create_expense_atomic(uuid,uuid,bigint,jsonb)','EXECUTE') then raise exception 'Anonymous write grant';end if;
end $$;
select 'Atomic Expense and Activity association, exact retry, stale rejection, cancelled retry, FX, isolation passed' as verified;
rollback;

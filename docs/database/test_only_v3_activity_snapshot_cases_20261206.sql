-- TEST ONLY. Synthetic fixtures, no persistent test data. All assertions in one rollback.
begin;
insert into auth.users(id,aud,role,email,created_at,updated_at) values
('d7000000-0000-4000-8000-000000000001','authenticated','authenticated','v3-activity-a@example.invalid',now(),now()),
('d7000000-0000-4000-8000-000000000002','authenticated','authenticated','v3-activity-b@example.invalid',now(),now());
do $$ begin
 if has_function_privilege('anon','public.finance_v3_apply_debt_state(jsonb)','EXECUTE') or has_table_privilege('authenticated','public.finance_v3_debt_state_events','UPDATE') or has_table_privilege('authenticated','public.finance_v3_debt_state_events','DELETE') or has_function_privilege('anon','public.finance_v3_snapshot(uuid)','EXECUTE') or has_function_privilege('anon','public.finance_v3_apply_activity_operation(jsonb)','EXECUTE') or
 has_table_privilege('authenticated','public.finance_v3_activity_operations','UPDATE') or has_table_privilege('authenticated','public.finance_v3_activity_operations','DELETE') or
 has_column_privilege('authenticated','public.finance_v3_activity_operations','result','INSERT') then raise exception 'Unsafe V3 grants';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','d7000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"d7000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
declare own text:='d7000000-0000-4000-8000-000000000001'; friend text:='d7000000-0000-4000-8000-000000000003';
 aid text:='d7000000-0000-4000-8000-000000000010'; otheraid text:='d7000000-0000-4000-8000-000000000011';
 p jsonb; r jsonb; transition jsonb; split jsonb; other_split jsonb; s jsonb; d jsonb; failed boolean; reminder jsonb; reminder_receipt jsonb; dk text; attachment jsonb; attachment_id uuid:='d7000000-0000-4000-8000-000000000080';
begin
 perform public.finance_v3_create_contact(own::uuid,friend::uuid,'Synthetic contact');
 p:=jsonb_build_object('ownerId',own,'operationId','d7000000-0000-4000-8000-000000000020','activityId',aid,'expectedVersion',0,'kind','activity.plan','title','Synthetic Trip','budgetMinor',300000,'plannedMonth','2027-06','plannedOn',null,'defaultCurrency','CNY','contactIds',jsonb_build_array(friend));
 r:=public.finance_v3_apply_activity_operation(p);
 if r->>'status'<>'committed' or r->'result'->>'status'<>'planned' or r->'result'->'started_on' is distinct from 'null'::jsonb or r->'result'->>'planned_month'<>'2027-06-01' or r->'result'->>'default_currency'<>'CNY' then raise exception 'Planned Activity receipt mismatch';end if;
 if public.finance_v3_apply_activity_operation(p) is distinct from r then raise exception 'Plan retry failed';end if;
 begin perform public.finance_v3_apply_activity_operation(p||'{"title":"Changed"}');raise exception 'Conflicting plan retry accepted';exception when unique_violation then null;end;
 perform public.finance_v3_apply_activity_operation(p||jsonb_build_object('activityId',otheraid,'operationId','d7000000-0000-4000-8000-000000000021','plannedOn','2027-06-15'));
 split:=jsonb_build_object('schemaVersion',1,'kind','split.create','ownerId',own,'splitId','d7000000-0000-4000-8000-000000000030','expectedVersion',0,'date','2026-12-01','currency','MYR','category','饮食','note','Synthetic prepayment','totalMinor',20000,'participantIds',jsonb_build_array(friend,'self'),'selfId','self','rule','{"mode":"equal"}'::jsonb,'payments',jsonb_build_array(jsonb_build_object('id','d7000000-0000-4000-8000-000000000031','payerId','self','minor',20000,'methodId','BANK')),'funding',jsonb_build_array(jsonb_build_object('paymentId','d7000000-0000-4000-8000-000000000031','participantId','self','minor',10000),jsonb_build_object('paymentId','d7000000-0000-4000-8000-000000000031','participantId',friend,'minor',10000)),'activityMode','explicit','activityId',aid,'activityVersion',1);
 perform public.finance_v3_create_split('d7000000-0000-4000-8000-000000000032',split);
 transition:=jsonb_build_object('ownerId',own,'operationId','d7000000-0000-4000-8000-000000000040','activityId',aid,'expectedVersion',1,'kind','activity.transition','nextStatus','active','date','2026-12-04');
 r:=public.finance_v3_apply_activity_operation(transition);
 if r->'result'->>'started_on'<>'2026-12-04' or r->'result'->>'version'<>'2' or r->'result'->>'planned_month'<>'2027-06-01' then raise exception 'Activation lost identity or dates';end if;
 begin perform public.finance_v3_apply_activity_operation(transition||jsonb_build_object('activityId',otheraid,'operationId','d7000000-0000-4000-8000-000000000041'));raise exception 'Second active Activity accepted';exception when unique_violation then null;end;
 other_split:=split||jsonb_build_object('splitId','d7000000-0000-4000-8000-000000000033','note','Synthetic active','date','2026-12-04','activityMode','auto','activityVersion',2);
 perform public.finance_v3_create_split('d7000000-0000-4000-8000-000000000034',other_split);
 begin perform public.finance_v3_create_split('d7000000-0000-4000-8000-000000000035',other_split||jsonb_build_object('splitId','d7000000-0000-4000-8000-000000000036','activityVersion',1));raise exception 'Stale association accepted';exception when serialization_failure then null;end;
 -- Explicit exclude while an Activity is active.
 other_split:=other_split||jsonb_build_object('splitId','d7000000-0000-4000-8000-000000000037','activityMode','exclude','activityId',null,'activityVersion',null);
 perform public.finance_v3_create_split('d7000000-0000-4000-8000-000000000038',other_split);
 perform public.finance_v3_apply_activity_operation(transition||jsonb_build_object('operationId','d7000000-0000-4000-8000-000000000042','expectedVersion',2,'nextStatus','paused','date','2026-12-05'));
 perform public.finance_v3_apply_activity_operation(transition||jsonb_build_object('operationId','d7000000-0000-4000-8000-000000000043','expectedVersion',3,'nextStatus','active','date','2026-12-05'));
 perform public.finance_v3_apply_activity_operation(transition||jsonb_build_object('operationId','d7000000-0000-4000-8000-000000000044','expectedVersion',4,'nextStatus','finished','date','2026-12-06'));
 if public.finance_v3_apply_activity_operation(transition) is distinct from r then raise exception 'Activation lost ACK after finish';end if;
 if (public.finance_v3_create_split('d7000000-0000-4000-8000-000000000032',split)->>'status')<>'committed' then raise exception 'Split retry after finish failed';end if;
 if (select expense_date from public.finance_v3_splits where id=(split->>'splitId')::uuid)<>'2026-12-01'::date then raise exception 'Prepayment date rewritten';end if;
 d:=jsonb_build_object('id','d7000000-0000-4000-8000-000000000050','operationId','d7000000-0000-4000-8000-000000000051','sequence',1,'ownerId',own,'contactId',friend,'date','2026-12-06','currency','MYR','kind','settlement','direction','receivable','method','BANK','cashMinor',15000,'allocations',jsonb_build_array(jsonb_build_object('debtKey','split:'||(split->>'splitId')||':debt:'||friend||':receivable','minor',10000,'expectedVersion',1),jsonb_build_object('debtKey','split:'||(other_split->>'splitId')||':debt:'||friend||':receivable','minor',5000,'expectedVersion',1)),'allowCrossActivity',false,'reversesEventId',null);
 failed:=false;
 begin perform public.finance_v3_append_debt_event(d);exception when others then if sqlerrm not like '%Cross-Activity%' then raise;end if;failed:=true;end;
 if not failed then raise exception 'Unconfirmed cross-Activity settlement accepted';end if;
 perform public.finance_v3_append_debt_event(d||'{"allowCrossActivity":true}');
 -- Reminder metadata changes only due/read state; original cash and debt remain immutable.
 dk:='split:'||(other_split->>'splitId')||':debt:'||friend||':receivable';
 reminder:=jsonb_build_object('ownerId',own,'operationId','d7000000-0000-4000-8000-000000000071','kind','debt.state','debtKey',dk,'expectedVersion',0,'dueDate','2026-12-05','readRevision','[2,10000,5000,"2026-12-05",true]');
 reminder_receipt:=public.finance_v3_apply_debt_state(reminder);
 if reminder_receipt->>'version'<>'1' or public.finance_v3_apply_debt_state(reminder) is distinct from reminder_receipt then raise exception 'Reminder lost ACK replay failed';end if;
 begin perform public.finance_v3_apply_debt_state(reminder||'{"readRevision":null}');raise exception 'Conflicting reminder replay accepted';exception when unique_violation then null;end;
 begin perform public.finance_v3_apply_debt_state(reminder||jsonb_build_object('operationId','d7000000-0000-4000-8000-000000000072'));raise exception 'Stale reminder accepted';exception when serialization_failure then null;end;
 perform public.finance_v3_apply_debt_state(reminder||jsonb_build_object('operationId','d7000000-0000-4000-8000-000000000073','expectedVersion',1,'dueDate',null));
 if public.finance_v3_apply_debt_state(reminder) is distinct from reminder_receipt then raise exception 'Historical reminder receipt changed';end if;
 if (select count(*) from public.finance_v3_debt_events)<>1 or (select sum((payload->>'cashMinor')::bigint) from public.finance_v3_debt_events)<>15000 then raise exception 'Reminder changed financial authority';end if;
 -- Existing ordinary Expense stays a separate authority; manual association
 -- to the finished trip must not rewrite its actual date or amount.
 insert into public.records(id,user_id,type,amount,category,method,note,date)
 values(9007199254740993,own::uuid,'expense',50,'饮食','BANK','Synthetic ordinary prepayment','2026-12-01');
 insert into public.finance_activity_links(user_id,activity_id,record_id)
 values(own::uuid,aid::uuid,9007199254740993);
 insert into public.transfers(id,user_id,from_method,to_method,amount,note,date)
 values('d7000000-0000-4000-8000-000000000061',own::uuid,'BANK','TNG',100,'Synthetic transfer','2026-12-02');
 insert into public.monthly_budgets(user_id,month,category_budgets)
 values(own::uuid,'2026-12','{"饮食":"600"}');
 attachment:=public.finance_v3_reserve_receipt(own::uuid,attachment_id,'record','9007199254740993',repeat('a',64),512);
 if attachment->>'status'<>'pending' or attachment->>'object_path'<>own||'/'||attachment_id::text||'/receipt.jpg' then raise exception 'Invalid receipt reservation';end if;
 if public.finance_v3_reserve_receipt(own::uuid,attachment_id,'record','9007199254740993',repeat('a',64),512) is distinct from attachment then raise exception 'Receipt reservation retry failed';end if;
 begin perform public.finance_v3_reserve_receipt(own::uuid,attachment_id,'record','9007199254740993',repeat('b',64),512);raise exception 'Receipt overwrite allowed';exception when unique_violation then null;end;
 begin perform public.finance_v3_reserve_receipt(own::uuid,'d7000000-0000-4000-8000-000000000081','record','9007199254740992',repeat('a',64),512);raise exception 'Missing receipt source allowed';exception when insufficient_privilege then null;end;
 failed:=false;
 begin perform public.finance_v3_transition_receipt(own::uuid,attachment_id,1,'ready');exception when others then if sqlerrm not like '%Receipt object missing%' then raise;end if;failed:=true;end;
 if not failed then raise exception 'Receipt without storage object marked ready';end if;
 attachment:=public.finance_v3_transition_receipt(own::uuid,attachment_id,1,'archived');
 if attachment->>'status'<>'archived' or attachment->>'version'<>'2' then raise exception 'Receipt archive failed';end if;
 if (select amount from public.records where id=9007199254740993)<>50 then raise exception 'Receipt changed financial amount';end if;
 s:=public.finance_v3_snapshot(own::uuid);
 if s->>'ownerId'<>own or (s->'counts'->>'activities')::int<>2 or (s->'counts'->>'splits')::int<>3 or (s->'counts'->>'debtEvents')::int<>1 or (s->'counts'->>'activityOperations')::int<>6 or (s->'counts'->>'debtStates')::int<>2 or (s->'counts'->>'receipts')::int<>1 or (s->'counts'->>'records')::int<>1 or (s->'counts'->>'activityLinks')::int<>1 or (s->'counts'->>'transfers')::int<>1 or (s->'counts'->>'monthRows')::int<>1 then raise exception 'Atomic snapshot counts wrong: %',s->'counts';end if;
 if s->'sources'->'records'->0->'id' is distinct from '"9007199254740993"'::jsonb or s->'sources'->'activityLinks'->0->'record_id' is distinct from '"9007199254740993"'::jsonb or s->'sources'->'records'->0->>'date'<>'2026-12-01' or (s->'sources'->'records'->0->>'amount')::numeric<>50 or s->'sources'->'transfers'->0->>'id'<>'d7000000-0000-4000-8000-000000000061' then raise exception 'Legacy wire identity/date/amount changed';end if;
 if not exists(select 1 from jsonb_array_elements(s->'sources'->'activities') x where x->>'id'=aid and x->>'status'='finished' and x->>'started_on'='2026-12-04') then raise exception 'Snapshot lost Activity identity';end if;
end $$;
select set_config('request.jwt.claim.sub','d7000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"d7000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$ declare s jsonb;begin
 s:=public.finance_v3_snapshot('d7000000-0000-4000-8000-000000000002');
 if exists(select 1 from jsonb_each_text(s->'counts') e where e.value::int<>0) then raise exception 'Cross owner snapshot read';end if;
 begin perform public.finance_v3_reserve_receipt('d7000000-0000-4000-8000-000000000002','d7000000-0000-4000-8000-000000000082','record','9007199254740993',repeat('a',64),512);raise exception 'Cross owner receipt source accepted';exception when insufficient_privilege then null;end;
 begin perform public.finance_v3_transition_receipt('d7000000-0000-4000-8000-000000000002','d7000000-0000-4000-8000-000000000080',2,'archived');raise exception 'Cross owner receipt change accepted';exception when insufficient_privilege then null;end;
 begin perform public.finance_v3_apply_debt_state('{"ownerId":"d7000000-0000-4000-8000-000000000001","operationId":"d7000000-0000-4000-8000-000000000071"}');raise exception 'Cross owner reminder write accepted';exception when insufficient_privilege then null;end;
 begin perform public.finance_v3_snapshot('d7000000-0000-4000-8000-000000000001');raise exception 'Wrong owner snapshot allowed';exception when insufficient_privilege then null;end;
 begin perform public.finance_v3_apply_activity_operation('{"ownerId":"d7000000-0000-4000-8000-000000000001","operationId":"d7000000-0000-4000-8000-000000000020"}');raise exception 'Wrong owner operation allowed';exception when insufficient_privilege then null;end;
end $$;
reset role;
select 'Planned prepayment, unique active, transitions, auto/exclude, stale version, finished debt, cross-scope confirmation, exact retries, reminder independence, private receipt reservation/archiving/isolation and atomic owner snapshot passed' as result;
rollback;

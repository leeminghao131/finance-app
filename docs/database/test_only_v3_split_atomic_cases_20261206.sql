-- TEST ONLY: actual DB-role assertions; all fixture users and splits roll back.
begin;
insert into auth.users(id,aud,role,email,created_at,updated_at) values
('d5000000-0000-4000-8000-000000000001','authenticated','authenticated','v3-split-a-20261206@example.invalid',now(),now()),
('d5000000-0000-4000-8000-000000000002','authenticated','authenticated','v3-split-b-20261206@example.invalid',now(),now());
do $$ begin
 if has_table_privilege('anon','public.finance_v3_splits','SELECT') or
 has_table_privilege('authenticated','public.finance_v3_splits','UPDATE') or
 has_table_privilege('authenticated','public.finance_v3_splits','DELETE') or
 has_table_privilege('authenticated','public.finance_v3_splits','TRUNCATE') or
 has_column_privilege('authenticated','public.finance_v3_splits','computed','INSERT') or
 has_function_privilege('anon','public.finance_v3_create_split(uuid,jsonb)','EXECUTE') then raise exception 'Unexpected privileges';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','d5000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"d5000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
declare
 p jsonb:=$payload${"schemaVersion":1,"kind":"split.create","ownerId":"d5000000-0000-4000-8000-000000000001","splitId":"d5000000-0000-4000-8000-000000000005","expectedVersion":0,"date":"2026-12-05","currency":"MYR","category":"饮食","note":"晚餐 🍜","totalMinor":12000,"participantIds":["d5000000-0000-4000-8000-000000000003","self"],"selfId":"self","rule":{"mode":"equal"},"payments":[{"id":"d5000000-0000-4000-8000-000000000006","payerId":"self","minor":12000,"methodId":"BANK"}],"funding":[{"paymentId":"d5000000-0000-4000-8000-000000000006","participantId":"d5000000-0000-4000-8000-000000000003","minor":6000},{"paymentId":"d5000000-0000-4000-8000-000000000006","participantId":"self","minor":6000}]}$payload$::jsonb; r jsonb; x jsonb; n integer; failed boolean;
begin
 perform public.finance_v3_create_contact('d5000000-0000-4000-8000-000000000001','d5000000-0000-4000-8000-000000000003','Synthetic A friend');
 r:=public.finance_v3_create_split('d5000000-0000-4000-8000-000000000004',p);
 if r->>'status'<>'committed' or r->>'ownerId'<>'d5000000-0000-4000-8000-000000000001' or r->>'splitId'<>'d5000000-0000-4000-8000-000000000005' or
 r->>'fingerprint'<>encode(sha256(convert_to($canonical${"category":"饮食","currency":"MYR","date":"2026-12-05","expectedVersion":0,"funding":[{"minor":6000,"participantId":"d5000000-0000-4000-8000-000000000003","paymentId":"d5000000-0000-4000-8000-000000000006"},{"minor":6000,"participantId":"self","paymentId":"d5000000-0000-4000-8000-000000000006"}],"kind":"split.create","note":"晚餐 🍜","ownerId":"d5000000-0000-4000-8000-000000000001","participantIds":["d5000000-0000-4000-8000-000000000003","self"],"payments":[{"id":"d5000000-0000-4000-8000-000000000006","methodId":"BANK","minor":12000,"payerId":"self"}],"rule":{"mode":"equal"},"schemaVersion":1,"selfId":"self","splitId":"d5000000-0000-4000-8000-000000000005","totalMinor":12000}$canonical$,'UTF8')),'hex') then raise exception 'Receipt mismatch';end if;
 if public.finance_v3_json_canonical(p) is distinct from $canonical${"category":"饮食","currency":"MYR","date":"2026-12-05","expectedVersion":0,"funding":[{"minor":6000,"participantId":"d5000000-0000-4000-8000-000000000003","paymentId":"d5000000-0000-4000-8000-000000000006"},{"minor":6000,"participantId":"self","paymentId":"d5000000-0000-4000-8000-000000000006"}],"kind":"split.create","note":"晚餐 🍜","ownerId":"d5000000-0000-4000-8000-000000000001","participantIds":["d5000000-0000-4000-8000-000000000003","self"],"payments":[{"id":"d5000000-0000-4000-8000-000000000006","methodId":"BANK","minor":12000,"payerId":"self"}],"rule":{"mode":"equal"},"schemaVersion":1,"selfId":"self","splitId":"d5000000-0000-4000-8000-000000000005","totalMinor":12000}$canonical$ then raise exception 'JS canonical mismatch';end if;
 if public.finance_v3_create_split('d5000000-0000-4000-8000-000000000004',p) is distinct from r then raise exception 'Exact retry failed';end if;
 select computed into x from public.finance_v3_splits where id='d5000000-0000-4000-8000-000000000005';
 if x->>'personalExpenseMinor'<>'6000' or x->>'merchantCashMinor'<>'-12000' or x->>'receivableMinor'<>'6000' or x->>'payableMinor'<>'0' then raise exception 'Server computation mismatch';end if;
 begin perform public.finance_v3_create_split('d5000000-0000-4000-8000-000000000004',p||'{"note":"Changed"}');raise exception 'Conflicting retry accepted';
 exception when unique_violation then null;end;
 begin perform public.finance_v3_create_split('d5000000-0000-4000-8000-000000000007',p);raise exception 'Duplicate split ID accepted';
 exception when unique_violation then null;end;
 -- Direct API-like insert is not exempt from validation.
 failed:=false;
 begin insert into public.finance_v3_splits(operation_id,payload) values('d5000000-0000-4000-8000-000000000008',p||jsonb_build_object('splitId','d5000000-0000-4000-8000-000000000009','funding','[]'::jsonb));
 exception when others then failed:=true;end;
 if not failed then raise exception 'Invalid matrix bypassed guard';end if;
 failed:=false;
 begin perform public.finance_v3_create_split('d5000000-0000-4000-8000-000000000010',p||jsonb_build_object('splitId','d5000000-0000-4000-8000-000000000011','category','Unknown category'));
 exception when others then failed:=true;end;
 if not failed then raise exception 'Invalid category accepted';end if;
 failed:=false;
 begin perform public.finance_v3_create_split('d5000000-0000-4000-8000-000000000012',p||jsonb_build_object('splitId','d5000000-0000-4000-8000-000000000013','activityId','d5000000-0000-4000-8000-000000000014'));
 exception when others then failed:=true;end;
 if not failed then raise exception 'Unimplemented Activity silently ignored';end if;
 update public.finance_v3_contacts set archived_at=now(),version=2 where id='d5000000-0000-4000-8000-000000000003' and version=1;
 if public.finance_v3_create_split('d5000000-0000-4000-8000-000000000004',p) is distinct from r then raise exception 'Lost ACK after archive failed';end if;
 failed:=false;
 begin perform public.finance_v3_create_split('d5000000-0000-4000-8000-000000000015',p||jsonb_build_object('splitId','d5000000-0000-4000-8000-000000000016'));
 exception when insufficient_privilege then failed:=true;end;
 if not failed then raise exception 'Archived participant accepted for new bill';end if;
 if (select count(*) from public.finance_v3_splits)<>1 then raise exception 'Partial or duplicate saved split';end if;
end $$;
select set_config('request.jwt.claim.sub','d5000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"d5000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$
declare p jsonb:=$payload${"schemaVersion":1,"kind":"split.create","ownerId":"d5000000-0000-4000-8000-000000000001","splitId":"d5000000-0000-4000-8000-000000000005","expectedVersion":0,"date":"2026-12-05","currency":"MYR","category":"饮食","note":"晚餐 🍜","totalMinor":12000,"participantIds":["d5000000-0000-4000-8000-000000000003","self"],"selfId":"self","rule":{"mode":"equal"},"payments":[{"id":"d5000000-0000-4000-8000-000000000006","payerId":"self","minor":12000,"methodId":"BANK"}],"funding":[{"paymentId":"d5000000-0000-4000-8000-000000000006","participantId":"d5000000-0000-4000-8000-000000000003","minor":6000},{"paymentId":"d5000000-0000-4000-8000-000000000006","participantId":"self","minor":6000}]}$payload$::jsonb;
begin
 if exists(select 1 from public.finance_v3_splits) then raise exception 'Cross-owner read';end if;
 begin perform public.finance_v3_create_split('d5000000-0000-4000-8000-000000000004',p);raise exception 'Cross-owner replay accepted';
 exception when insufficient_privilege then null;end;
 begin perform public.finance_v3_create_split('d5000000-0000-4000-8000-000000000004',p||jsonb_build_object('ownerId','d5000000-0000-4000-8000-000000000002'));raise exception 'Foreign contact accepted';
 exception when insufficient_privilege then null;end;
 if exists(select 1 from public.finance_v3_splits) then raise exception 'Rejected request persisted';end if;
end $$;
reset role;
select 'Atomic split receipt, lost ACK, guards, ownership and rollback assertions passed' as result;
rollback;

-- TEST ONLY: isolated synthetic database-role simulation, not real login/JWT testing.
-- Fixture users and rows are rolled back; no existing financial data is touched.
begin;
insert into auth.users(id,aud,role,email,created_at,updated_at) values
('d3000000-0000-4000-8000-000000000001','authenticated','authenticated','v3-rls-a-20261206@example.invalid',now(),now()),
('d3000000-0000-4000-8000-000000000002','authenticated','authenticated','v3-rls-b-20261206@example.invalid',now(),now());

do $$
begin
 if has_function_privilege('anon','public.finance_v3_create_contact(uuid,uuid,text)','EXECUTE') or
    has_table_privilege('anon','public.finance_v3_contacts','SELECT') or
    has_table_privilege('authenticated','public.finance_v3_contacts','DELETE') or
    has_table_privilege('authenticated','public.finance_v3_contacts','TRUNCATE') or
    has_column_privilege('authenticated','public.finance_v3_contacts','user_id','UPDATE') then
   raise exception 'Unexpected contact privilege';
 end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','d3000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"d3000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
declare n integer;
begin
 if auth.uid() is distinct from 'd3000000-0000-4000-8000-000000000001'::uuid then raise exception 'Wrong simulated identity A'; end if;
 perform public.finance_v3_create_contact('d3000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000010','Synthetic A');
 perform public.finance_v3_create_contact('d3000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000010','Synthetic A');
 begin
  perform public.finance_v3_create_contact('d3000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000010','Different');
  raise exception 'Conflicting contact retry accepted';
 exception when unique_violation then null;
 end;
 begin
  perform public.finance_v3_create_contact('d3000000-0000-4000-8000-000000000002','d3000000-0000-4000-8000-000000000012','Wrong owner');
  raise exception 'RPC owner mismatch accepted';
 exception when insufficient_privilege then null;
 end;
 select count(*) into n from public.finance_v3_contacts;
 if n <> 1 then raise exception 'A visibility incorrect'; end if;
 update public.finance_v3_contacts set name='Synthetic A renamed',version=2
 where id='d3000000-0000-4000-8000-000000000010' and version=1;
 get diagnostics n = row_count;
 if n <> 1 then raise exception 'Rename failed'; end if;
 begin
  update public.finance_v3_contacts set name='Stale',version=2 where id='d3000000-0000-4000-8000-000000000010';
  raise exception 'Stale version accepted';
 exception when check_violation then null;
 end;
 update public.finance_v3_contacts set archived_at=now(),version=3 where id='d3000000-0000-4000-8000-000000000010' and version=2;
 if not exists(select 1 from public.finance_v3_contacts where id='d3000000-0000-4000-8000-000000000010' and archived_at is not null and version=3) then raise exception 'Archive failed'; end if;
 update public.finance_v3_contacts set archived_at=null,version=4 where id='d3000000-0000-4000-8000-000000000010' and version=3;
 if not exists(select 1 from public.finance_v3_contacts where id='d3000000-0000-4000-8000-000000000010' and archived_at is null and version=4 and name='Synthetic A renamed') then raise exception 'Restore failed'; end if;
 begin
  insert into public.finance_v3_contacts(id,user_id,name) values ('d3000000-0000-4000-8000-000000000011','d3000000-0000-4000-8000-000000000002','Forged owner');
  raise exception 'Owner injection accepted';
 exception when insufficient_privilege then null;
 end;
end $$;

select set_config('request.jwt.claim.sub','d3000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"d3000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$
declare n integer;
begin
 if auth.uid() is distinct from 'd3000000-0000-4000-8000-000000000002'::uuid then raise exception 'Wrong simulated identity B'; end if;
 if exists(select 1 from public.finance_v3_contacts) then raise exception 'Cross-owner read'; end if;
 update public.finance_v3_contacts set name='Cross-owner rewrite',version=5 where id='d3000000-0000-4000-8000-000000000010';
 get diagnostics n = row_count;
 if n <> 0 then raise exception 'Cross-owner update'; end if;
 insert into public.finance_v3_contacts(id,name) values ('d3000000-0000-4000-8000-000000000010','Synthetic B');
 if (select count(*) from public.finance_v3_contacts) <> 1 then raise exception 'B visibility incorrect'; end if;
 if not exists(select 1 from public.finance_v3_contacts where name='Synthetic B' and version=1) then raise exception 'B identity incorrect'; end if;
end $$;

reset role;
select 'V3 contact role assertions passed; fixtures will be rolled back' as result;
rollback;

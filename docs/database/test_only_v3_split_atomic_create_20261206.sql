-- TEST ONLY: immutable MYR split aggregate and receipt in one row/transaction.
-- No writes to legacy records, settings, transfers, Activity or Claims.
-- The aggregate is the only authority. Derived debt/cash projections are server computed.
create function public.finance_v3_json_canonical(p jsonb) returns text
language plpgsql immutable strict security invoker set search_path='' as $$
declare answer text;
begin
 case jsonb_typeof(p)
 when 'object' then
  select '{'||coalesce(string_agg(to_jsonb(e.key)::text||':'||public.finance_v3_json_canonical(e.value),',' order by e.key collate "C"),'')||'}'
    into answer from jsonb_each(p) e;
 when 'array' then
  select '['||coalesce(string_agg(public.finance_v3_json_canonical(e.value),',' order by e.ord),'')||']'
    into answer from jsonb_array_elements(p) with ordinality e(value,ord);
 when 'number' then
  answer:=public.finance_v3_minor(p)::text;
 when 'string' then answer:=p::text;
 when 'boolean' then answer:=p::text;
 when 'null' then answer:='null';
 else raise exception 'Unsupported canonical value';
 end case;
 return answer;
end $$;

create function public.finance_v3_exact_keys(p jsonb,keys text[]) returns boolean
language sql immutable security invoker set search_path='' as $$
 select case when jsonb_typeof(p)='object' then
    p ?& keys and (p - keys)='{}'::jsonb else false end
$$;
create function public.finance_v3_check_rule_shape(p jsonb,p_depth integer) returns boolean
language plpgsql immutable security invoker set search_path='' as $$
declare mode text:=p->>'mode'; field text; line jsonb;
begin
 if p_depth not between 0 and 1 or jsonb_typeof(p->'mode') is distinct from 'string' then return false;end if;
 if mode='equal' then return public.finance_v3_exact_keys(p,array['mode']);end if;
 if mode='individual' then return public.finance_v3_exact_keys(p,array['mode','participantId']) and jsonb_typeof(p->'participantId')='string';end if;
 if mode in ('custom','percentage','weighted') then
  field:=case mode when 'custom' then 'minor' when 'percentage' then 'basisPoints' else 'weight' end;
  if not public.finance_v3_exact_keys(p,array['mode','allocations']) or jsonb_typeof(p->'allocations') is distinct from 'array' then return false;end if;
  for line in select x from jsonb_array_elements(p->'allocations') x loop
   if not public.finance_v3_exact_keys(line,array['participantId',field]) or jsonb_typeof(line->'participantId') is distinct from 'string' or jsonb_typeof(line->field) is distinct from 'number' then return false;end if;
  end loop;return true;
 end if;
 if mode='itemized' and p_depth=0 then
  if not public.finance_v3_exact_keys(p,array['mode','lines']) or jsonb_typeof(p->'lines') is distinct from 'array' then return false;end if;
  for line in select x from jsonb_array_elements(p->'lines') x loop
   if jsonb_typeof(line->'id') is distinct from 'string' or jsonb_typeof(line->'kind') is distinct from 'string' or
      jsonb_typeof(line->'description') is distinct from 'string' or line->>'description'<>btrim(line->>'description') or line->>'description'~'[[:cntrl:]]' or
      not public.finance_v3_check_rule_shape(line->'rule',1) then return false;end if;
   if line->>'kind'='item' then
    if not public.finance_v3_exact_keys(line,array['id','kind','description','rule','quantity','unitMinor']) then return false;end if;
   elsif not public.finance_v3_exact_keys(line,array['id','kind','description','rule','minor']) then return false;end if;
  end loop;return true;
 end if;
 return false;
end $$;

create table public.finance_v3_splits (
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,
 operation_id uuid not null,
 version bigint not null default 1 check(version=1),
 expense_date date not null,
 payload jsonb not null,
 computed jsonb not null,
 fingerprint text not null check(fingerprint ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id),
 unique(user_id,operation_id)
);
alter table public.finance_v3_splits enable row level security;
revoke all on table public.finance_v3_splits from public,anon,authenticated;
grant select on table public.finance_v3_splits to authenticated;
-- Direct API inserts receive exactly the same mandatory BEFORE INSERT validator as RPC.
grant insert(operation_id,payload) on table public.finance_v3_splits to authenticated;
create policy finance_v3_splits_read on public.finance_v3_splits for select to authenticated
 using ((select auth.uid())=user_id);
create policy finance_v3_splits_create on public.finance_v3_splits for insert to authenticated
 with check ((select auth.uid())=user_id);
create index finance_v3_splits_owner_date on public.finance_v3_splits(user_id,expense_date,id);

create function public.finance_v3_guard_split_insert() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; person text; pay jsonb; line jsonb; options jsonb;
 category text; method text; expense_day date;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if auth.uid() is null or new.user_id is distinct from auth.uid() or
    not public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding']) or
    p->>'ownerId' is distinct from auth.uid()::text or p->>'splitId' is null or (p->>'splitId') !~ uuid_regex or
    new.operation_id::text !~ uuid_regex or new.operation_id is null then raise exception 'Invalid split identity or envelope' using errcode='42501';end if;
 if octet_length(p::text)>2000000 or jsonb_typeof(p->'date') is distinct from 'string' or p->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid split date';end if;
 expense_day:=(p->>'date')::date;
 if to_char(expense_day,'YYYY-MM-DD')<>p->>'date' or expense_day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid or future split date';end if;
 if jsonb_typeof(p->'category') is distinct from 'string' or jsonb_typeof(p->'note') is distinct from 'string' or
    char_length(p->>'category') not between 1 and 120 or char_length(p->>'note')>1000 or
    p->>'category'<>btrim(p->>'category') or p->>'note'<>btrim(p->>'note') or
    p->>'category'~'[[:cntrl:]]' or p->>'note'~'[[:cntrl:]]' then raise exception 'Invalid category or note';end if;
 if public.finance_v3_check_rule_shape(p->'rule',0) is distinct from true then raise exception 'Invalid split rule shape';end if;
 new.computed:=public.finance_v3_calculate_myr_split(p);
 -- Owner contacts must still exist and be active at the moment of creation.
 -- SHARE locks serialize against contact rename/archive for this transaction.
 for person in select x from jsonb_array_elements_text(p->'participantIds') x order by x collate "C" loop
  if person='self' then continue;end if;
  perform 1 from public.finance_v3_contacts where user_id=new.user_id and id=person::uuid and archived_at is null for share;
  if not found then raise exception 'Participant unavailable to owner' using errcode='42501';end if;
 end loop;
 select custom_options into options from public.user_settings where user_id=new.user_id;
 options:=coalesce(options,'{}'::jsonb);
 category:=p->>'category';
 if not (category=any(array['饮食','教育','住房','日用','交通','娱乐','运动','医疗','美容']) or
    coalesce(jsonb_typeof(options->'expenseCategories')='array' and (options->'expenseCategories')?category,false)) then raise exception 'Unknown expense category';end if;
 for pay in select x from jsonb_array_elements(p->'payments') x loop
  if not public.finance_v3_exact_keys(pay,array['id','payerId','methodId','minor']) or jsonb_typeof(pay->'id') is distinct from 'string' or jsonb_typeof(pay->'payerId') is distinct from 'string' then raise exception 'Invalid payment shape';end if;
  if pay->>'payerId'='self' then
   method:=pay->>'methodId';
   if jsonb_typeof(pay->'methodId') is distinct from 'string' or method~'[[:cntrl:]]' or
      not (method=any(array['TNG','CASH','BANK','GRAB PAY']) or
      coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false)) then raise exception 'Unknown owner payment method';end if;
  end if;
 end loop;
 for line in select x from jsonb_array_elements(p->'funding') x loop
  if not public.finance_v3_exact_keys(line,array['paymentId','participantId','minor']) or jsonb_typeof(line->'paymentId') is distinct from 'string' or jsonb_typeof(line->'participantId') is distinct from 'string' then raise exception 'Invalid funding shape';end if;
 end loop;
 new.id:=(p->>'splitId')::uuid;
 new.expense_date:=expense_day;
 new.version:=1;
 new.fingerprint:=encode(sha256(convert_to(public.finance_v3_json_canonical(p),'UTF8')),'hex');
 new.created_at:=statement_timestamp();
 return new;
end $$;
revoke all on function public.finance_v3_guard_split_insert() from public,anon,authenticated;
create trigger finance_v3_splits_validate before insert on public.finance_v3_splits for each row execute function public.finance_v3_guard_split_insert();

create function public.finance_v3_create_split(p_operation_id uuid,p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 own uuid:=auth.uid(); saved public.finance_v3_splits%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text or p_operation_id is null then raise exception 'Split owner mismatch' using errcode='42501';end if;
 -- Lost ACK recovery must succeed even if a contact was later archived.
 select * into saved from public.finance_v3_splits where user_id=own and operation_id=p_operation_id;
 if not found then
  insert into public.finance_v3_splits(operation_id,payload) values(p_operation_id,p_payload)
  on conflict(user_id,operation_id) do nothing returning * into saved;
  if not found then select * into saved from public.finance_v3_splits where user_id=own and operation_id=p_operation_id;end if;
 end if;
 if not found or saved.payload is distinct from p_payload then raise exception 'Split operation conflict' using errcode='23505';end if;
 return jsonb_build_object('ownerId',saved.user_id,'operationId',saved.operation_id,'splitId',saved.id,'kind','split.create','fingerprint',saved.fingerprint,'version',saved.version,'status','committed');
end $$;
revoke all on function public.finance_v3_json_canonical(jsonb),public.finance_v3_exact_keys(jsonb,text[]),public.finance_v3_check_rule_shape(jsonb,integer),public.finance_v3_create_split(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_json_canonical(jsonb),public.finance_v3_exact_keys(jsonb,text[]),public.finance_v3_check_rule_shape(jsonb,integer),public.finance_v3_create_split(uuid,jsonb) to authenticated;

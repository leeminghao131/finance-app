-- TEST ONLY: server-side calculation, no financial table writes.
-- Independent from browser results; integer minor units and explicit funding.
create function public.finance_v3_minor(p jsonb) returns bigint
language plpgsql immutable strict security invoker set search_path='' as $$
begin
 if jsonb_typeof(p)<>'number' or p::text !~ '^(0|[1-9][0-9]{0,13})$' then
  raise exception 'Invalid integer minor units' using errcode='22023';
 end if;
 return p::text::bigint;
end $$;
create function public.finance_v3_alloc(p_total bigint,p_people text[],p_rule jsonb,p_depth integer default 0)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare
 mode text:=p_rule->>'mode'; field text; weights jsonb:='{}'; result jsonb:='{}';
 denom numeric; person text; line jsonb; line_id text; seen text[]:='{}';
 value bigint; line_total numeric:=0; part jsonb; subtotal numeric;
begin
 if p_total is null or p_total<0 or p_total>99999999999999 or
 cardinality(p_people) not between 1 and 200 or p_depth not between 0 and 1 or
 jsonb_typeof(p_rule) is distinct from 'object' then raise exception 'Invalid allocation'; end if;
 if mode='itemized' then
  if p_depth<>0 or jsonb_typeof(p_rule->'lines') is distinct from 'array' or jsonb_array_length(p_rule->'lines') not between 1 and 1000 then raise exception 'Invalid itemized rule'; end if;
  foreach person in array p_people loop result:=result||jsonb_build_object(person,0);end loop;
  for line in select x from jsonb_array_elements(p_rule->'lines') x loop
   line_id:=line->>'id';
   if line_id is null or line_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or line_id=any(seen) or
      jsonb_typeof(line->'description') is distinct from 'string' or char_length(line->>'description') not between 1 and 160 then raise exception 'Invalid item';end if;
   seen:=array_append(seen,line_id);
   if line->>'kind'='item' then
    subtotal:=public.finance_v3_minor(line->'quantity')::numeric*public.finance_v3_minor(line->'unitMinor')::numeric;
    if public.finance_v3_minor(line->'quantity')=0 or subtotal is null or subtotal>99999999999999 then raise exception 'Invalid item amount';end if;
    value:=subtotal::bigint;
   elsif line->>'kind' in ('tax','service','discount','fee','tip') then
    value:=public.finance_v3_minor(line->'minor');
    if line->>'kind'='discount' then value:=-value;end if;
   else raise exception 'Invalid item kind';end if;
   if value is null then raise exception 'Missing item amount';end if;
   line_total:=line_total+value;
   if abs(line_total)>99999999999999 then raise exception 'Item total out of range';end if;
   part:=public.finance_v3_alloc(abs(value),p_people,line->'rule',1);
   foreach person in array p_people loop
    subtotal:=(result->>person)::numeric+(part->>person)::numeric*case when value<0 then -1 else 1 end;
    if abs(subtotal)>99999999999999 then raise exception 'Share out of range';end if;
    result:=result||jsonb_build_object(person,subtotal::bigint);
   end loop;
  end loop;
  if line_total<>p_total or exists(select 1 from jsonb_each_text(result) e where e.value::bigint<0) then raise exception 'Invalid final item shares';end if;
  return result;
 elsif mode='individual' then
  if not coalesce((p_rule->>'participantId')=any(p_people),false) then raise exception 'Unknown individual';end if;
  foreach person in array p_people loop result:=result||jsonb_build_object(person,case when person=p_rule->>'participantId' then p_total else 0 end);end loop;
  return result;
 elsif mode='equal' then
  foreach person in array p_people loop weights:=weights||jsonb_build_object(person,1);end loop;
 elsif mode in ('custom','percentage','weighted') then
  field:=case mode when 'custom' then 'minor' when 'percentage' then 'basisPoints' else 'weight' end;
  if jsonb_typeof(p_rule->'allocations') is distinct from 'array' or jsonb_array_length(p_rule->'allocations')<>cardinality(p_people) then raise exception 'Incomplete allocations';end if;
  for line in select x from jsonb_array_elements(p_rule->'allocations') x loop
   person:=line->>'participantId';
   value:=public.finance_v3_minor(line->field);
   if person is null or not person=any(p_people) or weights?person or value is null then raise exception 'Invalid allocation participant';end if;
   weights:=weights||jsonb_build_object(person,value);
  end loop;
 else raise exception 'Unsupported split mode';end if;
 select sum(e.value::numeric) into denom from jsonb_each_text(weights) e;
 if mode='custom' then
  if denom<>p_total then raise exception 'Custom sum mismatch';end if;return weights;
 end if;
 if denom is null or denom<=0 or (mode='percentage' and denom<>10000) then raise exception 'Invalid weight total';end if;
 -- Exact numeric div/mod avoids floating point and ties use stable ASCII IDs.
 with parts as (
  select e.key as person,div(p_total::numeric*e.value::numeric,denom) as base,
  mod(p_total::numeric*e.value::numeric,denom) as rem from jsonb_each_text(weights) e
 ), ranked as (
  select *,row_number() over(order by rem desc,person collate "C") as rn,
  p_total-sum(base) over() as left_minor from parts
 ) select jsonb_object_agg(person,(base+case when rn<=left_minor then 1 else 0 end)::bigint) into result from ranked;
 return result;
end $$;

create function public.finance_v3_calculate_myr_split(p jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare
 people text[]; total bigint; shares jsonb; payments jsonb:='{}'; row_sums jsonb:='{}'; col_sums jsonb:='{}';
 pairs jsonb:='{}'; debt jsonb:='{}'; cash jsonb:='{}'; line jsonb; pay jsonb;
 person text; payer text; pid text; method text; key text; direction text; contact text;
 value bigint; all_paid numeric:=0; own bigint; paid bigint:=0; recv bigint:=0; owed bigint:=0;
 obligations jsonb; cash_rows jsonb; alloc_rows jsonb;
begin
 if jsonb_typeof(p) is distinct from 'object' or octet_length(p::text)>2000000 or
    p->>'kind' is distinct from 'split.create' or p->>'currency' is distinct from 'MYR' or
    p->>'selfId' is distinct from 'self' or p->'schemaVersion' is distinct from '1'::jsonb or p->'expectedVersion' is distinct from '0'::jsonb or
    jsonb_typeof(p->'participantIds') is distinct from 'array' or jsonb_array_length(p->'participantIds') not between 1 and 200 then raise exception 'Invalid MYR split';end if;
 select array_agg(x order by x collate "C") into people from jsonb_array_elements_text(p->'participantIds') x;
 if not ('self'=any(people)) or cardinality(people)<>(select count(distinct x) from unnest(people) x) or
    exists(select 1 from unnest(people) x where x is null or (x<>'self' and x !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')) then raise exception 'Invalid participants';end if;
 total:=public.finance_v3_minor(p->'totalMinor');
 if total is null or total=0 then raise exception 'Invalid bill total';end if;
 shares:=public.finance_v3_alloc(total,people,p->'rule',0);
 own:=(shares->>'self')::bigint;
 if jsonb_typeof(p->'payments') is distinct from 'array' or jsonb_array_length(p->'payments') not between 1 and 1000 or
    jsonb_typeof(p->'funding') is distinct from 'array' or jsonb_array_length(p->'funding') not between 1 and 20000 then raise exception 'Invalid payment matrix';end if;
 for line in select x from jsonb_array_elements(p->'payments') x loop
  pid:=line->>'id';payer:=line->>'payerId';method:=line->>'methodId';value:=public.finance_v3_minor(line->'minor');
  if pid is null or pid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or payments?pid or
     payer is null or not payer=any(people) or value is null or value=0 or
     (payer='self' and (method is null or char_length(method) not between 1 and 160 or method<>btrim(method))) or
     (payer<>'self' and line->'methodId' is distinct from 'null'::jsonb) then raise exception 'Invalid payment';end if;
  all_paid:=all_paid+value;
  if all_paid>total then raise exception 'Payment sum mismatch';end if;
  payments:=payments||jsonb_build_object(pid,line);
  if payer='self' then paid:=paid+value;cash:=cash||jsonb_build_object(method,coalesce((cash->>method)::bigint,0)-value);end if;
 end loop;
 if all_paid<>total then raise exception 'Payment sum mismatch';end if;
 for line in select x from jsonb_array_elements(p->'funding') x loop
  pid:=line->>'paymentId';person:=line->>'participantId';value:=public.finance_v3_minor(line->'minor');
  pay:=payments->pid;
  if pay is null or person is null or not person=any(people) or value is null or value=0 then raise exception 'Invalid funding';end if;
  key:=pid||':'||person;
  if pairs?key then raise exception 'Duplicate funding';end if;
  pairs:=pairs||jsonb_build_object(key,true);
  row_sums:=row_sums||jsonb_build_object(pid,coalesce((row_sums->>pid)::numeric,0)+value);
  col_sums:=col_sums||jsonb_build_object(person,coalesce((col_sums->>person)::numeric,0)+value);
  if (row_sums->>pid)::numeric>(pay->>'minor')::numeric or (col_sums->>person)::numeric>(shares->>person)::numeric then raise exception 'Funding exceeds row or share';end if;
  payer:=pay->>'payerId';
  if payer=person then continue;end if;
  if payer='self' then direction:='receivable';contact:=person;recv:=recv+value;
  elsif person='self' then direction:='payable';contact:=payer;owed:=owed+value;
  else continue;end if;
  key:=contact||':'||direction;
  debt:=debt||jsonb_build_object(key,coalesce((debt->>key)::bigint,0)+value);
 end loop;
 if exists(select 1 from jsonb_each(payments) e where coalesce((row_sums->>e.key)::numeric,0)<>(e.value->>'minor')::numeric) or
    exists(select 1 from jsonb_each_text(shares) e where coalesce((col_sums->>e.key)::numeric,0)<>e.value::numeric) then raise exception 'Incomplete funding matrix';end if;
 if (own=0 and paid=0) or paid<>own+recv-owed then raise exception 'Owner conservation failed';end if;
 select coalesce(jsonb_agg(jsonb_build_object('participantId',e.key,'minor',e.value::bigint) order by e.key collate "C"),'[]') into alloc_rows from jsonb_each_text(shares) e;
 select coalesce(jsonb_agg(jsonb_build_object('methodId',e.key,'minor',e.value::bigint) order by e.key collate "C"),'[]') into cash_rows from jsonb_each_text(cash) e;
 select coalesce(jsonb_agg(jsonb_build_object('contactId',split_part(e.key,':',1),'direction',split_part(e.key,':',2),'minor',e.value::bigint) order by e.key collate "C"),'[]') into obligations from jsonb_each_text(debt) e;
 return jsonb_build_object('allocations',alloc_rows,'personalExpenseMinor',own,'selfMerchantPaidMinor',paid,'merchantCashMinor',-paid,'cashByMethod',cash_rows,'obligations',obligations,'receivableMinor',recv,'payableMinor',owed);
end $$;
revoke all on function public.finance_v3_minor(jsonb),public.finance_v3_alloc(bigint,text[],jsonb,integer),public.finance_v3_calculate_myr_split(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_minor(jsonb),public.finance_v3_alloc(bigint,text[],jsonb,integer),public.finance_v3_calculate_myr_split(jsonb) to authenticated;

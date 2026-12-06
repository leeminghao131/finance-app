-- TEST ONLY: qualify allocation CTE columns to avoid PL/pgSQL variable ambiguity.
create or replace function public.finance_v3_alloc(p_total bigint,p_people text[],p_rule jsonb,p_depth integer default 0)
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
  select *,row_number() over(order by parts.rem desc,parts.person collate "C") as rn,
  p_total-sum(base) over() as left_minor from parts
 ) select jsonb_object_agg(ranked.person,(ranked.base+case when ranked.rn<=ranked.left_minor then 1 else 0 end)::bigint) into result from ranked;
 return result;
end $$;

-- TEST ONLY: do not treat a normalized foreign bill as a native MYR refund.
create or replace function public.finance_v3_guard_refund() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;origin public.finance_v3_splits%rowtype;expected bigint;actual bigint;total_minor bigint;part jsonb;person text;part_minor bigint;used_minor numeric;limit_minor bigint;parts text[]:='{}';total_parts numeric:=0;self_minor bigint:=0;recipient text;method_name text;options jsonb;day date;obligations jsonb:='[]'::jsonb;cash_minor bigint:=0;recv bigint:=0;pay bigint:=0;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text
 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','refundId','splitId','expectedVersion','date','currency','originalMinor','totalMinor','recipientId','method','shares','note'])
 or p->>'kind' is distinct from 'refund.create' or p->>'currency' is distinct from 'MYR'
 or coalesce(p->>'operationId','')!~uuid_regex or coalesce(p->>'refundId','')!~uuid_regex or coalesce(p->>'splitId','')!~uuid_regex or octet_length(p::text)>100000 then raise exception 'Invalid refund owner or command' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-refund:'||own::text,0));
 expected:=public.finance_v3_minor(p->'expectedVersion');total_minor:=public.finance_v3_minor(p->'totalMinor');
 if expected is null or expected>=99999999999999 or total_minor is null or total_minor<1 or public.finance_v3_minor(p->'originalMinor') is distinct from total_minor or jsonb_typeof(p->'note') is distinct from 'string' or char_length(p->>'note')>1000 or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid refund amount or date';end if;
 day:=(p->>'date')::date;
 select * into origin from public.finance_v3_splits where user_id=own and id=(p->>'splitId')::uuid;
 if not found or origin.expense_date>day or day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date or (origin.payload->>'currency'<>'MYR' or origin.payload?'fx') then raise exception 'Refund outside original bill or date scope';end if;
 if to_char(day,'YYYY-MM-DD')<>p->>'date' then raise exception 'Invalid refund date';end if;
 select coalesce(max(r.version),0) into actual from public.finance_v3_refunds r where user_id=own and split_id=origin.id;
 if actual<>expected then raise exception 'Refund version conflict' using errcode='40001';end if;
 recipient:=p->>'recipientId';method_name:=p->>'method';
 if recipient is null or not (origin.payload->'participantIds'?recipient) then raise exception 'Refund recipient not in original bill';end if;
 if recipient='self' then
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method_name) not between 1 and 120 or btrim(method_name)<>method_name or method_name~'[[:cntrl:]]' then raise exception 'Actual refund account required';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (method_name=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method_name,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method_name,false)) then raise exception 'Unknown refund account';end if;
  cash_minor:=total_minor;
 elsif p->'method' is distinct from 'null'::jsonb then raise exception 'Friend refund cannot change owner cash';end if;
 if jsonb_typeof(p->'shares') is distinct from 'array' or jsonb_array_length(p->'shares') not between 1 and 200 then raise exception 'Explicit refund shares required';end if;
 for part in select x from jsonb_array_elements(p->'shares') x loop
  if not public.finance_v3_exact_keys(part,array['participantId','minor']) or jsonb_typeof(part->'participantId') is distinct from 'string' then raise exception 'Invalid refund allocation';end if;
  person:=part->>'participantId';part_minor:=public.finance_v3_minor(part->'minor');
  if person=any(parts) or part_minor is null or part_minor<1 then raise exception 'Duplicate or invalid refund share';end if;
  parts:=array_append(parts,person);total_parts:=total_parts+part_minor;
  select (a->>'minor')::bigint into limit_minor from jsonb_array_elements(origin.computed->'allocations') a where a->>'participantId'=person;
  if not found then raise exception 'Unknown original participant';end if;
  select coalesce(sum((a->>'minor')::numeric),0) into used_minor from public.finance_v3_refunds r cross join lateral jsonb_array_elements(r.payload->'shares') a where r.user_id=own and r.split_id=origin.id and a->>'participantId'=person;
  if used_minor+part_minor>limit_minor then raise exception 'Refund exceeds original participant share';end if;
  if person='self' then self_minor:=part_minor;
  elsif recipient='self' then
   obligations:=obligations||jsonb_build_array(jsonb_build_object('contactId',person,'direction','payable','minor',part_minor));
   pay:=pay+part_minor;
  end if;
 end loop;
 if total_parts<>total_minor then raise exception 'Refund shares do not equal refund';end if;
 if recipient<>'self' and self_minor>0 then
  recv:=self_minor;obligations:=jsonb_build_array(jsonb_build_object('contactId',recipient,'direction','receivable','minor',recv));
 end if;
 if -cash_minor<>-self_minor+recv-pay then raise exception 'Refund conservation failed';end if;
 select coalesce(jsonb_agg(x order by (x->>'contactId') collate "C",(x->>'direction') collate "C"),'[]'::jsonb) into obligations from jsonb_array_elements(obligations) x;
 new.id:=(p->>'refundId')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.split_id:=origin.id;new.version:=expected+1;new.refund_date:=day;
 new.computed:=jsonb_build_object('personalExpenseMinor',-self_minor,'cashMinor',cash_minor,'receivableMinor',recv,'payableMinor',pay,'obligations',obligations);
 new.created_at:=statement_timestamp();return new;
end $$;

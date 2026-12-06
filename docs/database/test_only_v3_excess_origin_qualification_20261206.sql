create or replace function public.finance_v3_debt_origin(p_key text) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare own uuid:=auth.uid();parts text[]:=string_to_array(p_key,':');s public.finance_v3_splits%rowtype;r public.finance_v3_refunds%rowtype;debt jsonb;day date; e public.finance_v3_debt_events%rowtype; excess_obj jsonb; opposite text;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or cardinality(parts)<>5 or parts[1] not in ('split','refund','overpayment') or parts[2]!~uuid_regex or parts[3]<>'debt' or parts[4]!~uuid_regex or parts[5] not in ('receivable','payable') then raise exception 'Invalid debt origin';end if;
 if parts[1]='overpayment' then
  select * into e from public.finance_v3_debt_events where user_id=own and id=parts[2]::uuid;
  if not found then raise exception 'Excess debt origin missing' using errcode='42501';end if;
  excess_obj:=e.payload->'excess';opposite:=case e.payload->>'direction' when 'receivable' then 'payable' when 'payable' then 'receivable' end;
  if e.payload->>'kind' is distinct from 'settlement' or coalesce(excess_obj->>'disposition','') not in ('refundable','credit') or e.payload->>'contactId' is distinct from parts[4] or opposite is distinct from parts[5] then raise exception 'Excess debt unavailable' using errcode='42501';end if;
  return jsonb_build_object('date',e.event_date,'activityId',excess_obj->'activityId','minor',excess_obj->'minor','cancelled',exists(select 1 from public.finance_v3_debt_events z where z.user_id=own and z.payload->>'reversesEventId'=e.id::text));
 elsif parts[1]='split' then
  select * into s from public.finance_v3_splits where user_id=own and id=parts[2]::uuid;
  if not found then raise exception 'Debt origin missing' using errcode='42501';end if;
  day:=s.expense_date;
  select x into debt from jsonb_array_elements(s.computed->'obligations') x where x->>'contactId'=parts[4] and x->>'direction'=parts[5];
 else
  select * into r from public.finance_v3_refunds where user_id=own and id=parts[2]::uuid;
  if not found then raise exception 'Refund debt origin missing' using errcode='42501';end if;
  select * into s from public.finance_v3_splits where user_id=own and id=r.split_id;
  if not found then raise exception 'Original bill missing' using errcode='42501';end if;
  day:=r.refund_date;
  select x into debt from jsonb_array_elements(r.computed->'obligations') x where x->>'contactId'=parts[4] and x->>'direction'=parts[5];
 end if;
 if debt is null or (debt->>'minor')::bigint<=0 then raise exception 'Original debt missing' using errcode='42501';end if;
 return jsonb_build_object('date',day,'activityId',s.payload->'activityId','minor',debt->'minor');
end $$;

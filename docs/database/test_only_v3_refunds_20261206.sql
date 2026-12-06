-- TEST ONLY. Append-only merchant refunds in MYR; no rewrite of original bills,
-- shares or settlements. Refund obligations have their own typed identities.
create table public.finance_v3_refunds(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,
 operation_id uuid not null,
 split_id uuid not null,
 version bigint not null check(version between 1 and 99999999999999),
 refund_date date not null,
 payload jsonb not null,
 computed jsonb not null,
 created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id), unique(user_id,operation_id), unique(user_id,split_id,version),
 foreign key(user_id,split_id) references public.finance_v3_splits(user_id,id)
);
alter table public.finance_v3_refunds enable row level security;
revoke all on public.finance_v3_refunds from public,anon,authenticated;
grant select,insert(payload) on public.finance_v3_refunds to authenticated;
create policy v3_refund_read on public.finance_v3_refunds for select to authenticated using((select auth.uid())=user_id);
create policy v3_refund_insert on public.finance_v3_refunds for insert to authenticated with check((select auth.uid())=user_id);
create function public.finance_v3_guard_refund() returns trigger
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
 if not found or origin.expense_date>day or day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date or origin.payload->>'currency'<>'MYR' then raise exception 'Refund outside original bill or date scope';end if;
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
revoke all on function public.finance_v3_guard_refund() from public,anon,authenticated;
create trigger v3_refund_validate before insert on public.finance_v3_refunds for each row execute function public.finance_v3_guard_refund();
create function public.finance_v3_create_refund(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid;saved public.finance_v3_refunds%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Refund owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-refund:'||own::text,0));
 select * into saved from public.finance_v3_refunds where user_id=own and operation_id=op;
 if not found then insert into public.finance_v3_refunds(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Refund operation ID reused' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.operation_id,'refundId',saved.id,'version',saved.version,'payload',saved.payload,'computed',saved.computed);
end $$;
revoke all on function public.finance_v3_create_refund(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_create_refund(jsonb) to authenticated;
-- Shared owner-scoped original debt lookup, for both original splits and refunds.
create function public.finance_v3_debt_origin(p_key text) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare own uuid:=auth.uid();parts text[]:=string_to_array(p_key,':');s public.finance_v3_splits%rowtype;r public.finance_v3_refunds%rowtype;debt jsonb;day date;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or cardinality(parts)<>5 or parts[1] not in ('split','refund') or parts[2]!~uuid_regex or parts[3]<>'debt' or parts[4]!~uuid_regex or parts[5] not in ('receivable','payable') then raise exception 'Invalid debt origin';end if;
 if parts[1]='split' then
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
revoke all on function public.finance_v3_debt_origin(text) from public,anon,authenticated;
grant execute on function public.finance_v3_debt_origin(text) to authenticated;
alter publication supabase_realtime add table public.finance_v3_refunds;
create or replace function public.finance_v3_guard_debt_event() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; own uuid:=auth.uid(); kind text; dir text; contact text;
 event_day date; event_seq bigint; last_seq bigint; cash numeric; recv numeric:=0; pay numeric:=0;
 target public.finance_v3_debt_events%rowtype;
 item jsonb; prior jsonb; debt_key text; keys text[]:='{}'; key_parts text[];
 origin jsonb; original_minor bigint; delta numeric; touches bigint;
 allocated bigint; expected bigint; remaining numeric; method text; options jsonb; first_scope text; current_scope text;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or
    not public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId']) or
    p->>'ownerId' is distinct from own::text or p->>'currency' is distinct from 'MYR' or
    coalesce(p->>'id','') !~ uuid_regex or coalesce(p->>'operationId','') !~ uuid_regex or coalesce(p->>'contactId','') !~ uuid_regex or
    jsonb_typeof(p->'allowCrossActivity') is distinct from 'boolean' or octet_length(p::text)>1000000
 then raise exception 'Invalid debt event owner or envelope' using errcode='42501';end if;
 -- All writers use the same per-owner transaction lock. The unique sequence
 -- also fails closed on stale MVCC snapshots or simultaneous sequence attempts.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt:'||own::text,0));
 event_seq:=public.finance_v3_minor(p->'sequence');
 select coalesce(max(e.sequence),0) into last_seq from public.finance_v3_debt_events e where e.user_id=own;
 if event_seq is null or event_seq<>last_seq+1 then raise exception 'Debt sequence conflict' using errcode='40001';end if;
 if coalesce(p->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid event date';end if;
 event_day:=(p->>'date')::date;
 if to_char(event_day,'YYYY-MM-DD')<>p->>'date' or event_day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid or future event date';end if;
 if jsonb_typeof(p->'cashMinor') is distinct from 'number' or p->>'cashMinor' !~ '^-?(0|[1-9][0-9]{0,13})$' then raise exception 'Invalid signed settlement cash';end if;
 cash:=(p->>'cashMinor')::numeric;kind:=p->>'kind';dir:=p->>'direction';contact:=p->>'contactId';method:=p->>'method';
 if jsonb_typeof(p->'allocations') is distinct from 'array' or jsonb_array_length(p->'allocations') not between 1 and 2000 then raise exception 'Explicit allocations required';end if;
 if kind='reverse' then
  if coalesce(p->>'reversesEventId','') !~ uuid_regex then raise exception 'Invalid reversal target';end if;
  select * into target from public.finance_v3_debt_events where user_id=own and id=(p->>'reversesEventId')::uuid;
  if not found or target.payload->>'kind'='reverse' or target.payload->>'contactId' is distinct from contact or
     event_day<target.event_date or target.payload->'direction' is distinct from p->'direction' or
     target.payload->'method' is distinct from p->'method' or cash<>-(target.payload->>'cashMinor')::numeric or
     jsonb_array_length(target.payload->'allocations')<>jsonb_array_length(p->'allocations') or
     exists(select 1 from public.finance_v3_debt_events e where e.user_id=own and e.payload->>'reversesEventId'=target.id::text)
  then raise exception 'Invalid or repeated reversal';end if;
 elsif p->'reversesEventId' is distinct from 'null'::jsonb then raise exception 'Unexpected reversal target';end if;

 for item in select x from jsonb_array_elements(p->'allocations') x loop
  if not public.finance_v3_exact_keys(item,array['debtKey','minor','expectedVersion']) or jsonb_typeof(item->'debtKey') is distinct from 'string' then raise exception 'Invalid allocation shape';end if;
  debt_key:=item->>'debtKey';key_parts:=string_to_array(debt_key,':');
  if cardinality(key_parts)<>5 or key_parts[1] not in ('split','refund') or key_parts[2] !~ uuid_regex or key_parts[3]<>'debt' or key_parts[4]<>contact or key_parts[5] not in ('receivable','payable') or debt_key=any(keys)
  then raise exception 'Invalid or duplicate debt key';end if;
  keys:=array_append(keys,debt_key);
  allocated:=public.finance_v3_minor(item->'minor');expected:=public.finance_v3_minor(item->'expectedVersion');
  if allocated is null or allocated<=0 or expected is null or expected<1 then raise exception 'Invalid allocation amount or version';end if;
  origin:=public.finance_v3_debt_origin(debt_key);
  if (origin->>'date')::date>event_day then raise exception 'Debt not available within owner and date scope';end if;
  current_scope:=coalesce(origin->>'activityId','');
  if first_scope is null then first_scope:=current_scope;
  elsif current_scope<>first_scope and p->'allowCrossActivity' is distinct from 'true'::jsonb then raise exception 'Cross-Activity confirmation required';end if;
  original_minor:=(origin->>'minor')::bigint;
  select coalesce(sum((a->>'minor')::numeric*case when e.payload->>'kind'='reverse' then -1 else 1 end),0),count(*)
   into delta,touches from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a
   where e.user_id=own and a->>'debtKey'=debt_key;
  if expected<>touches+1 then raise exception 'Debt version conflict' using errcode='40001';end if;
  remaining:=original_minor-delta;
  if kind='reverse' then
   select x into prior from jsonb_array_elements(target.payload->'allocations') x where x->>'debtKey'=debt_key;
   if not found or (prior->>'minor')::bigint<>allocated or remaining+allocated>original_minor then raise exception 'Reversal allocation mismatch';end if;
  elsif allocated>remaining then raise exception 'Debt overpayment';end if;
  if key_parts[5]='receivable' then recv:=recv+allocated;else pay:=pay+allocated;end if;
 end loop;
 if recv>9007199254740991 or pay>9007199254740991 then raise exception 'Debt amount exceeds safe precision';end if;
 if kind='settlement' then
  if not coalesce((dir='receivable' and recv>0 and pay=0 and cash=recv) or (dir='payable' and pay>0 and recv=0 and cash=-pay),false) then raise exception 'Settlement cash/direction mismatch';end if;
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method) not between 1 and 120 or btrim(method)<>method or method~'[[:cntrl:]]' then raise exception 'Invalid cash method';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (method=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method,false)) then raise exception 'Unknown owner cash method';end if;
 elsif kind='offset' then
  if recv=0 or recv<>pay or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Invalid noncash offset';end if;
 elsif kind is distinct from 'reverse' then raise exception 'Unsupported debt event';end if;
 new.id:=(p->>'id')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.sequence:=event_seq;new.event_date:=event_day;new.created_at:=statement_timestamp();
 return new;
end $$;


create or replace function public.finance_v3_guard_debt_state() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;parts text[];origin jsonb;expected bigint;last_version bigint;due date;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or
  not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','debtKey','expectedVersion','dueDate','readRevision']) or
  p->>'kind' is distinct from 'debt.state' or coalesce(p->>'operationId','') !~ uuid_regex or
  jsonb_typeof(p->'debtKey') is distinct from 'string' or octet_length(p::text)>10000
 then raise exception 'Invalid debt notification owner or envelope' using errcode='42501';end if;
 parts:=string_to_array(p->>'debtKey',':');
 if cardinality(parts)<>5 or parts[1] not in ('split','refund') or parts[2]!~uuid_regex or parts[3]<>'debt' or parts[4]!~uuid_regex or parts[5] not in ('receivable','payable') then raise exception 'Invalid debt key';end if;
 origin:=public.finance_v3_debt_origin(p->>'debtKey');
 if p->'dueDate' is distinct from 'null'::jsonb then
  if jsonb_typeof(p->'dueDate') is distinct from 'string' or p->>'dueDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid debt due date';end if;
  due:=(p->>'dueDate')::date;
  if due<(origin->>'date')::date or to_char(due,'YYYY-MM-DD')<>p->>'dueDate' then raise exception 'Due date before debt or invalid';end if;
 end if;
 if p->'readRevision' is distinct from 'null'::jsonb and (jsonb_typeof(p->'readRevision') is distinct from 'string' or char_length(p->>'readRevision') not between 1 and 256 or p->>'readRevision'~'[[:cntrl:]]') then raise exception 'Invalid read revision';end if;
 expected:=public.finance_v3_minor(p->'expectedVersion');
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-debt-state:'||own::text,0));
 select coalesce(max(version),0) into last_version from public.finance_v3_debt_state_events where user_id=own and debt_key=p->>'debtKey';
 if expected is null or expected<>last_version then raise exception 'Debt notification version conflict' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.debt_key:=p->>'debtKey';new.version:=expected+1;new.created_at:=statement_timestamp();return new;
end $$;

-- TEST ONLY: a single statement-level MVCC snapshot of every currently implemented V3 authority.
-- SQL STABLE + SECURITY INVOKER; RLS remains active; explicit expected-owner binding.
-- No writes; no dynamic SQL; complete count + size gates, never truncated success.
create or replace function public.finance_v3_snapshot(p_expected_owner uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare own uuid:=auth.uid(); result jsonb;
begin
 if own is null or p_expected_owner is distinct from own then raise exception 'Snapshot owner mismatch' using errcode='42501';end if;
 -- All data retrieval below is ONE SQL statement under the calling query's MVCC snapshot.
 -- Explicit wire columns for legacy records/transfer/settings; bigint IDs encoded as strings.
 with
 r as (select id, jsonb_build_object('id',id::text,'user_id',user_id,'type',type,'amount',amount,'category',category,'method',method,'note',note,'date',date,'created_at',created_at,'updated_at',updated_at,'version',version,'deleted_at',deleted_at,'fx_currency',fx_currency,'fx_amount',fx_amount,'fx_rate',fx_rate,'fx_rate_date',fx_rate_date,'fx_provider',fx_provider) j from public.records where user_id=own limit 250001),
 t as (select id,jsonb_build_object('id',id::text,'user_id',user_id,'from_method',from_method,'to_method',to_method,'amount',amount,'note',note,'date',date,'created_at',created_at,'updated_at',updated_at,'version',version,'deleted_at',deleted_at) j from public.transfers where user_id=own limit 250001),
 a as (select id,to_jsonb(x) j from public.finance_activities x where user_id=own limit 1001),
 l as (select id,to_jsonb(x)||jsonb_build_object('record_id',record_id::text) j from public.finance_activity_links x where user_id=own limit 250001),
 c as (select id,to_jsonb(x) j from public.finance_claims x where user_id=own limit 250001),
 cr as (select id,to_jsonb(x) j from public.finance_claim_repayments x where user_id=own limit 250001),
 m as (select month,to_jsonb(x) j from public.monthly_budgets x where user_id=own limit 1001),
 ct as (select id,to_jsonb(x) j from public.finance_v3_contacts x where user_id=own limit 250001),
 sp as (select id,to_jsonb(x) j from public.finance_v3_splits x where user_id=own limit 250001),
 de as (select sequence,to_jsonb(x) j from public.finance_v3_debt_events x where user_id=own limit 250001),
 ao as (select id,to_jsonb(x) j from public.finance_v3_activity_operations x where user_id=own limit 250001),
 ds as (select id,to_jsonb(x) j from public.finance_v3_debt_state_events x where user_id=own limit 250001),
 rc as (select id,to_jsonb(x) j from public.finance_v3_receipts x where user_id=own limit 250001),
 so as (select id,to_jsonb(x) j from public.finance_v3_settings_operations x where user_id=own limit 250001),
 lo as (select id,to_jsonb(x) j from public.finance_v3_legacy_operations x where user_id=own limit 250001),
 rf as (select id,to_jsonb(x) j from public.finance_v3_refunds x where user_id=own limit 250001),
 st as (select jsonb_build_object('user_id',user_id,'category_budgets',category_budgets,'custom_options',custom_options,'version',version,'forecast_plans',forecast_plans,'opening_balances',opening_balances,'savings_goals',savings_goals,'saved_filters',saved_filters,'recurring_bills',recurring_bills,'review_state',review_state,'account_checks',account_checks) j from public.user_settings where user_id=own)
 select jsonb_build_object('schemaVersion',1,'ownerId',own,'asOfDate',(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date,
 'sources',jsonb_build_object(
 'records',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from r),
 'transfers',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from t),
 'activities',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from a),
 'activityLinks',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from l),
 'claims',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from c),
 'repayments',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from cr),
 'monthRows',(select coalesce(jsonb_agg(j order by month desc),'[]'::jsonb) from m),
 'contacts',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from ct),
 'splits',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from sp),
 'debtEvents',(select coalesce(jsonb_agg(j order by sequence),'[]'::jsonb) from de),
 'activityOperations',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from ao),
 'debtStates',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from ds),
 'receipts',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from rc),
 'settingsOperations',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from so),
 'legacyOperations',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from lo),
 'refunds',(select coalesce(jsonb_agg(j order by id),'[]'::jsonb) from rf),
 'settingsRow',(select j from st)),
 'counts',jsonb_build_object('records',(select count(*) from r),'transfers',(select count(*) from t),'activities',(select count(*) from a),'activityLinks',(select count(*) from l),'claims',(select count(*) from c),'repayments',(select count(*) from cr),'monthRows',(select count(*) from m),'contacts',(select count(*) from ct),'splits',(select count(*) from sp),'debtEvents',(select count(*) from de),'activityOperations',(select count(*) from ao),'debtStates',(select count(*) from ds),'receipts',(select count(*) from rc),'settingsOperations',(select count(*) from so),'legacyOperations',(select count(*) from lo),'refunds',(select count(*) from rf),'settingsRow',(select count(*) from st)))
 into result;
 if exists(select 1 from jsonb_each_text(result->'counts') e where e.value::bigint>case when e.key='settingsRow' then 1 when e.key in ('activities','monthRows') then 1000 else 250000 end)
  or octet_length(result::text)>64*1024*1024 then raise exception 'Finance snapshot exceeds safe complete-read limit';end if;
 return result;
end $$;
revoke all on function public.finance_v3_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_v3_snapshot(uuid) to authenticated;

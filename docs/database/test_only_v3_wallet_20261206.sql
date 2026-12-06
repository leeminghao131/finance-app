-- TEST ONLY. Independent append-only foreign cash authority. Not yet exposed
-- in the UI until every balance consumer and encrypted sync are integrated.
create table public.finance_v3_wallet_events(
 user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
 id uuid not null,currency text not null,version bigint not null check(version between 1 and 99999999999999),
 event_date date not null,payload jsonb not null,computed jsonb not null,created_at timestamptz not null default statement_timestamp(),
 primary key(user_id,id),unique(user_id,currency,version)
);
alter table public.finance_v3_wallet_events enable row level security;
revoke all on public.finance_v3_wallet_events from public,anon,authenticated;
grant select,insert(payload) on public.finance_v3_wallet_events to authenticated;
create policy v3_wallet_read on public.finance_v3_wallet_events for select to authenticated using((select auth.uid())=user_id);
create policy v3_wallet_insert on public.finance_v3_wallet_events for insert to authenticated with check((select auth.uid())=user_id);
create function public.finance_v3_guard_wallet() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); p jsonb:=new.payload; prior public.finance_v3_wallet_events%rowtype;
 k text; curr text; expected bigint; qty bigint; amount_minor bigint; day date; options jsonb; method_name text; category_name text;
 before_state jsonb; after_state jsonb; old_qty bigint; old_cost bigint; new_qty numeric; new_cost numeric; released bigint:=0; cash_delta bigint:=0; expense_delta bigint:=0; fx_delta bigint:=0;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','currency','expectedVersion','date','foreignMinor','myrMinor','method','category','note']) or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>10000 then raise exception 'Invalid foreign cash owner/envelope' using errcode='42501';end if;
 k:=p->>'kind';curr:=p->>'currency';expected:=public.finance_v3_minor(p->'expectedVersion');qty:=public.finance_v3_minor(p->'foreignMinor');
 if coalesce(k,'') not in ('wallet.acquire','wallet.spend','wallet.exchange-back') or coalesce(curr,'') not in ('SGD','CNY','JPY','THB','USD','EUR','GBP','KRW','TWD','HKD','IDR','AUD','VND') or expected is null or expected>=99999999999999 or qty is null or qty<1 or jsonb_typeof(p->'note') is distinct from 'string' or char_length(p->>'note')>1000 or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid foreign cash command';end if;
 day:=(p->>'date')::date;
 if to_char(day,'YYYY-MM-DD')<>p->>'date' or day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'Invalid actual foreign cash date';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-wallet:'||own::text,0));
 select * into prior from public.finance_v3_wallet_events where user_id=own and currency=curr order by version desc limit 1;
 if found then
  before_state:=prior.computed->'after';
  if expected<>prior.version then raise exception 'Foreign cash revision conflict' using errcode='40001';end if;
  if day<prior.event_date then raise exception 'Foreign cash operations must follow chronological dates';end if;
 else
  if expected<>0 then raise exception 'Foreign cash revision conflict' using errcode='40001';end if;
  before_state:=jsonb_build_object('currency',curr,'foreignMinor',0,'costMinor',0,'version',0,'lastDate',null);
 end if;
 old_qty:=(before_state->>'foreignMinor')::bigint;old_cost:=(before_state->>'costMinor')::bigint;
 select custom_options into options from public.user_settings where user_id=own;
 if k='wallet.spend' then
  category_name:=p->>'category';
  if p->'method' is distinct from 'null'::jsonb or p->'myrMinor' is distinct from 'null'::jsonb or jsonb_typeof(p->'category') is distinct from 'string' or char_length(category_name) not between 1 and 120 or btrim(category_name)<>category_name or category_name~'[[:cntrl:]]' then raise exception 'Foreign cash spending must not debit MYR';end if;
  if not (category_name=any(array['饮食','教育','住房','日用','交通','娱乐','运动','医疗','美容']) or coalesce(jsonb_typeof(options->'expenseCategories')='array' and (options->'expenseCategories')?category_name,false)) then raise exception 'Unknown expense category';end if;
 else
  method_name:=p->>'method';amount_minor:=public.finance_v3_minor(p->'myrMinor');
  if p->'category' is distinct from 'null'::jsonb or jsonb_typeof(p->'method') is distinct from 'string' or char_length(method_name) not between 1 and 120 or btrim(method_name)<>method_name or method_name~'[[:cntrl:]]' or amount_minor is null or k='wallet.acquire' and amount_minor<1 then raise exception 'Exchange requires actual MYR account and amount';end if;
  if not (method_name=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method_name,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method_name,false)) then raise exception 'Unknown MYR cash method';end if;
 end if;
 if k='wallet.acquire' then
  new_qty:=old_qty::numeric+qty;new_cost:=old_cost::numeric+amount_minor;cash_delta:=-amount_minor;
 else
  if qty>old_qty then raise exception 'Insufficient foreign cash';end if;
  released:=case when qty=old_qty then old_cost else round(qty::numeric*old_cost/old_qty)::bigint end;
  new_qty:=old_qty-qty;new_cost:=old_cost-released;
  if k='wallet.spend' then expense_delta:=released;
  else cash_delta:=amount_minor;fx_delta:=amount_minor-released;end if;
 end if;
 if new_qty<0 or new_cost<0 or new_qty>99999999999999 or new_cost>99999999999999 or new_qty=0 and new_cost<>0 or new_cost-old_cost+cash_delta<>fx_delta-expense_delta then raise exception 'Foreign cash conservation failure';end if;
 new.id:=(p->>'operationId')::uuid;new.currency:=curr;new.version:=expected+1;new.event_date:=day;
 after_state:=jsonb_build_object('currency',curr,'foreignMinor',new_qty::bigint,'costMinor',new_cost::bigint,'version',new.version,'lastDate',day);
 new.computed:=jsonb_build_object('before',before_state,'after',after_state,'myrCashDeltaMinor',cash_delta,'bookCostReleasedMinor',released,'personalExpenseMinor',expense_delta,'realizedFxDeltaMinor',fx_delta);
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_wallet() from public,anon,authenticated;
create trigger v3_wallet_validate before insert on public.finance_v3_wallet_events for each row execute function public.finance_v3_guard_wallet();
create function public.finance_v3_apply_wallet(p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();op uuid;saved public.finance_v3_wallet_events%rowtype;
begin
 if own is null or p_payload->>'ownerId' is distinct from own::text then raise exception 'Foreign cash owner mismatch' using errcode='42501';end if;
 op:=(p_payload->>'operationId')::uuid;if op is null then raise exception 'Operation ID required';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-wallet:'||own::text,0));
 select * into saved from public.finance_v3_wallet_events where user_id=own and id=op;
 if not found then insert into public.finance_v3_wallet_events(payload) values(p_payload) returning * into saved;end if;
 if saved.payload is distinct from p_payload then raise exception 'Foreign cash operation conflict' using errcode='23505';end if;
 return jsonb_build_object('status','committed','ownerId',saved.user_id,'operationId',saved.id,'version',saved.version,'payload',saved.payload,'computed',saved.computed);
end $$;
revoke all on function public.finance_v3_apply_wallet(jsonb) from public,anon,authenticated;
grant execute on function public.finance_v3_apply_wallet(jsonb) to authenticated;
alter publication supabase_realtime add table public.finance_v3_wallet_events;

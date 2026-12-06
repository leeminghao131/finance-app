-- TEST ONLY. Atomic foreign wallet debt settlement and latest-movement reversal.
create or replace function public.finance_v3_guard_wallet() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); p jsonb:=new.payload; prior public.finance_v3_wallet_events%rowtype;
 k text; curr text; expected bigint; qty bigint; amount_minor bigint; day date; options jsonb; method_name text; category_name text;
 activity_mode text; aid uuid; active_id uuid; a public.finance_activities%rowtype; before_state jsonb; after_state jsonb; old_qty bigint; old_cost bigint; new_qty numeric; new_cost numeric; released bigint:=0; cash_delta bigint:=0; expense_delta bigint:=0; fx_delta bigint:=0; debt_payload jsonb; original_debt jsonb; original_wallet public.finance_v3_wallet_events%rowtype; nominal_total numeric; linked_delta bigint:=0;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','currency','expectedVersion','date','foreignMinor','myrMinor','method','category','note','activityMode','activityId','activityVersion']) or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>10000 then raise exception 'Invalid foreign cash owner/envelope' using errcode='42501';end if;
 k:=p->>'kind';curr:=p->>'currency';expected:=public.finance_v3_minor(p->'expectedVersion');qty:=public.finance_v3_minor(p->'foreignMinor');
 if coalesce(k,'') not in ('wallet.acquire','wallet.spend','wallet.exchange-back','wallet.refund','wallet.debt-in','wallet.debt-out') or coalesce(curr,'') not in ('SGD','CNY','JPY','THB','USD','EUR','GBP','KRW','TWD','HKD','IDR','AUD','VND') or expected is null or expected>=99999999999999 or qty is null or qty<1 or jsonb_typeof(p->'note') is distinct from 'string' or char_length(p->>'note')>1000 or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid foreign cash command';end if;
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
 -- Freeze expense Activity exactly as in ordinary/split records.
 activity_mode:=p->>'activityMode';
 if coalesce(activity_mode,'') not in ('auto','exclude','explicit') or k<>'wallet.spend' and activity_mode<>'exclude' then raise exception 'Invalid wallet Activity mode';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||own::text,0));
 select id into active_id from public.finance_activities where user_id=own and status='active';
 if p->'activityId'='null'::jsonb then
  if p->'activityVersion' is distinct from 'null'::jsonb or activity_mode='explicit' then raise exception 'Invalid wallet null Activity';end if;
 else
  if jsonb_typeof(p->'activityId') is distinct from 'string' or coalesce(p->>'activityId','')!~uuid_regex or activity_mode='exclude' then raise exception 'Invalid wallet Activity';end if;
  aid:=(p->>'activityId')::uuid;
  select * into a from public.finance_activities where user_id=own and id=aid;
  if not found or a.version is distinct from public.finance_v3_minor(p->'activityVersion') then raise exception 'Wallet Activity revision conflict' using errcode='40001';end if;
 end if;
 if activity_mode='auto' and aid is distinct from active_id then raise exception 'Active Activity changed' using errcode='40001';end if;
 select custom_options into options from public.user_settings where user_id=own;
 if k='wallet.spend' then
  category_name:=p->>'category';
  if p->'method' is distinct from 'null'::jsonb or p->'myrMinor' is distinct from 'null'::jsonb or jsonb_typeof(p->'category') is distinct from 'string' or char_length(category_name) not between 1 and 120 or btrim(category_name)<>category_name or category_name~'[[:cntrl:]]' then raise exception 'Foreign cash spending must not debit MYR';end if;
  if not (category_name=any(array['饮食','教育','住房','日用','交通','娱乐','运动','医疗','美容']) or coalesce(jsonb_typeof(options->'expenseCategories')='array' and (options->'expenseCategories')?category_name,false)) then raise exception 'Unknown expense category';end if;
 elsif k in ('wallet.debt-in','wallet.debt-out') then
  amount_minor:=public.finance_v3_minor(p->'myrMinor');
  select e.payload into debt_payload from public.finance_v3_debt_events e where e.user_id=own and e.id::text=p->>'operationId';
  if not found or not debt_payload?'walletFunding' or debt_payload->'walletFunding'->'expectedVersion' is distinct from p->'expectedVersion' or debt_payload->>'date' is distinct from p->>'date' or debt_payload->>'method' is distinct from 'WALLET:'||curr or p->>'note' is distinct from 'Linked debt: '||(debt_payload->>'id') or p->'method' is distinct from 'null'::jsonb or p->'category' is distinct from 'null'::jsonb or amount_minor is null or amount_minor<1 or abs((debt_payload->>'cashMinor')::numeric)<>amount_minor or k is distinct from (case when (debt_payload->>'cashMinor')::numeric>0 then 'wallet.debt-in' else 'wallet.debt-out' end) then raise exception 'Missing linked wallet debt';end if;
  original_debt:=debt_payload;
  if debt_payload->>'kind'='reverse' then
   select e.payload into original_debt from public.finance_v3_debt_events e where e.user_id=own and e.id::text=debt_payload->>'reversesEventId';
   select * into original_wallet from public.finance_v3_wallet_events e where e.user_id=own and e.id::text=original_debt->>'id';
   if not found or prior.id is distinct from original_wallet.id then raise exception 'Reverse later wallet movements before this settlement' using errcode='40001';end if;
  end if;
  nominal_total:=coalesce((original_debt->'native'->>'foreignMinor')::numeric,(select sum((a->>'foreignMinor')::numeric) from jsonb_array_elements(original_debt->'native'->'allocations') a));
  if nominal_total is distinct from qty::numeric or original_debt->'native'->>'currency' is distinct from curr then raise exception 'Wallet debt nominal mismatch';end if;
 elsif k='wallet.refund' then
  amount_minor:=public.finance_v3_minor(p->'myrMinor');
  if p->'category' is distinct from 'null'::jsonb or p->'method' is distinct from 'null'::jsonb or amount_minor is null or amount_minor<1 or not exists(select 1 from public.finance_v3_refunds r where r.user_id=own and r.id::text=p->>'operationId' and r.payload?'walletFunding' and r.payload->>'recipientId'='self' and r.payload->'walletFunding'->'expectedVersion'=p->'expectedVersion' and r.payload->'fx'->>'currency'=curr and r.payload->'originalMinor'=p->'foreignMinor' and r.payload->'totalMinor'=p->'myrMinor' and r.refund_date=day and p->>'note'='Linked refund: '||r.id::text) then raise exception 'Missing linked foreign wallet refund';end if;
 else
  method_name:=p->>'method';amount_minor:=public.finance_v3_minor(p->'myrMinor');
  if p->'category' is distinct from 'null'::jsonb or jsonb_typeof(p->'method') is distinct from 'string' or char_length(method_name) not between 1 and 120 or btrim(method_name)<>method_name or method_name~'[[:cntrl:]]' or amount_minor is null or k='wallet.acquire' and amount_minor<1 then raise exception 'Exchange requires actual MYR account and amount';end if;
  if not (method_name=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method_name,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method_name,false)) then raise exception 'Unknown MYR cash method';end if;
 end if;
 if k in ('wallet.debt-in','wallet.debt-out') then
  linked_delta:=case when k='wallet.debt-in' then amount_minor else -amount_minor end;
  if k='wallet.debt-out' and (qty>old_qty or amount_minor>old_cost) then raise exception 'Insufficient foreign cash';end if;
  if k='wallet.debt-out' and debt_payload->>'kind'<>'reverse' and amount_minor<>(case when qty=old_qty then old_cost else round(qty::numeric*old_cost/old_qty)::bigint end) then raise exception 'Wallet debt weighted cost mismatch';end if;
  new_qty:=old_qty::numeric+case when k='wallet.debt-in' then qty else -qty end;new_cost:=old_cost::numeric+linked_delta;
  released:=case when k='wallet.debt-out' then amount_minor else 0 end;
  if debt_payload->>'kind'='reverse' and (new_qty is distinct from (original_wallet.computed->'before'->>'foreignMinor')::numeric or new_cost is distinct from (original_wallet.computed->'before'->>'costMinor')::numeric) then raise exception 'Wallet reversal must restore latest movement';end if;
 elsif k in ('wallet.acquire','wallet.refund') then
  new_qty:=old_qty::numeric+qty;new_cost:=old_cost::numeric+amount_minor;cash_delta:=case when k='wallet.acquire' then -amount_minor else 0 end;
 else
  if qty>old_qty then raise exception 'Insufficient foreign cash';end if;
  released:=case when qty=old_qty then old_cost else round(qty::numeric*old_cost/old_qty)::bigint end;
  new_qty:=old_qty-qty;new_cost:=old_cost-released;
  if k='wallet.spend' then expense_delta:=released;
  else cash_delta:=amount_minor;fx_delta:=amount_minor-released;end if;
 end if;
 if new_qty<0 or new_cost<0 or new_qty>99999999999999 or new_cost>99999999999999 or new_qty=0 and new_cost<>0 or new_cost-old_cost+cash_delta<>fx_delta-expense_delta+linked_delta+(case when k='wallet.refund' then amount_minor else 0 end) then raise exception 'Foreign cash conservation failure';end if;
 new.id:=(p->>'operationId')::uuid;new.currency:=curr;new.version:=expected+1;new.event_date:=day;
 after_state:=jsonb_build_object('currency',curr,'foreignMinor',new_qty::bigint,'costMinor',new_cost::bigint,'version',new.version,'lastDate',day);
 new.computed:=jsonb_build_object('before',before_state,'after',after_state,'myrCashDeltaMinor',cash_delta,'bookCostReleasedMinor',released,'personalExpenseMinor',expense_delta,'realizedFxDeltaMinor',fx_delta);
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_wallet() from public,anon,authenticated;

-- TEST ONLY. Extend immutable refund guard; no changes to existing rows. Original foreign quantity and confirmed MYR allocation are both capped.

-- TEST ONLY: native multi-debt settlement and equal-nominal offsets. Preserve original single-debt event format and immutable financial history.
-- TEST ONLY: immutable denomination and nominal repayment events; existing MYR ledger preserved.
create or replace function public.finance_v3_guard_debt_event() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; own uuid:=auth.uid(); kind text; dir text; contact text;
 event_day date; event_seq bigint; last_seq bigint; cash numeric; recv numeric:=0; pay numeric:=0;
 target public.finance_v3_debt_events%rowtype;
 item jsonb; prior jsonb; debt_key text; keys text[]:='{}'; key_parts text[];
 origin jsonb; original_minor bigint; delta numeric; touches bigint;
 allocated bigint; expected bigint; remaining numeric; method text; options jsonb; first_scope text; current_scope text; excess_obj jsonb; excess_minor bigint:=0; excess_scope text; selected_scope boolean:=false; excess_key text; excess_used numeric; fx_obj jsonb; fx_digits int; fx_rate numeric; fx_original bigint; fx_actual bigint; fx_principal numeric; native_obj jsonb; agreement jsonb; nominal_used numeric; nominal_remaining numeric; nominal_delta bigint; nominal_after numeric; book_release numeric; native_batch boolean:=false; nominal_recv numeric:=0; nominal_pay numeric:=0; n_item jsonb;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or
    not (public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','excess']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','fx']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','native']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','native','walletFunding']) or public.finance_v3_exact_keys(p,array['id','operationId','sequence','ownerId','contactId','date','currency','kind','direction','method','cashMinor','allocations','allowCrossActivity','reversesEventId','walletFunding'])) or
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
 if p?'walletFunding' then
  if not coalesce(public.finance_v3_exact_keys(p->'walletFunding',array['expectedVersion']),false) or public.finance_v3_minor(p->'walletFunding'->'expectedVersion') is null or public.finance_v3_minor(p->'walletFunding'->'expectedVersion')>=99999999999999 or p->>'id'=p->>'operationId' or not coalesce((kind='settlement' and p?'native' and method='WALLET:'||(p->'native'->>'currency')) or (kind='reverse' and method like 'WALLET:%'),false) then raise exception 'Invalid wallet settlement funding';end if;
 end if;
 if p?'native' then
  native_obj:=p->'native';
  if coalesce(native_obj->>'currency','') not in ('SGD','CNY','JPY','THB','USD','EUR','GBP','KRW','TWD','HKD','IDR','AUD','VND') or native_obj->'confirmed' is distinct from 'true'::jsonb then raise exception 'Explicit native currency agreement required';end if;
  if public.finance_v3_exact_keys(native_obj,array['currency','foreignMinor','confirmed']) then
   nominal_delta:=public.finance_v3_minor(native_obj->'foreignMinor');
   if coalesce(kind,'') not in ('denominate','settlement') or nominal_delta is null or nominal_delta<1 or p->'allowCrossActivity' is distinct from 'false'::jsonb or coalesce(dir,'') not in ('receivable','payable') then raise exception 'Explicit single-debt native currency agreement required';end if;
   if kind='denominate' and (cash<>0 or p->'method' is distinct from 'null'::jsonb) then raise exception 'Denomination must not move cash';end if;
   if kind='settlement' and cash*(case when dir='receivable' then 1 else -1 end)<=0 then raise exception 'Actual converted MYR cash required';end if;
  elsif public.finance_v3_exact_keys(native_obj,array['currency','allocations','confirmed']) then
   native_batch:=true;
   if coalesce(kind,'') not in ('settlement','offset') or jsonb_typeof(native_obj->'allocations') is distinct from 'array' then raise exception 'Explicit native batch allocations required';end if;
   if kind='settlement' and (coalesce(dir,'') not in ('receivable','payable') or cash*(case when dir='receivable' then 1 else -1 end)<=0) then raise exception 'Invalid native batch settlement direction or cash';end if;
   if kind='offset' and (cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb) then raise exception 'Native offset requires equal opposite nominal amounts without cash';end if;
  else raise exception 'Explicit native currency agreement required';
  end if;
 elsif kind='denominate' then raise exception 'Explicit denomination agreement required';
 end if;
 if p?'fx' then
  fx_obj:=p->'fx';
  if kind is distinct from 'settlement' or p?'excess' or not public.finance_v3_exact_keys(fx_obj,array['currency','foreignMinor','rate','actualMyrMinor','confirmDifference']) or fx_obj->'confirmDifference' is distinct from 'true'::jsonb or coalesce(dir,'') not in ('receivable','payable') then raise exception 'Explicit cross-currency settlement confirmation required';end if;
  fx_digits:=case when fx_obj->>'currency' in ('JPY','KRW','VND') then 0 when fx_obj->>'currency' in ('SGD','CNY','THB','USD','EUR','GBP','TWD','HKD','IDR','AUD') then 2 end;
  if fx_digits is null or jsonb_typeof(fx_obj->'rate') is distinct from 'string' or coalesce(fx_obj->>'rate','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,12})?$' then raise exception 'Invalid FX settlement rate or currency';end if;
  fx_rate:=(fx_obj->>'rate')::numeric;fx_original:=public.finance_v3_minor(fx_obj->'foreignMinor');fx_actual:=public.finance_v3_minor(fx_obj->'actualMyrMinor');
  if fx_rate<=0 or fx_rate>1000000000 or fx_original is null or fx_original<=0 or fx_actual is null or fx_actual<=0 then raise exception 'Invalid FX settlement amount';end if;
  fx_principal:=round(fx_original::numeric*fx_rate*100/(case fx_digits when 0 then 1 else 100 end));
  if fx_principal<1 or fx_principal>99999999999999 or cash<>(case when dir='receivable' then fx_actual else -fx_actual end) then raise exception 'FX settlement actual MYR cash mismatch';end if;
 end if;
 if p?'excess' then
  excess_obj:=p->'excess';
  if kind is distinct from 'settlement' or not public.finance_v3_exact_keys(excess_obj,array['minor','disposition','activityId']) or coalesce(excess_obj->>'disposition','') not in ('refundable','gift','credit','rounding') then raise exception 'Explicit valid overpayment disposition required';end if;
  excess_minor:=public.finance_v3_minor(excess_obj->'minor');
  if excess_minor is null or excess_minor<=0 or (excess_obj->'activityId' is distinct from 'null'::jsonb and (jsonb_typeof(excess_obj->'activityId') is distinct from 'string' or coalesce(excess_obj->>'activityId','')!~uuid_regex)) then raise exception 'Invalid excess amount or scope';end if;
  excess_scope:=coalesce(excess_obj->>'activityId','');
 end if;
 if jsonb_typeof(p->'allocations') is distinct from 'array' or jsonb_array_length(p->'allocations') not between 1 and 2000 then raise exception 'Explicit allocations required';end if;
 if native_batch then
  if jsonb_array_length(native_obj->'allocations')<>jsonb_array_length(p->'allocations') then raise exception 'Native batch allocation count mismatch';end if;
 elsif native_obj is not null and jsonb_array_length(p->'allocations')<>1 then raise exception 'Explicit single-debt native currency agreement required';end if;
 if kind='reverse' then
  if coalesce(p->>'reversesEventId','') !~ uuid_regex then raise exception 'Invalid reversal target';end if;
  select * into target from public.finance_v3_debt_events where user_id=own and id=(p->>'reversesEventId')::uuid;
  if not found or target.payload->>'kind' in ('reverse','denominate') or target.payload->>'contactId' is distinct from contact or
     event_day<target.event_date or target.payload->'direction' is distinct from p->'direction' or
     target.payload->'method' is distinct from p->'method' or cash<>-(target.payload->>'cashMinor')::numeric or
     jsonb_array_length(target.payload->'allocations')<>jsonb_array_length(p->'allocations') or
     exists(select 1 from public.finance_v3_debt_events e where e.user_id=own and e.payload->>'reversesEventId'=target.id::text)
  then raise exception 'Invalid or repeated reversal';end if;
  if (target.payload?'walletFunding') is distinct from (p?'walletFunding') then raise exception 'Wallet reversal funding mismatch';end if;
  if target.payload->'excess'->>'disposition' in ('refundable','credit') then
   excess_key:='overpayment:'||target.id::text||':debt:'||contact||':'||case target.payload->>'direction' when 'receivable' then 'payable' else 'receivable' end;
   select coalesce(sum((a->>'minor')::numeric*case when e.payload->>'kind'='reverse' then -1 else 1 end),0) into excess_used
    from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own and a->>'debtKey'=excess_key;
   if excess_used<>0 then raise exception 'Reverse applications of excess balance before reversing original settlement';end if;
  end if;
 elsif p->'reversesEventId' is distinct from 'null'::jsonb then raise exception 'Unexpected reversal target';end if;

 for item in select x from jsonb_array_elements(p->'allocations') x loop
  if not public.finance_v3_exact_keys(item,array['debtKey','minor','expectedVersion']) or jsonb_typeof(item->'debtKey') is distinct from 'string' then raise exception 'Invalid allocation shape';end if;
  debt_key:=item->>'debtKey';key_parts:=string_to_array(debt_key,':');
  if cardinality(key_parts)<>5 or key_parts[1] not in ('split','refund','overpayment','fx-confirmation') or key_parts[2] !~ uuid_regex or key_parts[3]<>'debt' or key_parts[4]<>contact or key_parts[5] not in ('receivable','payable') or debt_key=any(keys)
  then raise exception 'Invalid or duplicate debt key';end if;
  keys:=array_append(keys,debt_key);
  if native_batch then
   n_item:=native_obj->'allocations'->(cardinality(keys)-1);
   if not coalesce(public.finance_v3_exact_keys(n_item,array['debtKey','foreignMinor']),false) or n_item->>'debtKey' is distinct from debt_key then raise exception 'Invalid native batch allocation identity';end if;
   nominal_delta:=public.finance_v3_minor(n_item->'foreignMinor');
   if nominal_delta is null or nominal_delta<1 then raise exception 'Invalid native batch amount';end if;
   if key_parts[5]='receivable' then nominal_recv:=nominal_recv+nominal_delta;else nominal_pay:=nominal_pay+nominal_delta;end if;
  end if;
  allocated:=public.finance_v3_minor(item->'minor');expected:=public.finance_v3_minor(item->'expectedVersion');
  if allocated is null or allocated<=0 or expected is null or expected<1 then raise exception 'Invalid allocation amount or version';end if;
  origin:=public.finance_v3_debt_origin(debt_key);
  if coalesce((origin->>'cancelled')::boolean,false) or (origin->>'date')::date>event_day then raise exception 'Debt not available within owner and date scope';end if;
  current_scope:=coalesce(origin->>'activityId','');
  if first_scope is null then first_scope:=current_scope;
  elsif current_scope<>first_scope and p->'allowCrossActivity' is distinct from 'true'::jsonb then raise exception 'Cross-Activity confirmation required';end if;
  original_minor:=(origin->>'minor')::bigint;
  select coalesce(sum((a->>'minor')::numeric*case when e.payload->>'kind'='reverse' then -1 when e.payload->>'kind'='denominate' then 0 else 1 end),0),count(*)
   into delta,touches from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a
   where e.user_id=own and a->>'debtKey'=debt_key;
  if expected<>touches+coalesce((origin->>'associationVersion')::bigint,1) then raise exception 'Debt version conflict' using errcode='40001';end if;
  remaining:=original_minor-delta;
  -- Read denomination and nominal consumption under the same owner lock.
  select e.payload into agreement from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a where e.user_id=own and a->>'debtKey'=debt_key and e.payload->>'kind'='denominate';
  if kind='denominate' then
   if touches<>0 or agreement is not null or key_parts[1]='overpayment' or allocated<>original_minor or allocated<>remaining or dir<>key_parts[5] then raise exception 'Only an untouched original debt may be denominated';end if;
  elsif agreement is not null then
   if kind<>'reverse' and (kind not in ('settlement','offset') or native_obj is null or native_obj->>'currency' is distinct from agreement->'native'->>'currency' or event_day<(agreement->>'date')::date) then raise exception 'Native debt requires explicit original-currency repayment';end if;
   select coalesce(sum(case when e.payload->>'kind'='reverse' then -coalesce((t.payload->'native'->>'foreignMinor')::numeric,(select (z->>'foreignMinor')::numeric from jsonb_array_elements(coalesce(t.payload->'native'->'allocations','[]'::jsonb)) z where z->>'debtKey'=debt_key),0) when e.payload->>'kind' in ('settlement','offset') then coalesce((e.payload->'native'->>'foreignMinor')::numeric,(select (z->>'foreignMinor')::numeric from jsonb_array_elements(coalesce(e.payload->'native'->'allocations','[]'::jsonb)) z where z->>'debtKey'=debt_key),0) else 0 end),0)
    into nominal_used from public.finance_v3_debt_events e cross join lateral jsonb_array_elements(e.payload->'allocations') a left join public.finance_v3_debt_events t on t.user_id=own and t.id::text=e.payload->>'reversesEventId' where e.user_id=own and a->>'debtKey'=debt_key;
   nominal_remaining:=(agreement->'native'->>'foreignMinor')::numeric-nominal_used;
   if kind='reverse' then
    if not target.payload?'native' or target.payload->'native'->>'currency' is distinct from agreement->'native'->>'currency' then raise exception 'Native reversal scope mismatch';end if;
    nominal_delta:=coalesce((target.payload->'native'->>'foreignMinor')::bigint,(select (z->>'foreignMinor')::bigint from jsonb_array_elements(coalesce(target.payload->'native'->'allocations','[]'::jsonb)) z where z->>'debtKey'=debt_key));
    if nominal_delta is null or nominal_delta<=0 then raise exception 'Missing native reversal allocation';end if;
    nominal_after:=nominal_remaining+nominal_delta;
    if nominal_after>(agreement->'native'->>'foreignMinor')::numeric or nominal_after<=0 or remaining+allocated<=0 then raise exception 'Native reversal or repayment violates principal conservation';end if;
   else
    if nominal_delta>nominal_remaining or nominal_remaining<=0 or remaining<=0 then raise exception 'Native repayment exceeds outstanding amount';end if;
    book_release:=case when nominal_delta=nominal_remaining then remaining else round(remaining*nominal_delta/nominal_remaining) end;
    if book_release<=0 or (nominal_delta<nominal_remaining and book_release>=remaining) then raise exception 'Native partial repayment too small for MYR book precision';end if;
    if allocated<>book_release then raise exception 'Native repayment book release mismatch';end if;
   end if;
  elsif native_obj is not null or (kind='reverse' and target.payload?'native') then raise exception 'Native debt requires explicit original-currency repayment';
  end if;
  if excess_minor>0 then
   if allocated<>remaining then raise exception 'Overpayment must settle selected debts';end if;
   if current_scope=excess_scope then selected_scope:=true;end if;
  end if;
  if kind='reverse' then
   select x into prior from jsonb_array_elements(target.payload->'allocations') x where x->>'debtKey'=debt_key;
   if not found or (prior->>'minor')::bigint<>allocated or remaining+allocated>original_minor then raise exception 'Reversal allocation mismatch';end if;
  elsif allocated>remaining then raise exception 'Debt overpayment';end if;
  if key_parts[5]='receivable' then recv:=recv+allocated;else pay:=pay+allocated;end if;
 end loop;
 if recv>9007199254740991 or pay>9007199254740991 then raise exception 'Debt amount exceeds safe precision';end if;
 if native_batch and (nominal_recv>99999999999999 or nominal_pay>99999999999999 or recv>99999999999999 or pay>99999999999999) then raise exception 'Native allocation total exceeds precision';end if;
 if kind='settlement' then
  if excess_minor>0 and not selected_scope then raise exception 'Overpayment scope not selected';end if;
  if native_obj is not null then
   if not coalesce((dir='receivable' and recv>0 and pay=0) or (dir='payable' and pay>0 and recv=0),false) then raise exception 'Native settlement direction mismatch';end if;
  elsif fx_obj is not null then
   if not coalesce((dir='receivable' and recv=fx_principal and pay=0) or (dir='payable' and pay=fx_principal and recv=0),false) then raise exception 'FX settlement principal does not match explicit allocations';end if;
  elsif not coalesce((dir='receivable' and recv>0 and pay=0 and cash=recv+excess_minor) or (dir='payable' and pay>0 and recv=0 and cash=-(pay+excess_minor)),false) then raise exception 'Settlement cash/direction mismatch';end if;
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method) not between 1 and 120 or btrim(method)<>method or method~'[[:cntrl:]]' then raise exception 'Invalid cash method';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (p?'walletFunding' or method=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method,false)) then raise exception 'Unknown owner cash method';end if;
 elsif kind='offset' then
  if native_batch then
   if nominal_recv=0 or nominal_recv<>nominal_pay or recv=0 or pay=0 or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Native offset requires equal opposite nominal amounts without cash';end if;
  elsif recv=0 or recv<>pay or cash<>0 or p->'method' is distinct from 'null'::jsonb or p->'direction' is distinct from 'null'::jsonb then raise exception 'Invalid noncash offset';end if;
 elsif coalesce(kind,'') not in ('reverse','denominate') then raise exception 'Unsupported debt event';end if;
 new.id:=(p->>'id')::uuid;new.operation_id:=(p->>'operationId')::uuid;new.sequence:=event_seq;new.event_date:=event_day;new.created_at:=statement_timestamp();
 return new;
end $$;




create function public.finance_v3_apply_debt_wallet() returns trigger
language plpgsql security invoker set search_path='' as $$
declare p jsonb:=new.payload; w jsonb:=p->'walletFunding'; orig jsonb:=p; qty numeric; cmd jsonb;
begin
 if w is null then return new;end if;
 if auth.uid() is null or auth.uid() is distinct from new.user_id then raise exception 'Wallet debt owner mismatch' using errcode='42501';end if;
 if p->>'kind'='reverse' then select e.payload into orig from public.finance_v3_debt_events e where e.user_id=new.user_id and e.id::text=p->>'reversesEventId';end if;
 qty:=coalesce((orig->'native'->>'foreignMinor')::numeric,(select sum((a->>'foreignMinor')::numeric) from jsonb_array_elements(orig->'native'->'allocations') a));
 cmd:=jsonb_build_object('ownerId',new.user_id,'operationId',new.id,'kind',case when (p->>'cashMinor')::numeric>0 then 'wallet.debt-in' else 'wallet.debt-out' end,'currency',orig->'native'->>'currency','expectedVersion',w->'expectedVersion','date',p->>'date','foreignMinor',qty,'myrMinor',abs((p->>'cashMinor')::numeric),'method',null,'category',null,'note','Linked debt: '||new.id::text,'activityMode','exclude','activityId',null,'activityVersion',null);
 insert into public.finance_v3_wallet_events(payload) values(cmd);
 return new;
end $$;
revoke all on function public.finance_v3_apply_debt_wallet() from public,anon,authenticated;
create trigger v3_debt_wallet_atomic after insert on public.finance_v3_debt_events for each row execute function public.finance_v3_apply_debt_wallet();

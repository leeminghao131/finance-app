-- TEST ONLY. Atomic refund into foreign cash, no fictitious MYR deposit.
create or replace function public.finance_v3_guard_wallet() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid(); p jsonb:=new.payload; prior public.finance_v3_wallet_events%rowtype;
 k text; curr text; expected bigint; qty bigint; amount_minor bigint; day date; options jsonb; method_name text; category_name text;
 activity_mode text; aid uuid; active_id uuid; a public.finance_activities%rowtype; before_state jsonb; after_state jsonb; old_qty bigint; old_cost bigint; new_qty numeric; new_cost numeric; released bigint:=0; cash_delta bigint:=0; expense_delta bigint:=0; fx_delta bigint:=0;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','currency','expectedVersion','date','foreignMinor','myrMinor','method','category','note','activityMode','activityId','activityVersion']) or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>10000 then raise exception 'Invalid foreign cash owner/envelope' using errcode='42501';end if;
 k:=p->>'kind';curr:=p->>'currency';expected:=public.finance_v3_minor(p->'expectedVersion');qty:=public.finance_v3_minor(p->'foreignMinor');
 if coalesce(k,'') not in ('wallet.acquire','wallet.spend','wallet.exchange-back','wallet.refund') or coalesce(curr,'') not in ('SGD','CNY','JPY','THB','USD','EUR','GBP','KRW','TWD','HKD','IDR','AUD','VND') or expected is null or expected>=99999999999999 or qty is null or qty<1 or jsonb_typeof(p->'note') is distinct from 'string' or char_length(p->>'note')>1000 or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid foreign cash command';end if;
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
 elsif k='wallet.refund' then
  amount_minor:=public.finance_v3_minor(p->'myrMinor');
  if p->'category' is distinct from 'null'::jsonb or p->'method' is distinct from 'null'::jsonb or amount_minor is null or amount_minor<1 or not exists(select 1 from public.finance_v3_refunds r where r.user_id=own and r.id::text=p->>'operationId' and r.payload?'walletFunding' and r.payload->>'recipientId'='self' and r.payload->'walletFunding'->'expectedVersion'=p->'expectedVersion' and r.payload->'fx'->>'currency'=curr and r.payload->'originalMinor'=p->'foreignMinor' and r.payload->'totalMinor'=p->'myrMinor' and r.refund_date=day and p->>'note'='Linked refund: '||r.id::text) then raise exception 'Missing linked foreign wallet refund';end if;
 else
  method_name:=p->>'method';amount_minor:=public.finance_v3_minor(p->'myrMinor');
  if p->'category' is distinct from 'null'::jsonb or jsonb_typeof(p->'method') is distinct from 'string' or char_length(method_name) not between 1 and 120 or btrim(method_name)<>method_name or method_name~'[[:cntrl:]]' or amount_minor is null or k='wallet.acquire' and amount_minor<1 then raise exception 'Exchange requires actual MYR account and amount';end if;
  if not (method_name=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method_name,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method_name,false)) then raise exception 'Unknown MYR cash method';end if;
 end if;
 if k in ('wallet.acquire','wallet.refund') then
  new_qty:=old_qty::numeric+qty;new_cost:=old_cost::numeric+amount_minor;cash_delta:=case when k='wallet.acquire' then -amount_minor else 0 end;
 else
  if qty>old_qty then raise exception 'Insufficient foreign cash';end if;
  released:=case when qty=old_qty then old_cost else round(qty::numeric*old_cost/old_qty)::bigint end;
  new_qty:=old_qty-qty;new_cost:=old_cost-released;
  if k='wallet.spend' then expense_delta:=released;
  else cash_delta:=amount_minor;fx_delta:=amount_minor-released;end if;
 end if;
 if new_qty<0 or new_cost<0 or new_qty>99999999999999 or new_cost>99999999999999 or new_qty=0 and new_cost<>0 or new_cost-old_cost+cash_delta<>fx_delta-expense_delta+(case when k='wallet.refund' then amount_minor else 0 end) then raise exception 'Foreign cash conservation failure';end if;
 new.id:=(p->>'operationId')::uuid;new.currency:=curr;new.version:=expected+1;new.event_date:=day;
 after_state:=jsonb_build_object('currency',curr,'foreignMinor',new_qty::bigint,'costMinor',new_cost::bigint,'version',new.version,'lastDate',day);
 new.computed:=jsonb_build_object('before',before_state,'after',after_state,'myrCashDeltaMinor',cash_delta,'bookCostReleasedMinor',released,'personalExpenseMinor',expense_delta,'realizedFxDeltaMinor',fx_delta);
 new.created_at:=statement_timestamp();return new;
end $$;
revoke all on function public.finance_v3_guard_wallet() from public,anon,authenticated;

-- TEST ONLY. Extend immutable refund guard; no changes to existing rows. Original foreign quantity and confirmed MYR allocation are both capped.
create or replace function public.finance_v3_guard_refund() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;origin public.finance_v3_splits%rowtype;expected bigint;actual bigint;total_minor bigint;part jsonb;person text;part_minor bigint;used_minor numeric;limit_minor bigint;parts text[]:='{}';total_parts numeric:=0;self_minor bigint:=0;recipient text;method_name text;options jsonb;day date;obligations jsonb:='[]'::jsonb;cash_minor bigint:=0;recv bigint:=0;pay bigint:=0; f jsonb; original_calc jsonb; original_qty bigint; original_sum numeric:=0; original_part jsonb; foreign_limit bigint; foreign_used numeric; correction numeric;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text
 or not (public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','refundId','splitId','expectedVersion','date','currency','originalMinor','totalMinor','recipientId','method','shares','note']) or public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','refundId','splitId','expectedVersion','date','currency','originalMinor','totalMinor','recipientId','method','shares','note','fx']) or public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','refundId','splitId','expectedVersion','date','currency','originalMinor','totalMinor','recipientId','method','shares','note','fx','walletFunding']))
 or p->>'kind' is distinct from 'refund.create' or p->>'currency' is distinct from 'MYR'
 or coalesce(p->>'operationId','')!~uuid_regex or coalesce(p->>'refundId','')!~uuid_regex or coalesce(p->>'splitId','')!~uuid_regex or octet_length(p::text)>100000 then raise exception 'Invalid refund owner or command' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-refund:'||own::text,0));
 expected:=public.finance_v3_minor(p->'expectedVersion');total_minor:=public.finance_v3_minor(p->'totalMinor');
 if expected is null or expected>=99999999999999 or total_minor is null or total_minor<1 or (not p?'fx' and public.finance_v3_minor(p->'originalMinor') is distinct from total_minor) or jsonb_typeof(p->'note') is distinct from 'string' or char_length(p->>'note')>1000 or coalesce(p->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid refund amount or date';end if;
 day:=(p->>'date')::date;
 select * into origin from public.finance_v3_splits where user_id=own and id=(p->>'splitId')::uuid;
 if not found or origin.expense_date>day or day>(statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date or origin.payload->>'currency'<>'MYR' then raise exception 'Refund outside original bill or date scope';end if;
 if to_char(day,'YYYY-MM-DD')<>p->>'date' then raise exception 'Invalid refund date';end if;
 if (origin.payload?'fx') is distinct from (p?'fx') then raise exception 'Refund outside original bill or date scope';end if;
 if p?'fx' then
  f:=p->'fx';
  if not public.finance_v3_exact_keys(f,array['currency','originalShares']) or f->>'currency' is distinct from origin.payload->'fx'->>'currency' or jsonb_typeof(f->'originalShares') is distinct from 'array' or jsonb_array_length(f->'originalShares') not between 1 and 200 then raise exception 'Complete foreign refund evidence required';end if;
  -- All estimated costs must already be confirmed as of refund date. Existing confirmation is immutable.
  if exists(select 1 from jsonb_array_elements(origin.payload->'fx'->'costs') c where c->>'status'='estimated' and not exists(select 1 from public.finance_v3_fx_confirmations fc where fc.user_id=own and fc.split_id=origin.id and fc.payment_id::text=c->>'paymentId' and fc.confirmed_on<=day)) then raise exception 'Confirm every estimated FX payment before refund';end if;
  original_calc:=public.finance_v3_calculate_myr_split((origin.payload-'fx')||jsonb_build_object('totalMinor',origin.payload->'fx'->'totalMinor','rule',origin.payload->'fx'->'rule','payments',origin.payload->'fx'->'payments','funding',origin.payload->'fx'->'funding'));
 end if;
 select coalesce(max(r.version),0) into actual from public.finance_v3_refunds r where user_id=own and split_id=origin.id;
 if actual<>expected then raise exception 'Refund version conflict' using errcode='40001';end if;
 recipient:=p->>'recipientId';method_name:=p->>'method';
 if p?'walletFunding' then
  if not coalesce(public.finance_v3_exact_keys(p->'walletFunding',array['expectedVersion']),false) or public.finance_v3_minor(p->'walletFunding'->'expectedVersion') is null or public.finance_v3_minor(p->'walletFunding'->'expectedVersion')>=99999999999999 or p->>'refundId'=p->>'operationId' or recipient is distinct from 'self' or not p?'fx' or method_name is distinct from 'WALLET:'||(p->'fx'->>'currency') then raise exception 'Invalid wallet refund funding';end if;
 end if;
 if recipient is null or not (origin.payload->'participantIds'?recipient) then raise exception 'Refund recipient not in original bill';end if;
 if recipient='self' then
  if jsonb_typeof(p->'method') is distinct from 'string' or char_length(method_name) not between 1 and 120 or btrim(method_name)<>method_name or method_name~'[[:cntrl:]]' then raise exception 'Actual refund account required';end if;
  select custom_options into options from public.user_settings where user_id=own;
  if not (p?'walletFunding' or method_name=any(array['TNG','CASH','BANK','GRAB PAY']) or coalesce(jsonb_typeof(options->'expenseMethods')='array' and (options->'expenseMethods')?method_name,false) or coalesce(jsonb_typeof(options->'incomeMethods')='array' and (options->'incomeMethods')?method_name,false)) then raise exception 'Unknown refund account';end if;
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
  if p?'fx' then
   select coalesce(sum((d->>'minor')::numeric),0) into correction from public.finance_v3_fx_confirmations fc cross join lateral jsonb_array_elements(fc.computed->'deltaShares') d where fc.user_id=own and fc.split_id=origin.id and fc.confirmed_on<=day and d->>'participantId'=person;
   limit_minor:=limit_minor+correction;
   if (select count(*) from jsonb_array_elements(f->'originalShares') o where o->>'participantId'=person)<>1 then raise exception 'Foreign refund shares must match MYR bearers';end if;
   select o into original_part from jsonb_array_elements(f->'originalShares') o where o->>'participantId'=person;
   original_qty:=public.finance_v3_minor(original_part->'minor');
   if not public.finance_v3_exact_keys(original_part,array['participantId','minor']) or original_qty is null or original_qty<1 then raise exception 'Invalid foreign refund share';end if;
   select (a->>'minor')::bigint into foreign_limit from jsonb_array_elements(original_calc->'allocations') a where a->>'participantId'=person;
   select coalesce(sum((a->>'minor')::numeric),0) into foreign_used from public.finance_v3_refunds r cross join lateral jsonb_array_elements(r.payload->'fx'->'originalShares') a where r.user_id=own and r.split_id=origin.id and a->>'participantId'=person;
   if foreign_limit is null or foreign_used+original_qty>foreign_limit then raise exception 'Refund exceeds original foreign participant share';end if;
   original_sum:=original_sum+original_qty;
  end if;
  select coalesce(sum((a->>'minor')::numeric),0) into used_minor from public.finance_v3_refunds r cross join lateral jsonb_array_elements(r.payload->'shares') a where r.user_id=own and r.split_id=origin.id and a->>'participantId'=person;
  if used_minor+part_minor>limit_minor then raise exception 'Refund exceeds original participant share';end if;
  if person='self' then self_minor:=part_minor;
  elsif recipient='self' then
   obligations:=obligations||jsonb_build_array(jsonb_build_object('contactId',person,'direction','payable','minor',part_minor));
   pay:=pay+part_minor;
  end if;
 end loop;
 if total_parts<>total_minor then raise exception 'Refund shares do not equal refund';end if;
 if p?'fx' and (jsonb_array_length(f->'originalShares')<>cardinality(parts) or public.finance_v3_minor(p->'originalMinor') is distinct from original_sum) then raise exception 'Foreign refund original total mismatch';end if;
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

create function public.finance_v3_apply_refund_wallet() returns trigger
language plpgsql security invoker set search_path='' as $$
declare p jsonb:=new.payload; w jsonb:=p->'walletFunding'; cmd jsonb;
begin
 if w is null then return new;end if;
 if auth.uid() is null or auth.uid() is distinct from new.user_id then raise exception 'Refund wallet owner mismatch' using errcode='42501';end if;
 cmd:=jsonb_build_object('ownerId',new.user_id,'operationId',new.id,'kind','wallet.refund','currency',p->'fx'->>'currency','expectedVersion',w->'expectedVersion','date',p->>'date','foreignMinor',p->'originalMinor','myrMinor',p->'totalMinor','method',null,'category',null,'note','Linked refund: '||new.id::text,'activityMode','exclude','activityId',null,'activityVersion',null);
 insert into public.finance_v3_wallet_events(payload) values(cmd);
 return new;
end $$;
revoke all on function public.finance_v3_apply_refund_wallet() from public,anon,authenticated;
create trigger v3_refund_wallet_atomic after insert on public.finance_v3_refunds for each row execute function public.finance_v3_apply_refund_wallet();

-- TEST ONLY. A wallet-funded split and its physical wallet debit commit in one transaction.
-- Existing split/FX validation and wallet trigger remain the independent authorities.
create or replace function public.finance_v3_guard_split_insert() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
 p jsonb:=new.payload; person text; pay jsonb; line jsonb; options jsonb;
 category text; method text; expense_day date; activity_mode text; aid uuid; expected_activity_version bigint; a public.finance_activities%rowtype; active_id uuid; w jsonb; wp jsonb; wc jsonb; wallet_method text; wallet_count int;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if auth.uid() is null or new.user_id is distinct from auth.uid() or
    not (public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding']) or public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding','activityMode','activityId','activityVersion']) or public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding','activityMode','activityId','activityVersion','fx']) or public.finance_v3_exact_keys(p,array['schemaVersion','kind','ownerId','splitId','expectedVersion','date','currency','category','note','totalMinor','participantIds','selfId','rule','payments','funding','activityMode','activityId','activityVersion','fx','walletFunding'])) or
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
 if p?'walletFunding' then
  w:=p->'walletFunding';wallet_method:='WALLET:'||(p->'fx'->>'currency');
  if not coalesce(public.finance_v3_exact_keys(w,array['paymentId','expectedVersion']),false) or coalesce(w->>'paymentId','')!~uuid_regex or w->>'paymentId'=new.operation_id::text or public.finance_v3_minor(w->'expectedVersion') is null or public.finance_v3_minor(w->'expectedVersion')>=99999999999999 then raise exception 'Invalid wallet funding identity/revision';end if;
  -- Same wallet -> Activity lock order as standalone wallet writes.
  perform pg_advisory_xact_lock(hashtextextended('finance-v3-wallet:'||new.user_id::text,0));
  select x into wp from jsonb_array_elements(p->'fx'->'payments') x where x->>'id'=w->>'paymentId';
  select x into wc from jsonb_array_elements(p->'fx'->'costs') x where x->>'paymentId'=w->>'paymentId';
  select count(*) into wallet_count from jsonb_array_elements(p->'fx'->'payments') x where x->>'methodId'=wallet_method;
  if wp is null or wc is null or wp->>'payerId' is distinct from 'self' or wp->>'methodId' is distinct from wallet_method or wallet_count<>1 or wc->>'status' is distinct from 'actual' or wc->'feeMinor' is distinct from '0'::jsonb or wc->'feeIncluded' is distinct from 'false'::jsonb or wc->'rule' is distinct from '{"mode":"proportional"}'::jsonb then raise exception 'Invalid linked wallet payment';end if;
 end if;
 -- Frozen auto association must still match the current active Activity;
 -- a changed selection is a conflict, never silently attached elsewhere.
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-activity:'||new.user_id::text,0));
 select id into active_id from public.finance_activities where user_id=new.user_id and status='active';
 if p?'activityMode' then
  activity_mode:=p->>'activityMode';
  if coalesce(activity_mode,'') not in ('auto','exclude','explicit') then raise exception 'Invalid Activity association mode';end if;
  if p->'activityId'='null'::jsonb then
   if p->'activityVersion' is distinct from 'null'::jsonb or activity_mode='explicit' then raise exception 'Invalid null Activity association';end if;
  else
   if jsonb_typeof(p->'activityId') is distinct from 'string' or coalesce(p->>'activityId','') !~ uuid_regex or activity_mode='exclude' then raise exception 'Invalid Activity association ID';end if;
   aid:=(p->>'activityId')::uuid;
   expected_activity_version:=public.finance_v3_minor(p->'activityVersion');
   select * into a from public.finance_activities where user_id=new.user_id and id=aid;
   if not found or expected_activity_version is distinct from a.version then raise exception 'Activity association owner or version conflict' using errcode='40001';end if;
  end if;
  if activity_mode='auto' and aid is distinct from active_id then raise exception 'Active Activity changed; refresh association' using errcode='40001';end if;
 elsif active_id is not null then
  raise exception 'Activity selection required for new split' using errcode='40001';
 end if;
 if p?'fx' then perform public.finance_v3_verify_fx_split(p);end if;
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
      not (coalesce(w is not null and pay->>'id'=w->>'paymentId' and method=wallet_method,false) or method=any(array['TNG','CASH','BANK','GRAB PAY']) or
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


create function public.finance_v3_apply_split_wallet_funding() returns trigger
language plpgsql security invoker set search_path='' as $$
declare p jsonb:=new.payload; w jsonb:=p->'walletFunding'; pay jsonb; cost jsonb; wallet_cmd jsonb; saved public.finance_v3_wallet_events%rowtype;
begin
 if w is null then return new;end if;
 if auth.uid() is null or new.user_id is distinct from auth.uid() then raise exception 'Wallet split owner mismatch' using errcode='42501';end if;
 select x into pay from jsonb_array_elements(p->'fx'->'payments') x where x->>'id'=w->>'paymentId';
 select x into cost from jsonb_array_elements(p->'payments') x where x->>'id'=w->>'paymentId';
 wallet_cmd:=jsonb_build_object('ownerId',new.user_id,'operationId',w->>'paymentId','kind','wallet.spend','currency',p->'fx'->>'currency','expectedVersion',w->'expectedVersion','date',p->>'date','foreignMinor',pay->'minor','myrMinor',null,'method',null,'category',p->>'category','note','Linked split: '||new.id::text,'activityMode','exclude','activityId',null,'activityVersion',null);
 -- Direct insert, not an idempotent wallet RPC: an existing independent
 -- wallet operation must not be adopted as payment for a new bill.
 insert into public.finance_v3_wallet_events(payload) values(wallet_cmd) returning * into saved;
 if saved.computed->'bookCostReleasedMinor' is distinct from cost->'minor' or saved.computed->'personalExpenseMinor' is distinct from cost->'minor' then raise exception 'Wallet split book cost mismatch';end if;
 return new;
end $$;
revoke all on function public.finance_v3_apply_split_wallet_funding() from public,anon,authenticated;
create trigger v3_split_wallet_atomic after insert on public.finance_v3_splits for each row execute function public.finance_v3_apply_split_wallet_funding();

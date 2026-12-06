-- TEST ONLY. Versioned preferences using existing settings operation table.
create or replace function public.finance_v3_guard_settings_operation() returns trigger
language plpgsql security invoker set search_path='' as $$
declare own uuid:=auth.uid();p jsonb:=new.payload;v jsonb;item record;plan jsonb;k text;mon text;expected bigint;actual bigint;saved_value jsonb;due date;amount numeric;ids text[]:=array[]::text[]; opt text; el jsonb; field text; flt jsonb; val text; col text;
 uuid_regex constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if own is null or new.user_id is distinct from own or p->>'ownerId' is distinct from own::text
 or not public.finance_v3_exact_keys(p,array['ownerId','operationId','kind','expectedVersion','month','value'])
 or coalesce(p->>'operationId','')!~uuid_regex or octet_length(p::text)>250000
 then raise exception 'Invalid settings owner or envelope' using errcode='42501';end if;
 k:=p->>'kind';mon:=p->>'month';v:=p->'value';expected:=public.finance_v3_minor(p->'expectedVersion');
 if expected is null or expected>=99999999999999 or k is null or k not in ('budget.month','budget.template','forecast.plans','options.custom','goals.savings','filters.saved') then raise exception 'Invalid settings operation';end if;
 if k='budget.month' then
  if jsonb_typeof(p->'month') is distinct from 'string' or mon!~'^[0-9]{4}-(0[1-9]|1[0-2])$' or to_char((mon||'-01')::date,'YYYY-MM')<>mon then raise exception 'Invalid budget month';end if;
 elsif p->'month' is distinct from 'null'::jsonb then raise exception 'Unexpected month';end if;
 if k in ('budget.month','budget.template') then
  if jsonb_typeof(v) is distinct from 'object' or (select count(*) from jsonb_each(v))>300 then raise exception 'Invalid budget object';end if;
  for item in select key,value from jsonb_each(v) loop
   if char_length(item.key) not between 1 and 120 or item.key<>btrim(item.key) or item.key~'[[:cntrl:]]' or jsonb_typeof(item.value) is distinct from 'string' then raise exception 'Invalid budget category or amount';end if;
   if item.value#>>'{}'<>'' then
    if (item.value#>>'{}')!~'^(0|[1-9][0-9]*)[.][0-9]{2}$' or char_length(item.value#>>'{}')>15 then raise exception 'Invalid canonical budget amount';end if;
    amount:=(item.value#>>'{}')::numeric;
    if amount*100>99999999999999 then raise exception 'Budget exceeds precision';end if;
   end if;
  end loop;
 elsif k='forecast.plans' then
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v)>200 then raise exception 'Invalid expected income list';end if;
  for plan in select value from jsonb_array_elements(v) loop
   if not public.finance_v3_exact_keys(plan,array['id','date','amount','note']) or jsonb_typeof(plan->'id') is distinct from 'string' or char_length(plan->>'id') not between 1 and 120 or plan->>'id'~'[[:cntrl:]]' or (plan->>'id')=any(ids)
    or jsonb_typeof(plan->'date') is distinct from 'string' or plan->>'date'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(plan->'amount') is distinct from 'number' or jsonb_typeof(plan->'note') is distinct from 'string' or char_length(plan->>'note')>300 then raise exception 'Invalid expected income';end if;
   due:=(plan->>'date')::date;
   amount:=(plan->>'amount')::numeric;
   if to_char(due,'YYYY-MM-DD')<>plan->>'date' or amount<=0 or amount*100<>trunc(amount*100) or amount*100>99999999999999 then raise exception 'Invalid expected income date or amount';end if;
   ids:=array_append(ids,plan->>'id');
  end loop;
 elsif k='options.custom' then
  if not coalesce(public.finance_v3_exact_keys(v,array['expenseCategories','incomeCategories','expenseMethods','incomeMethods']),false) then raise exception 'Invalid custom options';end if;
  foreach opt in array array['expenseCategories','incomeCategories','expenseMethods','incomeMethods'] loop
   if jsonb_typeof(v->opt) is distinct from 'array' or jsonb_array_length(v->opt)>200 then raise exception 'Invalid custom option list';end if;
   if (select count(distinct x) from jsonb_array_elements(v->opt) x)<>jsonb_array_length(v->opt) then raise exception 'Duplicate custom option';end if;
   for el in select x from jsonb_array_elements(v->opt) x loop
    if jsonb_typeof(el) is distinct from 'string' or char_length(el#>>'{}') not between 1 and 100 or el#>>'{}'<>btrim(el#>>'{}') or el#>>'{}'~'[[:cntrl:]]' then raise exception 'Invalid custom option';end if;
   end loop;
  end loop;
 elsif k='goals.savings' then
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v)>50 then raise exception 'Invalid savings goals';end if;
  for plan in select x from jsonb_array_elements(v) x loop
   if not coalesce(public.finance_v3_exact_keys(plan,array['id','title','target','saved','deadline']) or public.finance_v3_exact_keys(plan,array['id','title','target','saved','deadline','savedMode','budgetMultiplier']),false) or jsonb_typeof(plan->'id') is distinct from 'string' or coalesce(plan->>'id','')!~'^[A-Za-z0-9-]{8,80}
 if k='budget.month' then
  if expected=0 then
   insert into public.monthly_budgets(user_id,month,category_budgets) values(own,mon,v) returning version,category_budgets into actual,saved_value;
  else
   update public.monthly_budgets set category_budgets=v where user_id=own and month=mon and version=expected returning version,category_budgets into actual,saved_value;
  end if;
 elsif k='budget.template' then
  if expected=0 then insert into public.user_settings(user_id,category_budgets) values(own,v) returning version,category_budgets into actual,saved_value;
  else update public.user_settings set category_budgets=v where user_id=own and version=expected returning version,category_budgets into actual,saved_value;end if;
 elsif k='forecast.plans' then
  if expected=0 then insert into public.user_settings(user_id,forecast_plans) values(own,v) returning version,forecast_plans into actual,saved_value;
  else update public.user_settings set forecast_plans=v where user_id=own and version=expected returning version,forecast_plans into actual,saved_value;end if;
 else
  col:=case k when 'options.custom' then 'custom_options' when 'goals.savings' then 'savings_goals' when 'filters.saved' then 'saved_filters' end;
  -- Only a fixed server-side whitelist can supply a column name.
  if expected=0 then execute format('insert into public.user_settings(user_id,%I) values($1,$2) returning version,%I',col,col) into actual,saved_value using own,v;
  else execute format('update public.user_settings set %I=$1 where user_id=$2 and version=$3 returning version,%I',col,col) into actual,saved_value using v,own,expected;end if;
 end if;
 if actual is distinct from expected+1 or saved_value is distinct from v then raise exception 'Settings version conflict; nothing applied' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=actual;
 new.result:=jsonb_build_object('version',actual,'kind',k,'month',p->'month','value',saved_value);
 new.created_at:=statement_timestamp();return new;
end $$;
 or (plan->>'id')=any(ids) or jsonb_typeof(plan->'title') is distinct from 'string' or char_length(plan->>'title') not between 1 and 100 or plan->>'title'<>btrim(plan->>'title') or jsonb_typeof(plan->'deadline') is distinct from 'string' then raise exception 'Invalid savings goal';end if;
   foreach field in array array['target','saved'] loop
    if jsonb_typeof(plan->field) is distinct from 'number' then raise exception 'Invalid goal amount';end if;
    amount:=(plan->>field)::numeric;
    if amount<0 or (field='target' and amount=0) or amount*100<>trunc(amount*100) or amount*100>99999999999999 then raise exception 'Invalid goal amount';end if;
   end loop;
   if plan->>'deadline'<>'' and (plan->>'deadline'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}
 if k='budget.month' then
  if expected=0 then
   insert into public.monthly_budgets(user_id,month,category_budgets) values(own,mon,v) returning version,category_budgets into actual,saved_value;
  else
   update public.monthly_budgets set category_budgets=v where user_id=own and month=mon and version=expected returning version,category_budgets into actual,saved_value;
  end if;
 elsif k='budget.template' then
  if expected=0 then insert into public.user_settings(user_id,category_budgets) values(own,v) returning version,category_budgets into actual,saved_value;
  else update public.user_settings set category_budgets=v where user_id=own and version=expected returning version,category_budgets into actual,saved_value;end if;
 else
  if expected=0 then insert into public.user_settings(user_id,forecast_plans) values(own,v) returning version,forecast_plans into actual,saved_value;
  else update public.user_settings set forecast_plans=v where user_id=own and version=expected returning version,forecast_plans into actual,saved_value;end if;
 end if;
 if actual is distinct from expected+1 or saved_value is distinct from v then raise exception 'Settings version conflict; nothing applied' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=actual;
 new.result:=jsonb_build_object('version',actual,'kind',k,'month',p->'month','value',saved_value);
 new.created_at:=statement_timestamp();return new;
end $$;
 or to_char((plan->>'deadline')::date,'YYYY-MM-DD')<>plan->>'deadline') then raise exception 'Invalid goal deadline';end if;
   if plan?'savedMode' then
    if coalesce(plan->>'savedMode','') not in ('manual','auto') or jsonb_typeof(plan->'budgetMultiplier') is distinct from 'number' then raise exception 'Invalid goal mode';end if;
    amount:=(plan->>'budgetMultiplier')::numeric;
    if amount<0 or amount>120 or amount*100<>trunc(amount*100) then raise exception 'Invalid goal multiplier';end if;
   end if;
   ids:=array_append(ids,plan->>'id');
  end loop;
 elsif k='filters.saved' then
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v)>20 then raise exception 'Invalid saved filters';end if;
  for plan in select x from jsonb_array_elements(v) x loop
   flt:=plan->'filters';
   if not coalesce(public.finance_v3_exact_keys(plan,array['id','name','filters']) and public.finance_v3_exact_keys(flt,array['from','to','type','categories','methods','min','max','keyword','sort']),false) or jsonb_typeof(plan->'id') is distinct from 'string' or coalesce(plan->>'id','')!~'^[A-Za-z0-9-]{8,80}
 if k='budget.month' then
  if expected=0 then
   insert into public.monthly_budgets(user_id,month,category_budgets) values(own,mon,v) returning version,category_budgets into actual,saved_value;
  else
   update public.monthly_budgets set category_budgets=v where user_id=own and month=mon and version=expected returning version,category_budgets into actual,saved_value;
  end if;
 elsif k='budget.template' then
  if expected=0 then insert into public.user_settings(user_id,category_budgets) values(own,v) returning version,category_budgets into actual,saved_value;
  else update public.user_settings set category_budgets=v where user_id=own and version=expected returning version,category_budgets into actual,saved_value;end if;
 else
  if expected=0 then insert into public.user_settings(user_id,forecast_plans) values(own,v) returning version,forecast_plans into actual,saved_value;
  else update public.user_settings set forecast_plans=v where user_id=own and version=expected returning version,forecast_plans into actual,saved_value;end if;
 end if;
 if actual is distinct from expected+1 or saved_value is distinct from v then raise exception 'Settings version conflict; nothing applied' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=actual;
 new.result:=jsonb_build_object('version',actual,'kind',k,'month',p->'month','value',saved_value);
 new.created_at:=statement_timestamp();return new;
end $$;
 or (plan->>'id')=any(ids) or jsonb_typeof(plan->'name') is distinct from 'string' or char_length(plan->>'name') not between 1 and 60 or plan->>'name'<>btrim(plan->>'name') then raise exception 'Invalid saved filter';end if;
   foreach field in array array['from','to','type','min','max','keyword','sort'] loop
    if jsonb_typeof(flt->field) is distinct from 'string' then raise exception 'Invalid filter field';end if;
   end loop;
   if flt->>'type' not in ('all','income','expense') or flt->>'sort' not in ('newest','oldest','amountHigh','amountLow') or char_length(flt->>'keyword')>160 or flt->>'keyword'<>btrim(flt->>'keyword') then raise exception 'Invalid filter choices';end if;
   foreach field in array array['from','to'] loop
    val:=flt->>field;if val<>'' and (val!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}
 if k='budget.month' then
  if expected=0 then
   insert into public.monthly_budgets(user_id,month,category_budgets) values(own,mon,v) returning version,category_budgets into actual,saved_value;
  else
   update public.monthly_budgets set category_budgets=v where user_id=own and month=mon and version=expected returning version,category_budgets into actual,saved_value;
  end if;
 elsif k='budget.template' then
  if expected=0 then insert into public.user_settings(user_id,category_budgets) values(own,v) returning version,category_budgets into actual,saved_value;
  else update public.user_settings set category_budgets=v where user_id=own and version=expected returning version,category_budgets into actual,saved_value;end if;
 else
  if expected=0 then insert into public.user_settings(user_id,forecast_plans) values(own,v) returning version,forecast_plans into actual,saved_value;
  else update public.user_settings set forecast_plans=v where user_id=own and version=expected returning version,forecast_plans into actual,saved_value;end if;
 end if;
 if actual is distinct from expected+1 or saved_value is distinct from v then raise exception 'Settings version conflict; nothing applied' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=actual;
 new.result:=jsonb_build_object('version',actual,'kind',k,'month',p->'month','value',saved_value);
 new.created_at:=statement_timestamp();return new;
end $$;
 or to_char(val::date,'YYYY-MM-DD')<>val) then raise exception 'Invalid filter date';end if;
   end loop;
   foreach field in array array['min','max'] loop
    val:=flt->>field;if val<>'' and (val!~'^(0|[1-9][0-9]*)[.][0-9]{2}
 if k='budget.month' then
  if expected=0 then
   insert into public.monthly_budgets(user_id,month,category_budgets) values(own,mon,v) returning version,category_budgets into actual,saved_value;
  else
   update public.monthly_budgets set category_budgets=v where user_id=own and month=mon and version=expected returning version,category_budgets into actual,saved_value;
  end if;
 elsif k='budget.template' then
  if expected=0 then insert into public.user_settings(user_id,category_budgets) values(own,v) returning version,category_budgets into actual,saved_value;
  else update public.user_settings set category_budgets=v where user_id=own and version=expected returning version,category_budgets into actual,saved_value;end if;
 else
  if expected=0 then insert into public.user_settings(user_id,forecast_plans) values(own,v) returning version,forecast_plans into actual,saved_value;
  else update public.user_settings set forecast_plans=v where user_id=own and version=expected returning version,forecast_plans into actual,saved_value;end if;
 end if;
 if actual is distinct from expected+1 or saved_value is distinct from v then raise exception 'Settings version conflict; nothing applied' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=actual;
 new.result:=jsonb_build_object('version',actual,'kind',k,'month',p->'month','value',saved_value);
 new.created_at:=statement_timestamp();return new;
end $$;
 or length(val)>15 or val::numeric*100>99999999999999) then raise exception 'Invalid filter amount';end if;
   end loop;
   if (flt->>'from'<>'' and flt->>'to'<>'' and flt->>'from'>flt->>'to') or (flt->>'min'<>'' and flt->>'max'<>'' and (flt->>'min')::numeric>(flt->>'max')::numeric) then raise exception 'Invalid filter range';end if;
   foreach field in array array['categories','methods'] loop
    if jsonb_typeof(flt->field) is distinct from 'array' or jsonb_array_length(flt->field)>40 or (select count(distinct x) from jsonb_array_elements(flt->field) x)<>jsonb_array_length(flt->field) then raise exception 'Invalid filter selections';end if;
    for el in select x from jsonb_array_elements(flt->field) x loop
     if jsonb_typeof(el) is distinct from 'string' or length(btrim(el#>>'{}'))=0 or length(el#>>'{}')>100 then raise exception 'Invalid filter selection';end if;
    end loop;
   end loop;
   ids:=array_append(ids,plan->>'id');
  end loop;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('finance-v3-settings:'||own::text,0));
 if k='budget.month' then
  if expected=0 then
   insert into public.monthly_budgets(user_id,month,category_budgets) values(own,mon,v) returning version,category_budgets into actual,saved_value;
  else
   update public.monthly_budgets set category_budgets=v where user_id=own and month=mon and version=expected returning version,category_budgets into actual,saved_value;
  end if;
 elsif k='budget.template' then
  if expected=0 then insert into public.user_settings(user_id,category_budgets) values(own,v) returning version,category_budgets into actual,saved_value;
  else update public.user_settings set category_budgets=v where user_id=own and version=expected returning version,category_budgets into actual,saved_value;end if;
 else
  if expected=0 then insert into public.user_settings(user_id,forecast_plans) values(own,v) returning version,forecast_plans into actual,saved_value;
  else update public.user_settings set forecast_plans=v where user_id=own and version=expected returning version,forecast_plans into actual,saved_value;end if;
 end if;
 if actual is distinct from expected+1 or saved_value is distinct from v then raise exception 'Settings version conflict; nothing applied' using errcode='40001';end if;
 new.id:=(p->>'operationId')::uuid;new.version:=actual;
 new.result:=jsonb_build_object('version',actual,'kind',k,'month',p->'month','value',saved_value);
 new.created_at:=statement_timestamp();return new;
end $$;

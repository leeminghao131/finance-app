-- REVIEW ONLY: independent TEST, read-only stable statement snapshot, never Production.
begin;
create function public.finance_pr103_verified_snapshot(p_owner uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $f$
declare own uuid:=auth.uid(); result jsonb; counts jsonb;
begin
 if own is null or own is distinct from p_owner then raise exception 'Snapshot owner mismatch' using errcode='42501';end if;
 -- All SELECTs inside this STABLE function use the calling statement snapshot.
 select jsonb_build_object('records',(select count(*) from public.records where user_id=own),
  'transfers',(select count(*) from public.transfers where user_id=own),
  'finance_activities',(select count(*) from public.finance_activities where user_id=own),
  'finance_activity_links',(select count(*) from public.finance_activity_links where user_id=own),
  'finance_claims',(select count(*) from public.finance_claims where user_id=own),
  'finance_claim_repayments',(select count(*) from public.finance_claim_repayments where user_id=own),
  'finance_activity_split_entries',(select count(*) from public.finance_activity_split_entries where user_id=own),
  'monthly_budgets',(select count(*) from public.monthly_budgets where user_id=own)) into counts;
 if (select sum(value::text::bigint) from jsonb_each(counts))>20000 or (counts->>'monthly_budgets')::bigint>=1000 then
  raise exception 'PR103 atomic snapshot capacity exceeded' using errcode='54000';end if;
 select jsonb_build_object('schema',1,'ownerId',own,'counts',counts,
  'records',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,type,amount,category,method,note,date,created_at,updated_at,version,deleted_at,fx_currency,fx_amount,fx_rate,fx_rate_date,fx_provider from public.records where user_id=own) r),
  'transfers',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,from_method,to_method,amount,note,date,created_at,updated_at,version,deleted_at from public.transfers where user_id=own) r),
  'finance_activities',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,title,budget,status,started_on,ended_on,version,created_at,updated_at,deleted_at from public.finance_activities where user_id=own) r),
  'finance_activity_links',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,activity_id,record_id,removed_at,version,created_at,updated_at from public.finance_activity_links where user_id=own) r),
  'finance_claims',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,client_request_id,title,claimant,amount,method,paid_on,note,submitted_on,cancelled_at,version,created_at,updated_at from public.finance_claims where user_id=own) r),
  'finance_claim_repayments',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,claim_id,client_request_id,amount,method,received_on,note,voided_at,version,created_at,updated_at from public.finance_claim_repayments where user_id=own) r),
  'finance_activity_split_entries',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from (select id,user_id,activity_id,kind,payload,version,created_at from public.finance_activity_split_entries where user_id=own) r),
  'monthly_budgets',(select coalesce(jsonb_agg(to_jsonb(r) order by r.month desc),'[]'::jsonb) from (select user_id,month,category_budgets,version,updated_at from public.monthly_budgets where user_id=own) r),
  'settingsRow',(select to_jsonb(r) from (select user_id,category_budgets,custom_options,version,forecast_plans,opening_balances,savings_goals,saved_filters,recurring_bills,review_state,account_checks from public.user_settings where user_id=own) r)) into result;
 if octet_length(result::text)>16777216 then raise exception 'PR103 atomic snapshot capacity exceeded' using errcode='54000';end if;
 return result;
end $f$;
revoke all on function public.finance_pr103_verified_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.finance_pr103_verified_snapshot(uuid) to authenticated;
commit;

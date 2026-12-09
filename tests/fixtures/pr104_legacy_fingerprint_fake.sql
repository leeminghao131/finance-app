-- Fictional local-only snapshot; compare exact row contents without printing to logs.
SELECT jsonb_build_object(
 'records',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.records x),'[]'::jsonb),
 'transfers',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.transfers x),'[]'::jsonb),
 'settings',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.user_id) FROM public.user_settings x),'[]'::jsonb),
 'budgets',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.user_id,x.month) FROM public.monthly_budgets x),'[]'::jsonb),
 'imports',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text) FROM public.finance_import_items x),'[]'::jsonb),
 'activities',coalesce((SELECT jsonb_agg(to_jsonb(x)-'deleted_at' ORDER BY x.id) FROM public.finance_activities x),'[]'::jsonb),
 'links',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.finance_activity_links x),'[]'::jsonb),
 'claims',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.finance_claims x),'[]'::jsonb),
 'repayments',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.finance_claim_repayments x),'[]'::jsonb),
 'auth_ids',coalesce((SELECT jsonb_agg(x.id ORDER BY x.id) FROM auth.users x),'[]'::jsonb)
)::text;

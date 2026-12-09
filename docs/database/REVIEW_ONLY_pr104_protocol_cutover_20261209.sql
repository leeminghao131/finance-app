-- REVIEW ONLY: rollback-only candidate. NEVER execute on live Production.
-- Requires the existing seven reviewed split / trash / PR103 migrations.
-- This is a compatibility check, not an authentication or RLS replacement.
-- After independent encrypted backup + restore, separately approved TEST HTTP
-- qualification must install the hook in a dedicated transaction and verify
-- real PostgREST requests, CORS, Realtime refresh, and legacy-client rejection.
BEGIN;
DO $preflight$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) cfg WHERE cfg LIKE 'pgrst.db_pre_request=%') THEN
  RAISE EXCEPTION 'Existing PostgREST pre-request hook: stop and review, never overwrite';
 END IF;
 IF to_regprocedure('public.finance_split_safety_capability(uuid)') IS NULL OR
    to_regprocedure('public.finance_activity_atomic_capability(uuid)') IS NULL OR
    to_regprocedure('public.finance_pr103_verified_snapshot(uuid)') IS NULL OR
    to_regclass('public.finance_activity_split_entries') IS NULL THEN
  RAISE EXCEPTION 'Required Activity protocol objects are absent';
 END IF;
END $preflight$;
CREATE FUNCTION public.finance_activity_protocol_pre_request() RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $f$
DECLARE headers jsonb:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
BEGIN
 IF current_user='authenticated' THEN
  IF auth.uid() IS NULL OR headers->>'x-client-info' IS DISTINCT FROM 'mh-finance/activity-split-v1' THEN
   RAISE EXCEPTION 'Finance version is no longer compatible. Close and reopen the approved Finance App.' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('mh.activity_protocol_verified','v1',true);
 END IF;
END $f$;
REVOKE ALL ON FUNCTION public.finance_activity_protocol_pre_request() FROM public;
GRANT EXECUTE ON FUNCTION public.finance_activity_protocol_pre_request() TO anon,authenticated,service_role;
CREATE FUNCTION public.finance_activity_release_capability(p_owner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $f$
 SELECT coalesce(auth.uid()=p_owner,false)
   AND coalesce(current_setting('mh.activity_protocol_verified',true)='v1',false)
   AND public.finance_split_safety_capability(p_owner)
   AND public.finance_activity_atomic_capability(p_owner)
$f$;
REVOKE ALL ON FUNCTION public.finance_activity_release_capability(uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_activity_release_capability(uuid) TO authenticated;
-- The hook changes the entire authenticated PostgREST surface in this project.
-- Never install it over an existing hook or before testing all HTTP operations.
-- Do not apply the following settings in this rollback-only review file:
-- ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.finance_activity_protocol_pre_request';
-- NOTIFY pgrst, 'reload config';
-- An explicit approved activation migration is needed. It must preserve the
-- existing setting and prove old REST reads/writes fail, not return zero rows.
ROLLBACK;

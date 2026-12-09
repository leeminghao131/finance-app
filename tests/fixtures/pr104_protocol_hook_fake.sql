-- Appended inside the rollback-only candidate transaction on a disposable DB.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
SELECT set_config('request.headers','{}',true);
DO $test$ BEGIN
 IF public.finance_activity_release_capability(auth.uid()) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Capability accepted without version hook'; END IF;
 BEGIN
  PERFORM public.finance_activity_protocol_pre_request();
  RAISE EXCEPTION 'Missing header was accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $test$;
SELECT set_config('request.headers','{"x-client-info":"supabase-js-web/2.119.0"}',true);
DO $test$ BEGIN
 BEGIN
  PERFORM public.finance_activity_protocol_pre_request();
  RAISE EXCEPTION 'Legacy header was accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $test$;
SELECT set_config('request.headers','{"x-client-info":"mh-finance/activity-split-v1"}',true);
SELECT public.finance_activity_protocol_pre_request();
DO $test$ BEGIN
 IF public.finance_activity_release_capability(auth.uid()) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Approved header did not activate capability'; END IF;
 IF public.finance_activity_release_capability('22222222-2222-4222-8222-222222222222') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Wrong owner capability accepted'; END IF;
 IF (SELECT count(*) FROM public.records)<>2 OR (SELECT count(*) FROM public.finance_activities)<>1 THEN RAISE EXCEPTION 'Compatibility hook changed owner RLS'; END IF;
END $test$;
RESET ROLE;

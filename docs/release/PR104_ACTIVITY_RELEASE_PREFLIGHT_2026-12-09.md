# PR104 release preparation — NOT APPROVED FOR PRODUCTION

Exact source: 935b22e4611230ea64afec7370a6f8dfcc4911c4. Deployed main at audit: 57c3d3a727a3bbb87ee08500ec8d98e5d73bcadd. No permanent SQL or Production operation authorized. This branch is a TEST Preview and a candidate for later release preparation, not a deploy instruction.

## Code-level gates
- Existing exact Vercel tier/hostname/project allowlist remains authoritative. A separate registered production Activity client is required; arbitrary production URL objects are rejected. TEST preserves legacy compatibility for now. The release candidate must fail closed on Production until the new authenticated release-capability RPC proves the server compatibility hook is active.
- Split and atomic Expense writes cannot fall back to the legacy protocol on Production. Ordinary pending pre-release expense recovery is preserved. Production snapshot always requests the complete split-aware atomic RPC. Only explicit capacity exhaustion may use the existing verified pagination, with the original token pinned on all queries.
- New Activity UI/lifecycle behavior is enabled for verified protocol targets; TEST warning remains TEST-only. Existing Pause, 30-day trash, unchanged financial shares, nine-sheet Activity export and Finish removal retained.
- B09 candidate uses the existing X-Client-Info header (version marker, not a secret or security boundary). The review-only PostgREST pre-request hook rejects incompatible authenticated REST requests with an error, not misleading empty rows. It does not govern Realtime/Auth/GraphQL; browser CORS, actual SDK header behavior, hook permission/reload, existing clients, and stale open views MUST be qualified in TEST. Never silently install a project-wide hook.

## Ordered database review (not a migration command)
Apply only after independent encrypted TEST backup + verified isolated restore, exact object/permission baseline and approval. For Production repeat with independent latest Production backup and isolated clean legacy-schema synthetic migration rehearsal. Do not copy the contaminated TEST schema or any V3 SQL. The exact reviewed source files, in dependency order:
1. docs/database/test_only_activity_split_20261207.sql
2. docs/database/test_only_activity_split_corrections_20261207.sql
3. docs/database/test_only_activity_split_settled_corrections_20261207.sql
4. docs/database/test_only_activity_trash_20261208.sql
5. docs/database/REVIEW_ONLY_pr103_duplicate_identity_20261208.sql
6. docs/database/REVIEW_ONLY_pr103_atomic_activity_expense_20261208.sql
7. docs/database/REVIEW_ONLY_pr103_verified_snapshot_20261208.sql
8. docs/database/REVIEW_ONLY_pr104_protocol_cutover_20261209.sql (rollback-only; separate reviewed activation needed)

Metadata audit: Production has no Activity split/safety RPCs; TEST existing guard/save MD5 match 7338eade268e19288ea0b057bcdfc251 / b47e7adfdae63d50c91ae1fe59f3aa2c. Neither project returned a configured db_pre_request in pg_db_role_setting. Recheck at execution. This does not verify all permissions or managed runtime configuration. Seven source scripts use no direct finance_v3 object names, but legacy schema dependency and trigger behavior still require pristine-baseline rehearsal. Do not execute historical test-only SQL on Production by filename substitution; prepare approved forward-only migration artifacts with pre/post fingerprints, precise locks, grants/RLS, and transaction boundaries.

## Mandatory unfinished release gates
- Full encrypted TEST backup and separate isolated restoration; current connector cannot make a native dump. Preserve obsolete V3 history; no cleanup.
- Permanent TEST activation of three PR103 migrations plus separately reviewed protocol hook after backup. Verify real HTTP old/current builds, anonymous and two test accounts, no false zero totals, no cross-account access; confirm existing previews cannot make incompatible writes; stale open UI must be closed and reload explicitly tested.
- Windows/Android and two-device concurrent saves, duplicate/confirmation/cancel races, network loss, original pending recovery, FX bank cash, Activity trash, ordinary records, all analytics and Excel. User previously confirmed several Activity operations but sync was not accepted. No fake real-device results.
- Fresh production backup and isolated restore; stage additive schema, compatible client build and explicit cutover with no old clients still open; database and code rollback independent. Before new writes, exact approved rollback may restore old reader. After new split rows, retain split-aware reader and preserve all events; do not point to PR98 or overwrite data with old backup. Any write freeze, hook removal or production migration requires separate approval.
- Exact commit CI, Preview runtime acceptance, Production migration/merge/promotion separately authorized. No automatic release from this document.

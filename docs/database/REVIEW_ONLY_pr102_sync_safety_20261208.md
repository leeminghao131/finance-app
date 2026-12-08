# PR102 server review — no migration authorized or executed

Scope: independent TEST only. Proposed changes require separate owner approval. No table/record writes in this patch.

01/02 — Atomic duplicate warnings: current client preflight detects exact matching effective expenses or actual settlements, not a uniqueness constraint. Two simultaneous preflights can both see no match. Extend the server save RPC using the existing per-owner/Activity transaction advisory lock, and require explicit confirmation of a server-returned conflict token for a legitimate repeated transaction. Token must bind owner, activity, kind, canonical normalized bill or settlement fingerprint, matched immutable IDs, current revision set, and original request ID. Retry of the same ID remains idempotent. No automatic merging or deleting old duplicates. Test two clients, partial repayment race, genuine duplicate override, same-ID replay, and stale confirmation.

03/15 — Stable participant identity: validate historical original expense rows AND all correction replacements, even removed/voided participants. Do not automatically merge already-existing ambiguous identities. Surface conflicting UUID/name pairs to owner for a reviewed remediation; preserve immutable evidence and old settlement cash. Client now reuses historical IDs, but the authoritative guard still needs this extension.

04 — Settlement correction: append-only versioned correction events for actual payment records, preserving original payment history. Edit/void/restore must update effective payment projection, group positions, account cash, calendar, review, reconciliation, exports, all client receipt validators and view/RLS/owner/version guards together. Never represent repayment reversal as Income/Expense. Compatibility with old previews must be gated. Test after settled bill edits, previous date, friend-only payment, stale revision, duplicate retry and concurrent correction.

05 — Old preview cannot understand split data. Require one exact compatible Preview on both devices before any sync test. Do not retire old previews or alter Vercel protection without approval.

07/08 — Client keeps only opaque hash and UUID in localStorage, migrates prior per-tab marker; it can recover a matching committed receipt. Unknown, uncommitted requests without reconstructible payload intentionally stay blocked. A safe server-side request cancellation/status protocol under the same transaction lock is required before enabling an explicit abandon-and-retry action. Browser storage clearing still loses the marker; no raw financial payload persisted. Consider encrypted recovery only with separate product approval.

10 — Ordinary Expense + Activity tag remains a two-step write by original design. Existing warning and manual association preserved. Fully atomic association requires a narrowly scoped authenticated RPC (same record request ID, version and Activity guard); audit every legacy writer call and rollback before approval. Do not rewrite original CRUD.

28/29/33 — Full verified snapshot reads and fail-closed totals are retained. Benchmark Android/Windows and realistic synthetic ledger sizes. Future single-owner atomic snapshot/notification revision protocol requires review; do not remove revision checks or display unverified balances as current.

Migration review must include independent encrypted backup/restore, TEST synthetic rollback cases, older client compatibility, actual two-device concurrency, RLS and exact commit CI/Preview. Production remains untouched.

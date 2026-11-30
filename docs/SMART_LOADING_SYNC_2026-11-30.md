# Smart Loading & Sync — Phase 1 (TEST ONLY)
Base 863406bde59c8666b234d2b6ee6b23761254adc8. No production database, environment, routing, financial writes, or migration changes.
- Replace initial/auth verification white page with lightweight bilingual Cosmos skeleton, explicit retry/error and TEST marker.
- Automatic focus/reconnect/realtime/periodic refreshes coalesce and wait for the active read. Keep a trailing refresh so no notification is discarded; explicit conflict reloads stay intact.
- Parallelize owner-filtered settings and month requests with existing table scans, and with final revision verification. Existing two-pass reads, counts, IDs, versions, cross-table checks and mutation epoch remain unchanged.
- Lazy-load comparison/savings popup content only when opened. Keep other launcher components and existing callbacks unchanged.
- Synthetic tests cover queue behavior, owner switch, loading gate, preserved checks. No benchmark or real-device success may be claimed until measured.
- Persistent cache, incremental sync and deeper rendering are separate next steps. Do not merge or promote this incomplete candidate.

## Phase 2: TEST incremental read
- Verified TEST trigger definitions for records, transfers, finance_claims, finance_claim_repayments: all accepted UPDATEs increment version; the other two row tables retain full reads because their equivalent trigger contract was not established.
- Only automatic refreshes in TEST use a recent, accepted in-memory raw snapshot. Compare complete count-checked id/version/created_at/updated_at manifests, fetch changed rows twice, retain global cross-table verification and write-epoch check. Full fallback on missing IDs, rollback, unexpected/mass changes, errors and periodic five-minute limit. Cold start, explicit reload, and reconciliation remain full reads. No persistent cache is used as an authoritative delta source.
- Synthetic byte comparison for 700/5k/10k added, not actual phone network timing. Updated one old structural assertion to include parallel settings/month requests; all existing full-pass checks retained.

## Phase 3: TEST private-device snapshot and rendering
- Optional, per-owner encrypted IndexedDB snapshot of accepted normalized ledger; AES-GCM, non-extractable origin-local key, 24-hour TTL, fresh server getUser before cold-start display. Same-origin key storage does NOT protect against XSS/compromised device. No tokens/passwords copied. Read-only preview shows last verified balance, income/expense, outstanding claims and history; not the full interactive dashboard. Cold offline launch cannot authenticate and remains skeleton. No persistent cache is used to authorize writes or as delta input.
- Clear per-owner cache on signout/account switch/opt-out; transactional epoch check prevents late save resurrection. Storage failure leaves normal cloud workflow intact. Same-session memory snapshot can display after failed refresh, clearly marked read-only.
- Mobile list content-visibility defers offscreen paint, retains all rows and editing; not full virtual list. Lazy comparison and savings modules from Phase 1 retained. Real browser IndexedDB lifecycle, privacy, logout, portal and paint behavior require manual tests. No production release authorization.
- Corrected old return-shape assertion after adding a non-enumerable in-memory sidecar; no runtime validation removed.

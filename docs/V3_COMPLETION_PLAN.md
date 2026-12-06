# V3 completion plan (2026-12-06)
Baseline: Draft PR #100, cdb37ce8dece41bfced676f70bdb4a00bb0e5483, 626 passing tests. No production write/merge/deploy. All work remains TEST-only. 
## Delivery order
1. Financial authority batch: foreign cash weighted book-cost ledger, native-currency debt agreement, foreign refunds, confirmed-cost correction. Complete calculation, immutable owner RPC, unified read, UI, encrypted operation and targeted tests before enabling any writer. Foreign cash acquisition is exchange, not consumption; MYR liquidity and foreign book assets must be separate, market valuation informational.
2. Transaction lifecycle batch: split edits/void/adjust, historical Activity scope, ordinary FX edit, all dependent reports, original receipts and settlement history. Preserve immutable original identity; no retroactive repayment rewrite.
3. Integration/offline batch: original Dashboard and old feature parity (claims, reconciliation, settings, custom options, budgets, recurring, CSV preview/import, full exports); encrypted dependent commands, offline PWA startup, contact and receipt staging, clear sync/conflict/recovery controls. No plaintext financial cache. No use of Production credentials.
4. Release candidate batch: coherent original UI, bilingual/mobile, authenticated real-browser end-to-end and all acceptance scenarios, performance/security, encrypted backup and verified recovery plan. One consolidated user acceptance; no main merge or production deployment without explicit approval.
## Efficiency rules
- Work on related modules together, reuse existing RPC/replay/queue primitives. Avoid cosmetic rewrites or redundant layers.
- Prefer a single batch commit when repository tooling exposes a verified base tree and safe compare-and-swap ref update; otherwise sequential minimal commits on the existing Draft branch (never guess a tree). CI may run automatically per push, but review targeted cases during implementation and one full exact-head run per batch.
- Keep incomplete writers disabled until all consumers and security guards are verified. Test SQL in independent TEST using synthetic rollback fixtures; verify zero residual data. Full CI at batch gate, not after every minor edit; update PR at milestones, report actual blockers.
- Separate implementation from release. No feature-complete claim until all gates above and manual acceptance.

# F03 — explicit LTP outcome before game hop

29 November 2026. Scope: staging only. Production writes require separate immediate approval.

## Verified baseline and reproduction

The isolated `codex/f03-ltp-hop-validation` branch was initially at 9796d7f. It was fast-forwarded to F07 e1a7e12; runtime files match staging release 99cd7f8. Fresh provider metadata confirmed Worker 1e2caf94-93f7-4ad1-a7a0-1da98d0de78b at 100%. Served index-BM4MFHT8.js SHA-256 d3d2a910bfa185759adc1667df73e57ec3f5b27a1d3d0399d8026cb71023653d matched the retained F07 receipt. Supabase target is test/staging tkbdyzxwwbhkpztgjjxh. Preflight found zero open sessions.

The group control hopped and billed its two sessions together once. Solo LTP displayed the draft default lost, hopped successfully with persisted outcome NULL, then its group continuation checkout failed with invalid_ltp_result. The database states were unchanged by failed checkout. Retained private evidence: test-artifacts/f03-20261129-repro-01-attempt-03/evidence.json and screenshots. Earlier harness failures are retained: a label locator failed before any session creation; a newly started control lacked remoteRevision and the application blocked its hop before any request. Refresh resolved the latter. It remains a separate acknowledgment defect, outside F03.

Cleanup used supported UI: reject only the failed test continuation, then Bill & Done on its orphaned source with explicitly selected lost and rounding disabled. No backend outcome repair. Postflight: zero open sessions; full non-test session, bill, payment, inventory and stock row digests equal preflight. QA financial/audit history remains as evidence. Role retirement was completed after qualification (see final acceptance below).

## Root cause and reviewed design

openSessionCheckout defaults lost in its draft; hopSession ignores it. Neither hop RPC checks or persists a result. Financial v2 correctly refuses a carried solo-LTP row without its result. Additionally, the previous billing code only waived the current winning session, not carried winners.

Independent architecture review approved explicit selection plus **Save Result & Hop**. Saving and release occur in one transaction; a separate save command would introduce an unnecessary second queue/revision race. UI starts blank for an unresolved result and blocks before queue insertion. Both server paths validate canonical LTP mode and outcome, persist typed/raw values and reject missing/invalid decisions without committed effects. Normalized retries pin the outcome and preserve old absent-field fingerprints; already committed receipts resolve before the new transition guard. New legacy receipts also bind actor, session and outcome. Historical metadata-less replay behavior is retained.

One shared helper applies the full game-line waiver for every selected winning LTP source in preview and finalization. Consumables remain payable. Typed normalized LTP fields override raw compatibility values. Financial SQL is unchanged. Existing zero-total bill restrictions remain: a winning game-only bill needs a positive continuation/consumable to issue.

The old frontend cannot reliably bill carried winning results. Do not roll back to it after such hops; retain a compatible candidate build or forward-fix. No existing unresolved hopped record is silently assigned lost.

## Reviews and checks

Architecture GO and independent code-review GO apply to staging qualification, not release acceptance. Code review identified a legacy changed-outcome replay gap, fixed with a new-event fingerprint. It also caught an overstated local pause assertion; the corrected proof includes the pause payload and exact resumed_at assertion.

TypeScript passed. Full suite: 74 files, 671 tests passed using NODE_OPTIONS=--no-experimental-webstorage (the host Node experimental localStorage conflicts with jsdom). Native isolated PostgreSQL 17.12 final proof passed 16 checks covering both RPCs, missing/invalid no-op parity, won/lost paused persistence, identical replay, changed-outcome conflict, old normalized receipt, group/non-LTP, stale revision and normalized operation without app_state. Original and corrected proof artifacts are retained.

Staging installed f03_ltp_hop_guard only after an atomic source-fingerprint check. Rollback-only staging missing-result proof passed on both endpoints, comparing complete session, pause, audit, event, mutation, bill, payment, stock, inventory and app_state digests. Rollback removes its fixtures. Browser qualification and final reconciliation subsequently passed (below).

## Acceptance verified

- Candidate and shared-hosted UI: missing decision produces no request/queue/state change.
- Lost/won → gaming and consumables, paused and ordinary non-LTP controls.
- Exact per-source game waiver, preserved consumables, one bill/payment set and no duplicate effects.
- Same-ID retries, changed-outcome conflict, stale revision and interrupted acknowledgment recovery.
- Postflight reconciliation, QA retirement, source/atlas/wiki updates and independent final evidence review.

## Candidate qualification completed

All six primary cases passed against installed staging SQL with candidate assets confined to two test browsers: lost/won → gaming, lost/won → consumables, paused winning source, group and Playstation non-LTP. Four unresolved solo cases blocked without RPC, queue or session changes. Identical hop and financial submissions replayed original results; changed-outcome hop reuse was rejected. Two consumables cases used an existing reusable item, preserving physical stock. Additional discarded-success-response → recovery → reload → continuation → bill and two-winning-source multihop cases passed. Artifacts: f03-candidate-20261129-01 (first case passed; retained pause locator failure), f03-candidate-20261129-02 (exact-session resumption and remaining cases), f03-lostack-20261129-01, f03-multihop-20261129-01 under test-artifacts. No blind business-request replay followed an ambiguous result.

Native final proof adds historical legacy-receipt replay (16 checks). Staging guard proof rollback left zero fixture rows. Both hop RPCs retain authenticated execution and deny anonymous execution. Security advisor scan retains existing project warnings; the updated functions have fixed search paths and authenticated security-definer RPC warnings are expected for the existing architecture. No grants or RLS policies changed.

Cloudflare staging Settings was freshly inspected: Builds shows connection buttons (GitHub/GitLab/Origin), with no connected repository. Push is version control, not deployment. Exact candidate index-Dao8SAyL.js SHA-256 9bb87969d4b0436a42ccde49c380b13cf33753a62052a9623bed9a857b3ae9a7. Dry-run package validation passed. Shared staging deployment and hosted verification subsequently passed (below).

## Shared staging and final reconciliation — 29 November 2026

Runtime commit b109b57aebbe35be16729b2bd638ad8eb9e188df was pushed before explicit deployment. Worker version **21f5ef43-052b-43bf-8b67-4c93b51f0637**, created 2026-11-29T10:28:04.362587Z, serves 100% of staging traffic. Its public JavaScript hash equals the tested candidate above. Hosted run `test-artifacts/f03-hosted-20261129-01/evidence.json` passed lost → gaming, won → consumables, and Playstation non-LTP controls against actual public assets, including missing-result no-op checks and exact receipt replay. These are additional to eight candidate cases. No production writes occurred.

Authoritative `test-artifacts/f03-baseline/final-reconciliation.json` and decoded/summary companions reconcile all runs, including failed attempts and supported UI cleanup: **24 closed sessions (23 billed, one rejected), three closed tabs, 14 committed hop receipts, 13 committed financial receipts, 13 bills and 13 payments**. Every financial receipt and hop points to one event; each bill has one payment equal to its total. No sessions or QA tabs remain open. Full protected non-test sessions/bills/payments and complete inventory/stock row hashes equal original preflight. Primary compatibility state remains version 833 and hash 70fa8e42c1687ea606a236a128bb5a4d. Retained QA transactions/audits are not deleted. Both exact QA role accounts are inactive and their local credential file was removed; see role-retirement.json.

Scope limits: current normalized UI paths were exercised live; legacy missing-result rejection was proved on staging inside a rolled-back transaction, with broader legacy behavior tested locally. This did not add a fresh concurrent hop-versus-checkout race test; existing locking remains unchanged. Newly started sessions can still lack the acknowledged remote revision until refresh (separate F07 acknowledgment defect). Zero-total bill policy and historical unresolved hopped records are unchanged. A frontend rollback must preserve carried-winning-result billing compatibility. Staging acceptance does not authorize production release.

Independent final architecture review: **GO for F03 staging acceptance**. Reviewer verified raw receipt against decoded reconciliation, all protected hashes/counts, 14 single hop event/audit links and 13 single financial event/bill-issued-audit/payment links. All billed sessions/tabs point to the owned bill set. Existing financial SQL normalizes discount attribution/time and ordering, so raw bill JSON is not claimed byte-identical to the canonical receipt; economic values reconcile, and typed two-decimal amounts equal rounded canonical values. No F03 blocker remains.

Exact branch atlas was regenerated after implementation and checked against all 400 source hashes with no dangling edges. Canonical wiki backlog, source map, journey and open questions record acceptance and residuals. Private artifacts remain outside Git. Canonical wiki lint retains two pre-existing missing historical bundle links in wiki/log.md; no new structural errors remain after correcting separate-worktree references.

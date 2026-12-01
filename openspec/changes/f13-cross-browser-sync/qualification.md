# F13 qualification · 1 December 2026

## Release scope

Application baseline 0486ba8 matched GitHub main. The public production Worker served index-Ccliqf10.js, SHA-256 fd67ae43702d97ada98cb096b2422123ef87a400a5e072d1b1552729639736d8, with the eleven expected flags. Read-only catalog checks matched the staging and production function-body fingerprints for normalized rejection, legacy rejection, checkout v2, financial adjustments, financial receipt lookup and the terminal rejection guard. The F13 read function was installed only on staging. Its body fingerprint is 804f3c5b212a138975c45104a0df2480. It uses invoker rights, permits authenticated calls, and denies anonymous execution. No production write was performed.

## Local release checks

- The earlier UI stayed stale beyond the ten-second deadline with the final change suppressed. Floor and Bill Register fixtures passed on the candidate with two, five and six independent Chromium profiles.
- A six-profile run across Chromium, Firefox and WebKit issued one checkout and failed three post-commit reads on the writer. Every peer showed the correct result after suppressing the final notification. The harness measured 4.888 s from its post-command observation point. This is a browser fixture measurement.
- 796 unit and component tests passed across 91 files on the ordering-fix candidate. TypeScript and the application build passed. Vite retained its large-chunk warning. A deterministic delayed-read test held an earlier peer read open through confirmation, then verified closed session, paid bill, one payment and subsequent legitimate refund.
- PostgreSQL 17.12 verified conflicting reject/checkout wins in both directions, actor/identity checks, rollback, paused continuation/stock behavior and mixed-version replay with app_state unavailable. A separate SQL fixture checked venue/role isolation, one-snapshot floor and register projections, child-only updates and unchanged responses.
- Candidate 94b7098 produced staging entry index-BwGh8_BD.js (SHA-256 40ba21b8dd8252db9b071b4f0dc3c5486f998f407ff3d88c6a29e4ba4f6cbe8c) and queue-compatible rollback index-DaMqiVPv.js (SHA-256 c3e8f7e33181416892da3c7d38138d55c7e2966e3149ccf6ec9c87e631f51563). Both retain normalized command recognition and financial lookup. The rollback suspends new rejects. Artifact identity alone does not prove pending-profile recovery.

## Integrated staging database tests

These runs served candidate assets on loopback and used authenticated staging WebSockets, RPCs and database postflights. Hosted Worker acceptance is a separate gate. Evidence files reside in the private test-artifacts directory under each run ID.

| Gate 1 scenario | Outcome |
|---|---|
| Two screens, reject; f13-dc21a4f7-6162-4a5c-b4ab-3eeddbf55be9 | One start and one rejection. Server command 51 ms, observed acknowledgement 356 ms, peer floor available 2.871 s after acknowledgement despite suppressed event. Database confirmed rejected closure and no bill. |
| Six screens, checkout; f13-6ac139a3-2470-4f64-9778-e9324701fadd | One bill and one payment. Six failed post-commit hydration requests on writer, all five peers missed the last event and showed the bill within 2.876–5.886 s after acknowledgement. Checkout acknowledgement 2.947 s, including 2.275 s in the server command. |
| Five screens, lost checkout response; f13-7680b558-dfa2-46cc-90df-e7ed98c84142 | The harness stopped on a notification counter before it observed a drop. Read-only reconciliation verified the original session closed, one bill and one payment. This run does not qualify combined notification-loss timing. |

The above three runs used the first staging-targeted build. Its SHA-256 was 6867ad638b17ed1b483f7969c81d31589faedda6faef319d93b2027767799f3d. Its build recorded the parent commit because the first candidate had not yet been committed; the later build guard requires clean application inputs.

Independent bounded read exercise: 39 check requests at concurrency 2, 5 and 6. Maximum read times 448, 607 and 641 ms respectively. A 30-row register projection reached 166,408 decoded bytes, unchanged results 95 bytes. A separate 50-row read measured about 284 kB. Across the sampled staging log interval, 199 read_peer_view calls returned HTTP 200, upstream median 154 ms, p95 996 ms, maximum 1,766 ms. This interval included concurrent test activity. SQL computation still runs for unchanged results.

## Release decision

Correctness and performance have separate gates. A few successful cashier actions cannot establish a p95 or p99. Record request/commit/DOM timings for representative stock-changing and game-only operations and retain first-period production monitoring under the [implementation plan](plan.md). Review and approval of a remote feature-branch push, hosted Worker validation, venue profile inventory and immediate production approval are separate from Gate 1 results.

## Independent follow-up

A slow unrelated read can delay a peer financial event in the original serial queue. Commit 030d600 wakes the active venue's Bill Register immediately when a checkout or financial adjustment INSERT arrives, while its authoritative query, role controls, single in-flight read and quiet periodic repair stay in effect. Continuous event bursts are coalesced and do not starve the register. 798 tests passed across 91 files. Candidate SHA-256 5d93b3fc965cff4825f50b976bbdcd052dfcb127ea15c532c4db798b5896ae3e; same-source rollback dcab6e1f5b401201ab294f11e610d62149f56c556606ce8257806beec5149dd9.

Two independent staging receipts sharpen the diagnosis. In the six-screen fault case, checkout spent 2.275 s in its database command (core 2.219 s), about 2.653 s from admitted request to upstream result and 2.947 s from the harness click to acknowledgement. The normalized reject spent 51 ms in its database command. These figures cannot establish a typical cashier percentile.

The rollback rehearsal at 94b7098 (f13-42583680-574a-41f9-9456-56d947121b2a) dropped the successful checkout response and failed its initial status read. Reloading the rollback build on the same origin kept the pending mutation ID, recovered the original actor's result, and produced no second financial command or print job. The database confirmed one bill and payment. One healthy peer took 1.349 s from event to visible row on that earlier build.

A disposable database run exercised 120 independent checkout commands over six concurrent authenticated connections. Counts for closed sources, distinct bill numbers, paid bills, payments, audit records, change events and committed mutation results were exactly 120. Concurrent replays of a single committed command returned its original result. Run the checked-in local verifier with --f13 and its documented embedded PostgreSQL dependency. This proves database invariants under the tested workload. It does not measure hosted browser latency.

Settlement qualification on 94b7098 used a deferred checkout. A print-preview modal prevented the harness navigating to settlement; no settlement request had been sent. The retained failed run was reconciled read-only. A separate first-settlement run admitted only that exact unpaid synthetic bill with no payments, then settled it once. Five peers repaired the final lost settlement notification in 2.887–3.882 s, and postflight verified one payment, paid in full. See f13-678bfc30-61ed-446a-bada-9d522f801b85/first-settlement.jsonl.

The final local mixed-engine run on 030d600 completed in 4.890 s after losing the final event, with six screens, one command and three read failures. The full application suite passed 798 tests across 91 files. The 120-command proof is reproducible with F07_PG_DEPS pointing to the documented embedded PostgreSQL runtime and node scripts/verify-f07-session-rejection-local.mjs --f13. Test-only commit 176abd8 did not change the application bundle.

Final healthy six-screen trial on application commit 030d600 used the locally served candidate and live staging services. The cashier received checkout acknowledgement in 981 ms. All five peers rendered the bill 520–606 ms after event arrival and 1.340–1.426 s after the canonical HTTP response. The database confirmed one closed session, bill and payment. This trial exceeded the proposed one-second peer target and cannot establish a percentile. Receipt f13-84e3e0fd-61a5-4940-856c-e5f69f07fa46/execute.jsonl.

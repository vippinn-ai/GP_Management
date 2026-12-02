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

## Hosted staging on 1 December 2026

Worker version 6ea4ebb5-9783-4061-849e-912d8205945c served commit c784268. All 13 public files matched the reviewed distribution. The staged database and browser postflights found the following outcomes using independent signed-in Chrome profiles. Timings below measure the cashier HTTP response to peer visibility unless otherwise indicated. This interval begins after the database commit.

| Scenario | Result | Receipt prefix |
| --- | --- | --- |
| Healthy issue, six screens | Cashier acknowledgement 1.003 s. One peer displayed at 0.366 s and four at 2.033–2.045 s. One closed source, one bill and one payment. | f13-bab3d033 |
| Normalized rejection, final event dropped | Acknowledgement 0.640 s, observer repaired in 4.883 s, zero bills. | f13-5336db0d |
| Checkout with five final notifications dropped and five failed writer reads | Acknowledgement 1.069 s, five peers repaired in 0.376–3.787 s. One bill and one payment. | f13-e9292133 |
| Lost acknowledgement, five screens | Recovered the original financial operation in 3.683 s. One bill and one payment. | f13-58f402fa |
| Deferred issue followed by settlement | Issue acknowledgement 1.257 s. After the final settlement event was suppressed on five peers, all registers repaired within 3.890 s. One payment closed the balance. | f13-c278c1a6 |

During the first healthy checkout four concurrent projection reads spent 1.198–1.214 s upstream. Concurrent report traffic limits attribution. The deferred-issue run also measured 1.235–1.334 s for four-kilobyte changed reads. Separately, an unrelated operator snapshot recreated the active register's permission callback and restarted its observer. A mounted regression reproduced the redundant full read, then verified digest preservation and invalidation after identity, access or venue changes. Application commit e103065 fixed the dependency, passed 800 tests across 92 files and passed TypeScript. At Gate 1 the revised six-screen run acknowledged in 1.156 s. Peers rendered 0.440–1.461 s later with one bill and one payment.

Worker version 72697aa5-ff6c-41be-af15-3ee7fe5f52a1 serves e103065. During propagation one canonical HTML response still served the prior build. Qualification began only after all 13 canonical assets matched. The served entry is index-DKWAH1nd.js with SHA-256 2d24f44f1b21c2e51ef6086849fdfd246eb903aeb9d734bce8bc070b48a2be07. Deployment, rollback and public verification receipts are in test-artifacts/f13-release/f13-stage-20261201-05.

On revised hosted staging (e103065, Worker 72697aa5-ff6c-41be-af15-3ee7fe5f52a1), the isolated healthy six-screen checkout acknowledged in 1.406 s. The five peers rendered after 715, 749, 1,055, 1,104 and 1,106 ms from that acknowledgement. Event arrival to render was 136–524 ms. Three peers exceeded one second even measured from the response. Receipt f13-f80a03a8. In a separate run the harness dropped all five final events and failed six post-commit cashier reads. Acknowledgement took 0.972 s and every peer recovered in 1.561–4.402 s. Each postflight verified exactly one closed source, bill and payment. Receipt f13-d160d49d. Five peers observing one checkout are one independent action sample. Neither run qualifies p95 or p99.

Read-only report checks on e103065 loaded Analytics in 1.881 s and the selected date range in 1.308 s. CSV and Excel each contained both historical QA rows (one stock-bearing and one linked-dues), with total, status and payment mode matching the database. The PDF downloaded with a valid signature. PDF rendering and report-wide accounting totals were outside this smoke test. A separate authenticated register check compared bill lines, payments and related bills for both fixtures against their source records.

Hosted linked-dues QA on e103065 (f01-e103065-mx4v82t8) verified five distinct closed sessions and five paid bills. Five payments included three linked to earlier bills; no balance remained. Selecting or clearing previous dues left stored data intact until checkout. All ten expected receipt copies were generated with the correct linked bill references. Physical printing was disabled for this test. Click to acknowledgement was 733–1,021 ms and both linked receipt sets were ready within 370 ms of acknowledgement. Station available at postflight.

Release decision: keep F13 on staging. Correctness passed the exercised workflows. Collect representative sustained six-screen measurements, including stock-changing transactions, and physical till acceptance before considering production. Healthy peer latency exceeded the proposed threshold in the revised hosted sample.

## Unattended staging pilot, 1 December

The hosted application remained e103065. The reviewer opened six separate signed-in browser profiles for each independent checkout, verified the served assets, admitted each synthetic start and checkout once, then checked the stored bill, session and payment. All three commands reconciled. The elapsed time starts at receipt of the canonical HTTP result; an actual database commit precedes that observation. Each peer time uses its observed visible DOM change.

| Fresh checkout receipt prefix | Cashier acknowledgement | Last of five peers visible after canonical response |
| --- | ---: | ---: |
| f13-8c125781 | 832 ms | 1,156 ms |
| f13-2f3f9a24 | 1,015 ms | 1,145 ms |
| f13-115328d2 | 1,166 ms | 1,206 ms |

The repeated one-second misses stopped the ramp before the 100-command pilot target. These three observations provide direct deadline failures and cannot establish p95 or p99. Subsequent low-volume diagnostics exercise different paths and do not count toward that target.

Two distinct authenticated writers (admin and receptionist) checked out separate stock-bearing customer tabs while four peers watched the register. The first read-only identity check caught duplicate aliases for one admin, before cashier work began. The accepted pair submitted 14 ms apart and overlapped upstream by 403 ms. Acknowledgements took 566 and 698 ms. All four peers rendered the first bill in 1,259–1,424 ms and the second in 1,126–1,291 ms after acknowledgement. Database postflight found one cash payment, matching sale line and stock movement, audit, ledger entry and event per billed tab. Both one-unit synthetic SKUs ended at zero and were archived. Receipts are under test-artifacts/f13-stock-diag-20261201.

A separate read-only authenticated staging query profile measured 185.593 ms in the register function for a one-bill search. The inner query measured separately took 90.706 ms, including 50.530 ms on bills and 38.182 ms on payments. Its access checks ran 2,580 and 2,480 times respectively; detail index reads were under 1 ms each. This identifies avoidable query work. Network transit and notification delivery also contribute to end-to-end latency. The per-function server profile and the actual peer HTTP measurement cover different intervals.

In disposable PostgreSQL, a candidate SELECT policy scoped to the actor's own active memberships matched 50 access cases, preserved the four representative register digests and reflected revocation on the next READ COMMITTED statement. Bills and payments kept their existing write predicates. A separate proposal depending on the visibility of organizations was discarded because a future change to organization discovery could broaden financial reads.

The independently reviewed staging experiment used a bounded transaction with NOWAIT locks, an unconditional rollback and a separately verified catalog fingerprint. The actual filtered register function took 259.482 ms on the baseline and 22.611 ms on the explicit-membership candidate. Both returned the same independently checked projection digest. Postflight confirmed the original policies, grants and function fingerprint and zero migration-history rows for the experiment. This is one paired server-side sample. A permanent migration would affect every direct read of bills and payments and requires regression checks on the full read/write surface followed by a six-screen browser comparison.

Healthy rejection (f13-0d510ba7) confirmed in 284 ms from the rejection dialog. Five peer floor cards displayed Available 567–1,148 ms after the canonical response. Four exceeded a second. Postflight found one closed rejected source and zero bills. Healthy settlement (fresh fixture f13-dba2f65f) confirmed in 461 ms. Five register peers displayed Issued, paid equal to total, and zero due after 975, 1,011, 1,033, 1,070, and 1,070 ms. One closed source, one paid bill and one payment were verified. The first settlement timer compared mixed-case status to CSS-uppercase visible text and timed out. Read-only reconciliation verified that bill had already settled; no command was replayed. The corrected timer used a fresh fixture.

In a local write-compatibility check, original and candidate policies each returned the same results for 364 cases covering both financial tables, upserts, RETURNING, cross-venue access and revocation. This leaves browser performance under a persistent staging candidate unqualified.

The healthy rejection notification uses loadNormalizedRealtimeOverlay. A read-only replay took 372 ms across five reads in three phases: session row, related items/combos/pauses in parallel, then audit. A separate reconciliation RPC for the same just-rejected source took 253 ms over HTTP; an unchanged digest took 254 ms. The isolated replay was run on an otherwise empty live floor and cannot be added to a previous action's timings as an exact decomposition. Prototype displaying the authoritative terminal session row before ancillary reads complete. Verify venue, actor, session identity, read ordering and terminal state with delayed/out-of-order events and the existing repair fallback.

The permanent financial-policy change and early floor update are proposals. The next candidate should repeat the bounded six-screen scenarios, including an open unfiltered register, before resuming the 100-per-action sample. No production acceptance or rollout is recommended.

## Combined register and rejection improvements

The combined candidate is commit 505caa4. The forward migration and its inverse modify only the policies on bills and payments. The optimized SELECT obtains the authenticated actor's active membership set, while the three write predicates retain the original contract. On rejection, the peer reads the matching terminal, unbilled, rejected row in its authorized venue and publishes only the source session's closure. The existing ordered child/audit hydration and periodic repair still run. Covered edge cases include a newer occupant on the station, failed ancillary reads, duplicate events and older raw session fields.

Independent review approved the client change and both SQL scripts. Local PostgreSQL exercised four register digest shapes and 364 write cases under each of the original, optimized and restored policies. Rollback, idempotence and unexpected starting policy guards passed. A separate local run exercised 120 checkout commands and concurrent replay. The application suite passed 805 tests in 92 suites using jsdom storage. An earlier Node 26 run exposed an incompatible global Web Storage configuration; after switching to jsdom two assertions were updated to require the absent fast-path callback on pre-existing paths. The final six-screen mixed-browser fixture recovered a lost notification in 4.893 s despite three failed cashier reads and exactly one checkout. Both TypeScript builds completed. Combined staging candidate entry SHA-256 cce60557f6e2ea1ab3eb35a048728657a384f9b5013ba054cc9ac943d45fe012, recovery bundle e52fa2d42fc987b816164179974d3a59f691279c506ab42359fe65177602346e.

An old-policy unfiltered control on hosted e103065 confirmed in 1.186 s and reached all five peers in 1.631 s. Its 50-row changed projection was 249,046 bytes. Receipt f13-7c95dca9. The previous three healthy filtered controls were 1.156, 1.145 and 1.206 s to the last peer.

Staging migration history and independent catalog checks confirm the eight intended financial policies, intact organization-related policies and grants. Sixteen ephemeral staged DML/access checks matched before and after the migration; all temporary writes rolled back. On the combined candidate (loopback UI, actual staging services), healthy rejection reached all peers in 778 ms and checkout in 1.081 s.

Staging Worker 00fcd42d-24b2-4e29-9610-a343fb2e6430 serves the candidate. A canonical file request briefly returned 404 during propagation. The definitive public attestation matched all 13 files. Initial preflights encountered a 403 on a separate HTTP client and a slow asset GET on the automated browser; no synthetic command was admitted by those checks. Later qualification reused the complete release hash receipt and independently compared the HTML and actual loaded JS bytes before each set of writes.

| Isolated hosted scenario | Previous last observer after canonical response | Combined candidate last observer after canonical response | Independent outcome |
| --- | --- | --- | --- |
| Filtered checkout, three independent commands | 1,156 / 1,145 / 1,206 ms | 898 / 951 / 704 ms | Each source closed with one bill and one payment. Cashier acknowledgements 1,382 / 1,112 / 878 ms. |
| Healthy session rejection | 1,148 ms | 636 ms | Rejection dialog to acknowledgement 470 ms, exactly one rejected source, zero bills. |
| Healthy settlement | 1,070 ms | 516 ms | Confirmation to acknowledgement 558 ms, one payment, paid equals total and zero due visible on every peer. |
| Two simultaneous independent stock sales | 1,424 / 1,291 ms | 762 / 1,022 ms | Two automated cashier profiles signed in as different users submitted 15 ms apart with 622 ms overlap. Cashier acknowledgements 1,070 / 810 ms. Each tab closed with one bill, payment, stock line, movement, event and audit. Both synthetic SKUs were archived after verified depletion. |
| Checkout, five lost final notifications and six failed post-commit cashier reads | 4,402 ms | 4,351 ms | Acknowledged in 1,109 ms. One checkout command, one closed source, bill and payment. |

All six-screen cashier tests used separate browser contexts on one host. The comparison measures visibility after the harness received the upstream HTTP response, which occurs after the database commit. A value over one second therefore proves a deadline miss; a value below one second is insufficient to qualify the true commit-to-render target. Five observers of one command remain one independent command observation. No p95 or p99 claim follows from this sample. One settlement preflight timed out before a peer reached the dashboard. It admitted zero synthetic writes; the reported settlement used a fresh fixture.

The final Analytics check verified total, payment mode and status for the fixed stock and linked-dues QA bills in CSV and Excel; each appeared once. The PDF downloaded with a valid file signature. This does not establish report-wide totals or physical print quality.

Linked-dues run f01-505caa4-20261201a reconciled five closed sources, five fully paid bills and five payments, including three linked dues. Ten expected receipt copies reached the outbox. Both linked sets were ready within 370 ms after the cashier received confirmation. No physical print was requested.

The three independent unfiltered 50-row checkout trials reached the last visible peer at **1,320 / 913 / 1,290 ms** after the canonical response. Cashier acknowledgement was 1,548 / 1,195 / 1,335 ms. All three closed and reconciled exactly once. Receipts f13-8dc89048, f13-0816a7cb and f13-40968317. The changed register response contained 222,944–240,991 decoded JSON bytes, versus 249,046 in the old control. Two independent misses activate the high-volume stop. Staging functional checks support continued testing. They do not qualify production latency percentiles or the physical tills. Before repeating the volume ramp, measure the notification delay and the time to fetch the visible list separately, and test a smaller first response for the 50-row register while retaining linked-dues, pagination, authorization and receipt-detail parity.

Hosted quiet rejection f13-c5d2c6ea suppressed the final notification on all five peers. The terminal station cards converged in 194, 230, 860, 4,164 and 4,896 ms after the upstream response. Dialog-to-acknowledgement was 380 ms. The database confirmed one closed rejected session and zero bills. All synthetic browsers closed.

## Compact register and exact receipt qualification

### Control and database comparison

On the previous staging client at `505caa4`, the unfiltered 50-row register first displayed in 392 ms with a 238,760-byte read. A separate checkout on that same run changed the register with a 226,168-byte response. Its five observers rendered 1,151–1,227 ms after the upstream canonical response. The matched checkout notification arrived 848–862 ms after that response; notification arrival to row render took 298–373 ms. The server WAL timestamp and browser wall clock provide additional diagnostic evidence, but the two clocks were not independently calibrated. The control journal is `f13-ba9831b2-451e-4bec-9693-2209be2059ac`.

After installing the additive SQL on staging, an independent reader compared both contracts against the same first 50 bills. The original API returned 226,168 decoded bytes in 428 ms. The compact list returned 54,764 bytes in 181 ms and the first full receipt used 4,303 bytes in 118 ms. The combined 59,067 bytes reduced the payload by 73.9%. Unchanged digest replies used 95 bytes. Rows, order, amounts, payment dates and full selected stock and linked-dues receipt records matched. These are single direct-API observations. Browser first paint, automatic receipt readiness and inter-screen delay are separate measurements.

The independent SQL review checked function definitions and caller permissions against the installed migration. Local PostgreSQL exercised 11 list queries, the 5,000-row request boundary, legacy values, membership revocation, missing bills and child-only changes. On the control client the guarded read-only browser check expanded 50 rows to 100 unique rows with the original first page intact, verified two linked bill numbers, opened and canceled the actual Void and Replace dialogs and restored the filter and tab. It admitted zero financial commands.

### Reviewed client and local fault tests

Client `422a3b57ddd8938fa20cd1b351fcdd3bd8fcfd17` separates row summaries from complete bill objects. A selected receipt has its own check, including when only a line or payment changes. Receipt and financial-action reads are scoped to the active user, venue and selection. Independent review found a stale-balance issue in the Receivables group view during development. The reviewed build refreshes that view's open bills, verifies each selected bill, and invalidates a draft whose relevant balance changed. Older pending bills can be selected outside the visible list. Tests cover a removed bill, a late selection response, child-only updates, a stale group balance, and an action on an unlisted historical bill.

All 815 tests in 93 files passed, as did TypeScript and the staging and rollback builds. Six local browser profiles across Chromium, Firefox and WebKit exercised one cashier command with a missed final event and five failed reads. All register observers displayed the row while the receipt endpoint was deliberately held. Upon release the full receipt rendered; a subsequent line-only change appeared without a new list digest or event. The slowest visible repair took 4,877 ms in this local fault scenario.

The first staging-backed browser gate held this client before deployment. A cold register row appeared in 373 ms, while the first receipt took 5,248 ms to be observed. The browser received two full list responses and two exact receipt responses. A mounted reproduction showed that a concurrent bootstrap refresh invalidated the first receipt response, leaving the next read until the four-to-five-second background check. The same refresh also restarted the list observer with an empty digest. The direct SQL size comparison above counts one list and one receipt; this failed browser gate demonstrates why actual browser transfer must also be measured.

### Corrected cold path

Commit `1de48350996fb2d3164cd4cb59034eef73066f24` preserves the list digest during a same-venue bootstrap refresh and permits one immediate recheck when an in-flight receipt read is superseded. Actor, venue, selection and financial-generation checks still discard stale data. A mounted test reproduced the old delay, then verified the corrected receipt within its 800 ms bound and the same digest on the second list check. A separate timer test verifies bounded retries. All 817 tests passed across 93 files. A fresh mixed-browser run reached the last screen in 4,890 ms under a dropped final notification and six failed reads. Staging-backed loopback trial `f13-a929c8bd` observed the actual first row at 181 ms and the complete preview iframe at 347 ms, with one 58,460-byte list and one 4,661-byte detail read.

### Hosted six-screen comparison

The staging Worker `cfad0943-bc5e-4ee4-a1f8-31b910f9bbb8` served all 13 distribution files byte-for-byte. Each scored checkout used six separate Chrome profiles on one host, one cashier command and five observing profiles with the unfiltered register open. Each of the three source sessions closed with exactly one bill and one payment.

| Independent checkout | Cashier acknowledgement | Slowest peer after upstream response | Response to notification arrival | First row / first receipt | Register RPC bytes through first receipt |
| --- | ---: | ---: | ---: | ---: | ---: |
| `f13-d91e13d2` | 1,334 ms | 1,123 ms | 804–821 ms | 174 / 316 ms | 62,978 |
| `f13-575da76c` | 1,119 ms | 857 ms | 576–596 ms | 439 / 1,098 ms | 62,885 |
| `f13-a82ce9b5` | 1,174 ms | 1,127 ms | 842–868 ms | 186 / 534 ms | 67,598 |

The last column includes duplicate and unchanged list/receipt responses. All REST responses observed while opening the register, including concurrent bootstrap traffic, totaled 62,978 / 67,512 / 72,225 decoded bytes. The comparable control window used 238,760 bytes. The three changed list responses were 58,102 / 58,130 / 58,158 bytes, versus 226,168 bytes on the control. The receipt can still require one immediate repeat on conflict (third run). The previous unfiltered checkout trials reached the last peer in 1,320 / 913 / 1,290 ms.

Two of the three independent hosted trials exceeded one second even when measured from the upstream response, which already follows database commit. The larger load run stopped under the agreed gate. In those two runs, even before the browser could fetch the changed list, the matched checkout notification took 804–868 ms to arrive from the upstream response. A peer in the first run rendered before its matching notification, consistent with overlap with a scheduled refresh. Among peers that rendered after notification, event-to-visible times in the two misses ranged from 80 to 315 ms. The existing instrumentation does not separate publisher delay, Realtime delivery and network transit inside the pre-notification interval. These trials establish a release blocker without establishing population percentiles.

The hosted filtered checkout `f13-16e14446` acknowledged in 1,213 ms. Its slowest peer displayed the bill in 754 ms after the upstream response. Hosted fault run `f13-ff7c56ff` withheld the final notification from five peers and failed four post-commit reads on the cashier. The cashier acknowledged in 1,447 ms and all peers repaired in 2,233–3,538 ms. Both runs independently confirmed one closed source, one bill and one matching payment. Healthy rejection `f13-a73cbb44` acknowledged 387 ms after confirmation and cleared every station card in 500–518 ms after the canonical response. The rejected source had zero bills.

Quiet hosted rejection `f13-b5a4f7a1` acknowledged in 348 ms. Five withheld notifications led to five station-card repairs in 1,377–2,959 ms, with one rejected source and zero bills. An earlier sign-in preflight returned HTTP 429 before any operation was admitted. A fresh run after the login window supplied the reported observation.

### Settlement filter correction

In hosted trial `f13-022771e6`, the cashier issued a ₹5 deferred bill, typed its bill number and immediately clicked Settle. The expected dialog did not open. The server confirmed one closed source, one pending bill, zero payments and no settlement submission. The independent reviewer reproduced the lost click when only the selected read was delayed by 500 ms. The same control on a verified filter opened promptly. The previously enabled action could start during the 250 ms search debounce and lose its intent when the new query replaced it.

Commit `16edadd17fa12308cab41bc4ff92f792ed26f1dc` disables row and preview financial actions until the server-verified filter matches the displayed filter. The mounted tests cover the same bill remaining in the results and a stale bill disappearing from them. The SQL, notification, row-fetch and rejection paths are unchanged from the three scored trials. All 819 tests in 93 files passed. Six mixed local profiles handled five failed reads with one checkout and visible repair within 4,886 ms. The build also passed TypeScript and produced a same-source rollback artifact.

The corrected Gate 1 client performed the first and only settlement on the original ₹5 source, verifying both build identities and the prior zero-payment state first. The cashier acknowledged in 588 ms; five independent observers showed Issued, fully paid and zero due within 534–580 ms after the canonical response. One preflight failed at login with zero financial commands. Final staging Worker `a0ea943b-9a0b-4bc9-98d6-11be9a704dd4` serves the corrected client. A transient public asset 404 during propagation cleared on recheck. All 13 public files matched and the entry SHA-256 was `b3e2ad2b60a42aa1a1daabdbd155f88ff7a8bb03cc20594dd3eec69d138682f8`.

On that final public build, fresh hosted case `f13-5b54cd06` repeated the immediate search and settlement through the normal cashier UI. One payment settled the bill. Cashier confirmation took 590 ms. The actual paid-row DOM transition on all five peers took 803–885 ms after the upstream response. The Playwright polling assertions confirmed it later (875–1,878 ms after acknowledgement). The preceding issue of the deferred bill reached those peers in 1,127–1,223 ms after its own upstream response, a further checkout deadline miss.

| Final hosted case | Cashier / last peer | Independent outcome |
| --- | --- | --- |
| Healthy rejection, `f13-31c72b6c` | 549 ms acknowledgement / 690 ms | Five station cards showed Available, one rejected source, zero bills. |
| Withheld rejection notifications, `f13-69255884` | Last peer 4,157 ms | All five final pushes were withheld. Every observer repaired; the verified rejected session had zero bills. |
| Withheld checkout notifications and six failed reads, `f13-5003fc37` | 909 ms acknowledgement / 4,405 ms | All five final pushes were withheld. One closed source, one bill and one payment. |
| Read-only register, `f13-6da0909f` | Opened 50 and expanded to 100 | Stable first page, exact linked receipts, bill selection and canceled action dialogs verified. |

### Final deployed checkout timings

| Independent unfiltered checkout | Cashier acknowledgement | Slowest peer after upstream response | First row / exact receipt | Register RPC bytes through preview | All concurrent REST bytes through preview |
| --- | ---: | ---: | ---: | ---: | ---: |
| `f13-58af3fd5` | 947 ms | 715 ms | 174 / 406 ms | 63,090 | 63,090 |
| `f13-71d3b1ab` | 1,037 ms | 768 ms | 271 / 428 ms | 63,011 | 67,638 |
| `f13-051c2e71` | 1,190 ms | 978 ms | 207 / 545 ms | 67,700 | 72,327 |

All three closed exactly once with one bill and one payment. Changed list responses on these trials were 58,232 decoded bytes. The third cold open required one additional exact receipt read during a concurrent refresh. Against the 238,760-byte control window, the full observed first-open transfer fell by 70–74%, including concurrent bootstrap requests. Cross-clock WAL-to-last-render observations were 762 / 820 / 1,114 ms. The hosted database clock and browser clock were not calibrated against each other, so those are diagnostic observations. The final deferred checkout exceeded one second even on the conservative same-clock measurement. The qualification gate remains open for notification-delivery latency, peak traffic percentiles, and physical tills on the venue network.

Hosted linked-dues acceptance `f01-16edadd-20261201a` reconciled five closed sessions, five fully paid bills and five cash payments of ₹45 each. Final due was zero. Two checkouts included three older dues. The ten expected customer/venue receipt jobs reached the outbox (1, 1, 1, 4 and 3). For the two linked checkouts the cashier acknowledgements took 772 and 1,035 ms; the expected outbox copies were ready another 374 and 373 ms later. Physical printing was outside this run.

### Concurrent stock and production decision

Hosted run `f13-stock-diag-20261201-r3` used two different cashier accounts and four observers. The admin and receptionist submitted separate stock checkouts 79 ms apart with 430 ms of upstream overlap. Click-to-acknowledgement took 1,107 and 667 ms. The four observer delays after each acknowledgement were 672 / 1,197 / 1,217 / 1,460 ms and 1,113 / 1,637 / 1,658 / 1,900 ms. All eight rendered within two seconds; one rendered within one second. Notification-to-DOM took 535–1,334 ms, which also warrants measuring concurrent reads and browser rendering. Each checkout had one ₹7 paid cash bill, payment, stock line and sale, a closed tab, one committed mutation record, event and actor-matched audit. The two depleted synthetic SKUs were archived. All six browser contexts closed.

**Production decision: hold.** Functional staging acceptance passed for the exercised paths. The final deferred issue and the two overlapping stock sales missed the healthy one-second target. The three healthy unfiltered cash observations and one concurrent pair cannot establish p95 or p99. Physical tills, venue networking and physical paper remain unqualified. Keep the final candidate available on staging. Next, measure the interval from the committed event to its arrival on each browser and the interval from arrival to visible row during overlapping checkouts. Compare a venue-scoped wake-up sent after commit against the current delivery path, retaining an authoritative read and the missed-event repair. Rerun the same workload before resuming volume or physical checkout qualification.

## Two simultaneous cashier checkouts · 2 December

### Where the delay occurred

Three fresh control runs used staging build `16edadd`, two independent cashier accounts selling one ₹7 item each, and four unfiltered Bill Register observers. Each pair overlapped at the upstream financial endpoint. The matched traces captured both event IDs, list headers and body, and the first visible DOM row for each sale. In the explicit warm run all four screens had rendered 50 real bills and the corresponding receipt before cashiers submitted. In the cold run all four finished opening the register after submission.

| Control condition | Last observer, cashier A / B, after acknowledgement | Notification to request | List start to headers | Headers to visible |
| --- | ---: | ---: | ---: | ---: |
| Fresh control A | 831 / 675 ms | 1 ms | 179–249 ms | 6–8 ms |
| Opening the register | 428 / 803 ms | 1–2 ms | 178–218 ms | 12–47 ms |
| Register already open | 495 / 690 ms | 1–2 ms | 218–285 ms | 5–13 ms |

All three first changed list responses contained both committed bills on every observer. Notification delivery and waiting for the list response dominated these runs. In the original slower pair the first list requests took 539–1,317 ms and the last screens updated at 1,460 / 1,900 ms. Small samples from different times cannot establish a percentile or show that a regression disappeared overnight. The fresh warm control also fetched the whole inventory four times (58,351 decoded bytes) and performed four organization lookups. These requests competed with register reads. The traces establish overlap; they cannot assign every millisecond of a shared HTTP request to database execution.

### Reviewed candidate

The stock refresh uses the committed list of changed item IDs to read their complete stock and variants for the current venue. Incomplete metadata uses the existing catalog reconciliation. An older response cannot replace a newer item revision. The second change adds a private database-originated financial event ID on a venue-specific Broadcast channel. The active register reads authorized data on the first available hint and deduplicates the same event across both transports. The original event still hydrates the rest of the application. Foreground polling repairs an entirely missed event. The new trigger also has a rollback script and a 75 ms lock budget for the optional publish.

The local PostgreSQL rehearsal exercised the provider's actual sender and authorization definitions, transaction rollback, foreign and revoked membership, anonymous reads and browser publish denial. A locked sender added 76 ms in the rehearsal and the financial event persisted. On staging, migration `20261202050255` and the exact installed trigger, function and policy were independently verified. The provider's channel authorization allowed the active member to receive only at their own venue; all browser write probes were denied. The private join permission is checked using the provider's real probe row. The sender always marks the actual message private. [Supabase Broadcast](https://supabase.com/docs/guides/realtime/broadcast), [Realtime authorization](https://supabase.com/docs/guides/realtime/authorization).

Candidate `a5185ac` passed all 824 tests, TypeScript, and a six-profile local Chromium/Firefox/WebKit run. The final local test injected five failed reads, checked list display independently of receipt hydration and verified a later line-only repair; the last screen recovered in 4,868 ms.

The staging-backed six-screen gate delivered the private hint to five real browser profiles 4.129–4.131 seconds ahead of the matching ordinary operational event for checkout `f13-d51eba1e`. Its five register rows appeared 254–350 ms after the upstream financial response and 166–257 ms after the private message. This was one measured incident. A separate fixture, `f13-5387c0b9`, dropped both matching notification types on all five peers while failing post-commit reads on the writer; the correct paid bill reached each screen. One closed source, bill and payment reconciled in each case. Hosted staging Worker `241b3c92-0580-4bc1-99d8-e91bca29b82d` serves the verified candidate, with all 13 public files matching.

### Hosted paired workload

| State of four registers | Control slowest screen A / B | Candidate slowest screen A / B | Candidate conservative commit-to-visible upper bounds A / B | Inventory bytes, control → candidate |
| --- | ---: | ---: | ---: | ---: |
| Opening during submission | 428 / 803 ms | 377 / 510 ms | 518 / 644 ms | 58,271 → 4,275 |
| Already showing 50 bills and an exact receipt | 495 / 690 ms | 196 / 399 ms | 336 / 539 ms | 58,351 → 3,768 |

Both private hints were identified on each of four observers in each candidate run. For the cold candidate, one cashier's hint arrived from 1 ms before to 14 ms after the response headers. The original event for that same sale arrived 495–513 ms after headers. Cold candidate submissions overlapped by 573 ms; warm submissions overlapped by 490 ms. The scoped path eliminated the four organization lookups and reduced observed inventory traffic by 93–94%. Every individual sale had one ₹7 bill and payment, one item sale, ledger, audit, event and closed tab. The exhausted synthetic items were archived.

The table compares acknowledgement to the visible-row observer. The control recorder waited for the Playwright click and response; the candidate recorded raw response headers, so a small difference in those anchors is possible. For the upper bounds, the same host timestamps dispatch before sending the financial RPC and captures the observer after the row rendered. The canonical server measures time inside the fresh mutation function, including the event insert and before transaction commit. Subtracting that server duration from dispatch-to-observed-row conservatively bounds commit-to-visible time with allowance for timestamp rounding. This calculation assumes stable elapsed clocks and a fresh mutation. No clock-offset alignment or percentile is inferred. The four command observations form two correlated concurrent pairs, one per register condition.

The same public build also passed the immediate-search settlement test (`f13-76a8de07`). Issuing the deferred bill reached all five peer rows in 175–238 ms after the canonical response. The settlement reached the paid-row DOM in 144–214 ms, with a 362 ms cashier acknowledgement, exactly one payment and zero outstanding. All five observers received a matching private notification for each operation. Under combined fault injection (`f13-eae903ad`), four cashier reads failed and all ten matched private and ordinary terminal notifications were suppressed. The cashier acknowledged in 1,073 ms; the five peer rows recovered in 293–2,755 ms. The source, bill and payment reconciled exactly once.

### Release blocker during the hosted regression

Healthy single-sale trial `f13-25f1bb7d` returned HTTP 500 at 05:22:36 UTC (10:52:36 IST). Supabase recorded 10,886 ms at origin and PostgreSQL SQLSTATE 57014. The authenticated role has an eight-second statement timeout. Cancellation occurred while `append_activity_from_operational_event()` inserted the activity entry inside `commit_checkout_bill_v2`. The outer financial statement's elapsed time includes everything it did before reaching that insert, including the optional private publisher. The provider did not retain a phase-duration breakdown for the rolled-back transaction.

Independent reads verified the exact source remained active with zero bills, zero committed financial mutation and zero corresponding operational events. The original checkout was never submitted again. One separately identified, ordinary rejection closed the verified unbilled QA source; the postflight confirmed zero bills. During the same incident window, five list reads took 1,144–2,241 ms at origin, five receipt reads took 733–1,743 ms and the floor read took 5,240 ms. All eight installed Activity functions matched the checked-in source, and none of them uses `app_state`. Read-only checks across 24 recent checkout labels, details and summaries took 71.2 ms and 9.9 ms in total. These later checks measure helper expressions, not the cost of the historical insert. There was no logged prolonged heavyweight lock, capacity error or deadlock. The available evidence does not identify an index, lock, CPU, disk or application defect that caused the earlier pause. Financial/audit atomicity and statement limits were retained. The planned sustained cohort stopped before additional batch admissions.

Two scored ordinary checkouts (`f13-2d1a7eb0`, `f13-9551cf05`) succeeded with one bill/payment each. Their last observers rendered at 292 and 414 ms after the upstream response. The third scored attempt failed. After its state was reconciled, a fresh diagnostic fixture (`f13-baa15e69`) succeeded: checkout dispatched at 05:27:22.716 UTC, responded at 05:27:23.665 UTC, and all five screens displayed it after another 257–343 ms. The [temporary staging wait sampler](sample-staging-waits.sql) recorded four active checkout samples from 05:27:22.911–23.517 UTC, up to 669 ms into the SQL statement. None showed a reported wait event or blocking lock. Sampling every 200 ms can miss short waits. The successful diagnostic used a new financial identity and does not replace the failed trial or explain its wait. No additional overlapping checkout batches were admitted after the failure.

Final healthy rejection (`f13-5cc3a449`) freed the station on all five peers within 403–521 ms. With the final event withheld on every peer, quiet rejection `f13-81c919b3` repaired within 328–1,375 ms. Each confirmed one rejected source and zero bills. An earlier quiet-rejection harness assertion ran before the delayed frame had arrived; it stopped observing after a station card had already repaired. Its read-only postflight found a single rejection and zero bills. The observer was corrected before the fresh run. The final read-only register check (`f13-2739364d`) expanded 50 rows to 100, preserved linked receipt detail and opened/canceled the actual row action controls, with zero financial writes.

**Decision: keep production on hold.** Both measured overlapping pairs passed, and the smaller reads and faster wake reached real screens. The separate healthy checkout timeout remains unexplained at the level needed for a financial release. Timed-out and successful diagnostic results are both retained. To resume qualification, capture checkout phase timing and database waits/resource history during a recurrence, establish a remedy for the cause, then rerun bounded six-screen cohorts and qualify the venue tills. Peak p95/p99 and physical-network behavior remain unverified. No production write, payment replay or timeout increase was performed.

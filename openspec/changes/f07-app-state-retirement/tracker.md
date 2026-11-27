# F07 continuity tracker
Updated 27 November 2026. Production game hops and the zero-total test are verified. The follow-up for native synchronization alerts is recorded below.

| Step | Status | Evidence or completion condition |
|---|---|---|
| 1. Inventory and graph | Complete for 9796d7f | Review and architect findings in plan.md. Local test-artifacts/f07-code-atlas/explorer.html belongs to that revision. Refresh graph against production-matched source before implementation. |
| 2. Identify served frontend | Verified 27 Nov | production-frontend-2026-11-27.json contains public asset hash, length, 12 flags and three RPC symbols. Compare with original project's test-artifacts/evidence/u1-production-frontend-20261023.json. Source c0e0d21. |
| 3b. Rank remaining operational costs | Partial; checkout traffic and five installed bodies verified below | On production project rrdwbxvuwrbxefarxnse inspect recent existing API logs for v1/v2 checkout and adjustment counts, windows, statuses and admin/hop timeouts. Read catalog definitions and helper dependencies in a bounded read-only transaction. Save counts, fingerprints, dependency classification and retention limits. Never invoke a checkout for verification. |
| 4. Write first change specification | Superseded by hop-spec.md | Initial proposal: choose one admin command by frequency and latency, identify its callers, permissions, normalized records, compatibility consumers, idempotency and response contract. Define how old clients are fenced and how to recover after ambiguous completion. Record decision if a different operation ranks first. |
| 5. Specify floor read scope | Queued | Identify first-paint fields and required open records across business days; measure current request sizes/times. Specify lazy history/customer/report loads and invalidation. Accept when large closed history does not grow initial payload, prior-day sessions remain visible, and deferred pages retain parity. |
| 6. Implement one approved specification at a time | Hop implemented and staging-tested | Start from verified production-equivalent code, record baseline metrics, add staging comparisons for business effects, concurrent operators, duplicate and interrupted requests, and rollback. Review results before selecting the next item. |
| 7. Retire final dependencies | Queued | Trace remaining writers, metadata version consumers, recovery, subscriptions and jobs. Demonstrate zero access across normal operation and recovery in staging before archival. |

## Decisions, assumptions and evidence history
- 27 Nov: owner identified growth in shared state as the suspected cause. Measured impact remains open. Initial branch review established a full-snapshot checkout implementation.
- 27 Nov: live asset verification superseded that branch as a description of production checkout. The September closeout in the original project's openspec/changes/financial-checkout-app-state-decoupling/release-b-production-closeout-2026-09-03.md documents actual historical commits and timeout stacks. Recent usage and server drift cannot be inferred from a matching frontend hash.
- Prioritization assumes the admin snapshot writer still serves a meaningful share of traffic. Revisit after item 3. Retain F03 and abandoned U1 as separate work.

## 27 November production dashboard readback
In-app browser authenticated to breakperfect-production. Edge Logs, last 24 hours starting 26 Nov 06:40:50 UTC, checkout-name search: ten displayed successful POSTs to commit_checkout_bill_v2 and nine OPTIONS. This is an observed sample, not a count of independently reconciled bills. A separate 11:23 dashboard log burst included GETs for bills, payments, expenses, stock movements, audits and customers. Operator latency and page identity were not measured.

Production pg_proc query, read-only transaction with five-second statement timeout and rollback. Direct body-text app_state match and MD5 of CR-stripped prosrc:

| Function | Contains app_state | Body MD5 |
|---|---|---|
| commit_checkout_bill_v2 | no | ab81c5eafc90b58b8fcb4220a9fe11fe |
| commit_financial_adjustment_v2 | no | 4c59d5c7289b0a78983527c69f93ada2 |
| get_financial_mutation_result | no | e353743212d77a29200386b552f51361 |
| commit_admin_data_change | yes | bdb7a830e937eec62dc7314b51dc8476 |
| hop_session | yes | 418de681fa162b38a16c38dbc3e294e6 |

Next specification input: rank admin and hop volume and latency over a representative trading window, and trace compatibility consumers. Recent adjustment traffic and transitive helper dependencies were not established by the checkout filter or direct body check.

## Busy-window comparison · 27 November 2026
Item 3b produced a first priority decision. Resume at item 4, review [F07-01 hop specification](hop-spec.md) and trace callers against c0e0d21 before implementation. The earlier admin-first assumption is superseded for this slice.

Production SQL Editor, read-only transactions, five-second statement timeout, rollback. Source public.operational_events for org-primary, half-open 20 November 00:00 to 27 November 00:00 IST. Ranked IST calendar days and clock hours independently by COUNT(*) of all operational events. Compared event_type admin_data_committed and hop_session; duration is metadata.server_duration_ms. These event rows measure committed work, exclude failed attempts and omit network/rendering and final transaction completion. The edge-log five-day selection prompted a retention notice; attempt/error rates for the busy day are unknown.

| Window (IST) | All operational events | Admin committed | Hops committed | Recorded hop server time |
|---|---:|---:|---:|---|
| Busiest day, Sun 22 Nov | 75 | 0 | 2 | 18:19 7214.6 ms; 18:43 4868.2 ms; mean 6041.4 ms |
| Busiest hour, 22 Nov 19:00–20:00 | 21 | 0 | 0 | No samples |
| Full seven days | — | 0 | 6 | Mean 5490.0 ms; median 5185.6 ms; max 7594.6 ms |

Weekly hop times in chronological order (ms): 4391.0, 3368.7, 7214.6, 4868.2, 5502.9, 7594.6. Admin latency unmeasured. No conclusion about all admin-screen activity or which statement consumed the hop time. Frequency here means committed events per stated interval.

## 27 November staging reproduction and next decision
F07-01 step 1 executed. [Timing evidence and postflight](staging-hop-timings.md). A production-body replica on 11.96 MB of history took 5.830 s: 4.591 s constructing compatibility JSON and 0.683 s rewriting it. Independent native-scale first lock+read 2.907 ms. Second operator visibility on a separate native staging hop was 8.347 s from click, 7.132 s after HTTP response. The fixture is closed/billed and both temporary roles are inactive. First change: version the hop transaction and eliminate compatibility JSON work once stale readers/writers are fenced; measure observer event-to-render separately. Resume at the [hop interface](hop-spec.md) and the [retirement sequence](retirement-spec.md). No numerical release target is assumed.

## Game-hop implementation handoff
[Staging acceptance and rollout gates](hop-acceptance.md). Final review, build and 570 tests passed. The deployed production build still uses the legacy hop. Next F07 work is shared-staging rollout rehearsal and repeated connected measurements. Rejections remain the next business operation in the retirement specification. The refreshed local code atlas covers 14,653 nodes and 38,472 edges.

## Shared staging rollout · 27 November 2026
The staging Worker now serves 534629e. Three connected runs per build reduced median observer visibility from 8.35 s to 1.79 s. Manager continuation measured 1.29 s on both. Production cutoff requires an accounted-for device/queue inventory or a server fence. An old queued hop may show conflict after commit when its acknowledgement and realtime notification are both lost. Confirm its original event and audit before taking action. See [measurements, upgrade cases and cleanup](shared-staging-rehearsal.md).

## Production terminal preflight · 27 November 2026, 13:56 IST
A read-only fetch of the production shell and its entry returned index-BATQAFhe.js, SHA-256 fd772bd187f5ceb914db8981cdd0f50e76b6298953d1d513748b8701e78e65a5, matching the retained c0e0d21 baseline. The accessible Chrome and in-app browser inventory contained no open production floor tab. The wiki and OpenSpec search yielded no roster of lounge devices and profiles. The operational queue lives in each browser profile’s local storage. Terminal identities, loaded versions, and queue status remain unverified. Await the lounge device/profile roster and per-profile Live actions status before production activation. Preserve any pending or conflicted entries for reconciliation.

Vipin identified two production devices: one laptop and one mobile device. Which are active, which browser profiles are in use, and each profile's Live actions status are still unknown. Request the status from each existing app before refresh. No production deployment performed.

## Production activation · 27 November 2026, 14:06 IST
Vipin confirmed Live actions showed Synced on both the laptop and mobile. The database preflight found zero open sessions. Installed the reviewed migration from 534629e in a transaction on production; readback confirmed commit_game_hop body MD5 071339b64a194afca94c5547d4ae72d0, authenticated execution, anonymous execution denied, one enabled terminal-state guard and an empty new ledger. Cloudflare activated management version 618837e5-5613-4402-9c39-c831e1c4b29e at 08:36:34 UTC with 100% traffic, replacing f88a6ad7-07f9-4beb-9b0d-ac6172ffd1f8. The production build preserved the previously verified flags and enabled normalized game hops. During propagation the old shell and a transient 404 were observed; subsequent checks matched the public HTML and asset index-lBUsY1Ku.js (SHA-256 da8971ed7ccf6a0ab528754fbe409628a2f10b32bd08aa487faa6c7d6d381cfa) to the candidate. A fresh Chrome session rendered Sign In with zero page errors. The first real hop, terminal refreshes, and operator visibility in production remain to be observed. No synthetic production customer or bill was created.

## Production Chrome acceptance · 27 November 2026
Vipin authorized Test Vipin with a full discount. A signed-in Chrome operator started a Playstation session, hopped and continued on the released Playstation. A second tab in the same profile observed the original customer, station release, continuation and final release. During hop confirmation an alert and a transient unconfirmed state appeared; no retry was submitted. The operation settled as Synced and offered continuation. Checkout showed the first charge ₹0.66 and second ₹0.42, linked to the first. A 100% bill discount reduced ₹1.08 gross to ₹0. The activity feed confirmed BILL-20261127-001 issued for Rs 0.00 and inclusion of the carried session. This verifies the production workflow and same-profile observer; physical mobile latency and the cause of the transient confirmation warning remain unverified.

## Hop feedback follow-up · 27 November 2026
Vipin saw a native wait-for-sync dialog followed by a timeout before the production hop eventually completed. The automatic checkout effect called window.alert when the checkout's own hop entered the queue. A separate 20-second acknowledgement deadline could also invoke a native alert. Holding a browser alert can pause the page; the production trace did not measure how much that contributed. Removed the automatic popup, retained checkout's pending status and disabled submit guard, and routed hop validation, failure and timeout feedback into the checkout dialog. Clear stale messages on retry or a switch to billing.

Independent review covered recovery, billing mode changes and the regression harness. Build and 570 unit tests passed. The successful two-browser staging reproduction delayed dispatch by 10 seconds and held the matching post-commit audit read until the checkout timeout appeared. The observer saw release, the origin recovered after the read was released, and the customer continued and was billed. The harness asserted one hop request and zero native dialogs. Two earlier diagnostic runs hit the individual 15-second transport/read deadline before the intended overall timeout; each committed test hop was recovered and billed through the continuation UI. Production still serves the previous frontend until this follow-up is promoted.

## Production in-app feedback release and retest · 27 November 2026
Cloudflare activated frontend commit 84fb7c0 on management at 14:29:21 IST, Worker version d60c7c5f-b2b9-4300-874a-96d1d4c9feec at 100% traffic. Public HTML and index-RXony_yh.js matched the production build (entry SHA-256 fa1c8eabe4be628daf2ff16d58183b8b6b6a3f2b26ac7cec7d0a87654d2f497c). Both Chrome tabs loaded that entry. The signed-in floor initially showed Synced and zero open sessions. The operator submitted one Playstation hop for Test Vipin; no native popup appeared and Continue Customer opened without retry. The observer tab saw the release, reuse for the continuation, and final release. The checked linked session charge was ₹0.68 and the second was ₹0.15; a 100% bill discount gave zero due. Activity confirmed BILL-20261127-002 issued for Rs 0.00 and inclusion of the carried session. This was a normal response on production using two tabs on one Chrome profile. The intentionally delayed timeout case was exercised on staging.

## Next workstream · 27 November 2026
The hop and its in-app feedback follow-up complete the first of six retirement workstreams. Five remain. Opened [the rejection specification](rejection-spec.md) for workstream 2. First action is to compare the installed session rejection contract with source and measure a staging baseline, including second-operator visibility. Session rejection precedes customer-tab rejection. The specification is a draft. No rejection measurement, implementation or rollout is recorded in this step.

## Bill closing and startup · 27 November 2026
Vipin reports delay in both journeys. Measure them next, ahead of selecting another performance implementation. Production evidence identifies checkout v2 traffic and a handler without a direct app_state reference. Source shows a pending-sync guard before timing begins and an awaited post-commit refresh before receipt display. Startup reads snapshot metadata and awaits history and admin datasets. The earlier production acceptance verified correct billing, but did not isolate either journey's latency. See the operator performance priorities in retirement-spec.md. Rejection remains the next documented snapshot-writer migration.

## Active goal · Issue Bill on staging
Vipin selected bill closing ahead of the rejection migration. The [Issue Bill specification](issue-bill-spec.md) records the server contract, two scoped frontend changes, local paired timings and staging acceptance criteria. An independent architect checked the draft's write set, financial-result handling and the SQL event's inventory contract. Production promotion is outside this goal.

Reviewed candidate 3b099ad passed architecture validation, independent release review and all 575 unit tests (61 files). The tests include payment/stock expectations, full-clone patch equivalence, stable mutation-ID reconciliation after loss of acknowledgement, and game-only realtime filtering. The separate staging baseline confirmed catalog reads on both terminals for a game-only bill. Candidate deployment, observation and durable reconciliation are tracked separately from unit coverage.

The isolated release build caught a missing timestamp in a test fixture. Commit efc3995 fixes the fixture and passed build, 575 tests and independent re-review. The shared staging Worker serves that frontend. In the matched ₹0 and ₹36 UPI checkouts, catalog requests fell from four across two terminals to zero. Before and after the four checkouts the compatibility snapshot stayed at version 767 with the same digest. No tested checkout submitted twice. One run per amount and version, with variable server time, is insufficient to attribute the end-to-end latency difference. The next bill-closing measurement should isolate the post-commit read and independent-terminal event processing under a representative load before any further change to receipt timing.

**Goal complete through staging.** [Deployment and acceptance](issue-bill-staging.md) and [paired observations](issue-bill-staging-observations.json) record four matched ordinary session checkouts plus previous-dues coverage. Final guarded run 1127d passed and reconciled bills 025/026, cash and UPI, and the expected ₹10 outstanding. Independent Receptionist visibility was verified in the ordinary sessions. Zero sessions or tabs remained open. Two expected synthetic ₹10 balances remain in staging from the two separate previous-dues fixtures. Temporary QA roles were deactivated.

## Issue Bill production release · 27 November 2026
Vipin approved deploying efc3995 and running a fully discounted Test Vipin checkout. At 14:50:59 IST Cloudflare placed production Worker management version b7147b67-6c5d-4e2b-b763-f40a218b1040 at 100%. Previous version d60c7c5f-b2b9-4300-874a-96d1d4c9feec was verified before release. The prior production rebuild matched the live HTML and entry bytes. The new served HTML and index-BsSs3Ldh.js matched the isolated production candidate (entry SHA-256 4f7e9eda3e77496595a3e6563b6706408ef62899708761f4108bef2b2a4ad43a). Frontend assets only.

The Chrome operator opened one Playstation session for Test Vipin. A second tab on the same profile saw it running. The checkout line showed ₹0.74, the operator applied a 100% bill discount, verified zero total and submitted Issue Bill once. At 14:52:32 IST production activity recorded BILL-20261127-003 for Rs 0.00, and Chrome opened the receipt with the matching number. The observer saw the station return to Available with Start enabled. This verifies the live workflow on one profile. Mobile propagation and typical latency were not measured.

## Startup goal · 27 November 2026

Vipin approved investigation, implementation, architecture and independent code review, and shared staging acceptance. The [startup specification](startup-spec.md) records the baseline and why the complete directory and operator snapshot still gate the floor. Staging baseline showed four sequential customer pages and a catalog/combos/live waterfall. Reviewed candidate 45babd6 reduces paging, overlaps independent reads, removes unused report work and avoids inventory-report computation on the floor. Independent reviews approved the candidate, 579 unit tests passed and the build succeeded.

[Independent staging parity](startup-parity.md) verified complete equality, including order and fields, for a snapshot with 1,529 customers and one open session. The old and new readers issued 45 and 40 table GETs respectively. The operational and financial consumers continue to receive a complete snapshot.

**Startup goal completed through staging.** [Deployment and end-to-end acceptance](startup-staging.md) and [matched observations](startup-staging-observations.json) confirm a byte-matched 45babd6 at 100% of shared staging. Sign-in, cold restore and warm reload medians improved from 3.847 to 3.353 s, 3.121 to 2.689 s and 2.913 to 1.876 s respectively (three trials per version per journey). Customer directory GETs fell from four to two with all 1,529 IDs verified. Reports and previous-dues bill matched, and a separately signed-in terminal recovered a missed 26-hour-old session and could manage it after reload. [Failure injection](startup-spec.md#failed-directory-read-on-the-deployed-candidate) confirmed no partial floor and successful retry. Both test sessions closed once for zero due and temporary QA roles were deactivated. Production remains on the Issue Bill release.

## Startup production rollout · 27 November 2026
At 15:14:45 IST Cloudflare assigned 100% of management production traffic to frontend 45babd6, Worker a5920a33-df20-4047-a58b-94d92bfe0b68. Previous Worker b7147b67-6c5d-4e2b-b763-f40a218b1040 was checked at 100% before deployment. The isolated previous build matched the live HTML and entry before promotion. After promotion the served HTML and index-Cvf0rXru.js matched the candidate byte-for-byte (entry SHA-256 2d72409843a24ff9819948df9e128c5702c8b3c55f676bfbc9427dfd5804ce27).

Three serial signed-in desktop Chrome reloads on the same terminal took 6347, 4875 and 4567 ms before, and 4500, 3190 and 3258 ms after. Wall-clock measurement includes browser integration overhead, from reload request until Live Sessions was visible and the first station control verified enabled. Synced was verified on every load. The median improved from 4.875 to 3.258 seconds (33%). One station was running, six were available, and Bill Register showed the existing Test Vipin bill BILL-20261127-003 as issued at ₹0.00. These checks made no business writes. Credential sign-in is measured separately.

Fresh production sign-in completed on the deployed startup release. One in-app browser trial measured 7,189 ms from immediately before clicking Sign In with credentials already filled until Live Sessions and Synced were visible and the first Start or Manage control was confirmed enabled. This includes authentication, floor loading and browser automation overhead. There is no matched fresh-login production baseline. The earlier 4,875 → 3,258 ms medians are signed-in Chrome reloads.

## Session rejection · 27 November 2026

Active staging qualification. Production served the same startup release entry (SHA-256 `2d72409843a24ff9819948df9e128c5702c8b3c55f676bfbc9427dfd5804ce27`). Its client maps session rejection to `reject_session`. The earlier inventory recorded a direct snapshot dependency. A fresh anonymous API-schema GET returned HTTP 401 and did not establish the installed function definition or grants.

Three serial shared-staging Manager/Receptionist trials against the legacy handler advanced snapshot version 767 → 770. Median click to HTTP acknowledgement was 776 ms, recorded RPC time 538.902 ms, submitting operator Available 815 ms and observing operator Available 8,352 ms. Those RPC timings include multiple phases. Separate SQL lock/rewrite timing and the comparable candidate trials are pending.

The candidate uses `commit_session_rejection` with the original session revision, reason, audit ID and durable mutation ID. The server closes the normalized session and its open pause, releases continuation links and records an audit and event atomically. Physical stock and sale lines stay intact. Review fixed mixed-version command ID reuse and the operator message after ambiguous acknowledgement. The legacy queue entry retains its route. Candidate runs behind `VITE_BACKEND_NORMALIZED_SESSION_REJECTION`.

Production build passed and 582 unit tests passed with Node's experimental Web Storage disabled. An isolated PostgreSQL 17.12 proof using the real checkout function passed rejection-versus-rejection and rejection-versus-checkout lock contention, pause/continuation handling, replay, stale writes and rollback with the snapshot unavailable. Shared staging candidate acceptance and production promotion remain open. The owner is provisioning staging SQL access. [Specification](rejection-spec.md) · [Database proof](../../../scripts/verify-f07-session-rejection-local.mjs)

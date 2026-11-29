# Recurring expense templates on staging

## Measurement and database qualification

The [matched browser baseline](template-staging-baseline.json) and [rollback-only SQL timing probe](template-baseline-timing.sql) cover Create, Edit and January backfill before migration. The two terminals used independent administrator accounts. One viewed the current full month and the other viewed January 1–15. All three operations rewrote the primary snapshot. The [tracker](tracker.md) records the timing and report deltas.

Independent code and architecture reviewers cleared the SQL at 6affc95. Historical rows can carry report values in raw fields that differ from their typed columns. The first revision could reject a later activation change on one of these rows. The correction preserves the displayed amount and activation value through historical backfill and a subsequent legacy toggle. Both PostgreSQL 17.12 legacy admin variants passed, including real blocked competitors, identity checks, replay after deletion, and target writes with the snapshot table unavailable.

Shared staging PostgreSQL 17.11 installed migration f07_recurring_expense_templates, SHA-256 19f99d522f5e04752dd750b5cd409754e5646bbfc4b5211398bbc94eef153c0c. Command body MD5 was 2c285d977fa9784717f7d7474019c799. Authenticated callers could execute the RPC, anonymous callers could not, and authenticated callers had no direct write access to the two template tables. The [historical adoption rehearsal](template-historical-rehearsal.sql) preserved the null creator, import metadata, a monthly override and a skipped month. It replayed both receipts with the snapshot still at v814, and a separate read found zero rehearsal templates. The post-baseline primary digest was 6a3e239f1d5cf7a520cbc6ae04120335.

## Reviewed build and two-operator measurements

Independent code and architecture reviewers approved frontend d26cf45 and SQL 6affc95. Review corrections cover out-of-order receipt and realtime reads, a delayed unrelated admin response, a failed local queue write, and a January choice surviving reload or a change of year. The full suite passed all 651 tests in 71 files. The architecture reviewer also independently ran 51 recovery and synchronization tests. TypeScript and the enabled and writer-off builds passed.

Staging Worker d2cd1f24-afc5-446c-900b-5241008e036a received 100% of traffic. Its public HTML and entry bundle matched the reviewed build byte for byte. Enabled entry index-DqdUkq0a.js SHA-256 9f92ca042897606f41fec4a86aba8c498d474325fc8c1680d0cb6606761a29dc. Compatible writer-off entry index-DOLiP6Si.js SHA-256 e435e89374371cd07933dd8e6e3f2f51f36a33f7fbe633b6f4d8f7166db2dae4.

| Operation | Legacy server | Candidate server | Legacy click → HTTP | Candidate click → HTTP | Legacy observer totals | Candidate observer totals |
|---|---:|---:|---:|---:|---:|---:|
| Create | 1,159 ms | 142 ms | 1,506 ms | 358 ms | 17,940 ms | 1,892 ms |
| Edit | 692 ms | 139 ms | 928 ms | 366 ms | 10,911 ms | 1,887 ms |
| January backfill | 667 ms | 672 ms | 1,103 ms | 1,686 ms | 10,608 ms | 6,906 ms |

These are single browser observations per operation per build. The candidate submitting terminal showed matching totals after 892 ms for Create, 884 ms for Edit and 7,907 ms for backfill. The candidate also exercised a separate legacy monthly override immediately before backfill. Its server and submitting-terminal backfill measurements did not improve in this pair. Each target command preserved the shared snapshot version. The separate override and cleanup advanced it once each.

Both operators saw the correct monthly expense and normalized profit deltas, with actual one-time expenses, payment splits and other displayed indicators preserved. November showed ₹310 then ₹620. January 1–15 showed ₹0, ₹150 and ₹300. After Edit, December 31 of the preceding year through January 15 showed a ₹300 increase, and full December used the peer's ₹777 override. Cleanup returned both original reports.

## Two-operator browser results

Staging Worker `d2cd1f24-afc5-446c-900b-5241008e036a` served candidate JavaScript SHA-256 `9f92ca042897606f41fec4a86aba8c498d474325fc8c1680d0cb6606761a29dc`. Two signed-in administrators used separate browser contexts. Each timing below is one observation in milliseconds. HTTP time starts at click and ends when the harness reads the JSON response. Report time ends when the expected row and all report KPIs match.

| Operation | Baseline server | Candidate server | Baseline HTTP | Candidate HTTP | Baseline actor report | Candidate actor report | Baseline observer report | Candidate observer report |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Create | 1,159 | 142 | 1,506 | 358 | 15,935 | 892 | 17,940 | 1,892 |
| January backfill | 667 | 672 | 1,103 | 1,686 | 5,981 | 7,907 | 10,608 | 6,906 |
| Edit | 692 | 139 | 928 | 366 | 3,889 | 884 | 10,911 | 1,887 |

Each legacy operation advanced the snapshot version once. Each candidate operation left it constant. Backfill followed the observer's separate December override write on the candidate. Backfill's HTTP and initiating report times were higher in this pair. The sample does not establish a latency distribution.

The creator viewed all of November 2026. The observer viewed January 1–15. Creating a ₹310 monthly template in November moved their recurring expense totals by ₹310 and ₹0 respectively. Extending it to January changed those deltas to ₹310 and ₹150. Editing it to ₹620 changed them to ₹620 and ₹300. Normalized profit moved by the opposite amount on both terminals. All remaining displayed KPIs and the cash/UPI/unknown one-time expense split agreed with their starting values. December 31, 2025 through January 15, 2026 included exactly ₹300, and full December 2026 retained the ₹777 override set by the other administrator before backfill. Its complete stored row remained identical through Edit.

For each command the browser deliberately discarded the original success response. The operator reloaded, retried the same persisted command and saw the queue drain. One trial used the hosted candidate. Another served the writer-disabled bundle only inside the retrying browser, with SHA-256 `e435e89374371cd07933dd8e6e3f2f51f36a33f7fbe633b6f4d8f7166db2dae4`. All six retries returned the original canonical receipt with the replay flag set. The separate Keep case retained November as its start after reload, left January totals unchanged, and produced only its Create event.

[Hosted trial records, retry receipts and cleanup](template-staging-observations.json)

Each of the three commands was committed on staging before its first response was deliberately dropped. After reload, Live actions retried the same stored envelope and the server returned the original event, audit and revision with the replay flag set. Both the enabled build and a controlled writer-off browser profile passed for all three commands. The observer used January 1–15 and the submitting terminal used Today during retry trials. The two compatible builds shared the existing command queue.

A separate test selected Keep and reloaded. The template retained its November start and the original revision, January totals stayed at baseline, and the only template event was Create. Hosted reconciliation found ten committed target commands, ten corresponding events and ten corresponding audits. It found zero run-owned templates or overrides. The ten historical template rows, zero original overrides and 23 one-off expenses matched their original full-row digests. Bill and payment counts stayed at 2,514 and 2,416. The snapshot moved from v814 to v819 across the four candidate trials, exactly one legacy override and four legacy cleanup deletions. The final primary digest was 13f367e62bfe8a62367d1c3e6a7e94a8.

The first Keep trial passed its business assertions. During its subsequent legacy Delete cleanup, the January observer still displayed the deleted template at the 65-second timeout. The initiating terminal removed it and returned to its financial baseline, and a direct query confirmed removal. Two fresh signed-in report sessions also confirmed the row was absent. The trial is retained as failed on that cleanup observation. Template deletion still uses the legacy administration RPC.

## Mixed-writer observation after Keep

On the initial candidate, Keep and reload met their assertions. The subsequent generic Delete committed and restored the submitting report, but one already-open peer still displayed the row at the 65-second limit. New browser sessions confirmed its absence. A fresh Keep test also passed, including peer deletion, at v820. The original failed check is retained. The database event contained the deleted template ID, audit ID and a full-refresh marker. Browser-side delivery was uninstrumented in that first trial, so its exact cause is unknown.

Both independent reviewers approved correction 4bbac64 against unchanged server 6affc95. An eligible legacy admin event for the next consecutive snapshot version now reads the specific template, override and audit rows in its venue. Missing versions, unexpected keys, malformed events and mixed changes use the full refresh. A second failed targeted read also requests immediate full recovery. The 71-file suite passed all 654 tests, including ordering and read failures. Staging deployed Worker bb906550-7e1f-46ed-a517-3f4e4a233ec5 at 100%. Its public entry index-DNnZoUsQ.js matched SHA-256 132efe4e3d86ab6dd5f77909fdc5383a552a0146868d6e744481031927d66e96. Writer-off entry index-C91QKbi4.js matched SHA-256 815e3f812af0949f0abdf635a0140cd28dbeea09e7d2cbf32404c1834835d733.

## Corrected build, instrumented two-operator run

| Operation | RPC server | Click → HTTP | Actor totals | Observer event arrival | Observer totals | Primary version |
|---|---:|---:|---:|---:|---:|---:|
| Create | 357 ms | 648 ms | 893 ms | 1,402 ms | 2,895 ms | 820 → 820 |
| Edit | 189 ms | 457 ms | 890 ms | 851 ms | 1,896 ms | 821 → 821 |
| January backfill | 82 ms | 265 ms | 888 ms | 7,103 ms | 9,920 ms | 821 → 821 |

The separate peer override advanced the snapshot to v821. Cleanup advanced it to v822 and both reports returned to baseline. Full November, January 1–15, the range crossing January 1 and the December override agreed with their expected deltas. In this run the observer received the backfill WebSocket event 7.10 seconds after the click, despite the submitting browser receiving HTTP confirmation in 265 ms. The timings are individual staging observations.

In the corrected writer-off replay trial all three target commands recovered successfully with their original receipts. Its final legacy Delete committed, but the observer still displayed the fixture at 65 seconds. Both instrumented browsers had received the target events and neither received the subsequent deletion event in that window. The observer made no follow-up recurring-table read. This case demonstrated a silent missed event independent of the targeted-read retry path. A separate report-visible reconciliation is required before declaring final staging qualification.

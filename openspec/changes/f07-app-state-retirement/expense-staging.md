# One-off expense staging qualification

## Baseline on 29 November 2026

Two independently signed-in administrators used Analytics on shared staging project `tkbdyzxwwbhkpztgjjxh`. Worker `81aa878f-f593-40f8-8ba3-831046c4e448` served the verified App-Combo acknowledgement bundle `index-7LDM61vQ.js` (SHA-256 `c7e2938832f6d0374ba4a2cbdb17b56b5756e91e8827583513a3f72b81350005`). Each browser kept Analytics open on Today. The submitting administrator created one run-labelled ₹23 expense (₹11 cash and ₹12 UPI), then deleted the same row. Each command reached the generic admin RPC exactly once. The first harness invocation stopped at the report period selector before any expense command. The second invocation produced the figures below.

| Action | RPC server | Click to HTTP result | Actor row / totals | Observer row / totals | Primary version |
|---|---:|---:|---:|---:|---:|
| Add | 705.040 ms | 977 ms | 1,804 / 1,806 ms | 9,355 / 9,356 ms | 808 → 809 |
| Delete | 792.297 ms | 1,040 ms | 1,824 / 8,506 ms | 12,405 / 12,406 ms | 809 → 810 |

Each row is one controlled observation. Click timing began immediately before Playwright submitted the control, and includes browser scheduling. The HTTP result was measured at receipt parse in the request guard. Both operators saw One-Time Expenses move from ₹0 to ₹23 to ₹0 and Net Earnings move from ₹0 to −₹23 to ₹0, with the correct cash and UPI splits. Normalized monthly expenses remained ₹2,500 and normalized net profit remained −₹2,500. The run-owned expense was deleted. The post-baseline staging primary was v810, MD5 `a8456b14b88bc707f55ba57f40c503ae`, with 2,514 bills, 2,416 payments, prior expense-row digest `649204a8b1e0b5eabe4958f35a14421b`, recurring template digest `947ceaf0b7effa2b372849124600bd6b` and no overrides. See [raw observations](expense-staging-observations.json).

## First candidate trials

On Worker `07df3ec2-e179-485d-a1c4-a26c586fe668`, first split trial c1 committed one Add and Delete (165.941 / 76.974 ms server) and denied a receptionist both actions. After Add the actor and observer saw correct report totals in 1,295 and 1,799 ms. During Delete the report section was temporarily replaced by the loading view, and the staging DOM sampler threw before collecting final totals. Hosted SQL logs during this window also recorded a concurrent analytics summary refresh unique-key error. Trial c2 timed out waiting for both reports to open before any expense command. Trial c3's read gate interpreted a transient generic pre-load placeholder as an error. Trial c4 reached both full reports and was explicitly stopped during the read-only receptionist sign-in while the summary fix was under review. Trials c2–c4 made no expense submissions.

The corrected sampler waits for mounted Expenses content before recording deletion visibility, records complete report totals, allows the initial read to finish before interpreting generic text, and records failed report endpoint statuses. A separate hosted read after c4 found zero fixture expenses, two candidate receipts/events/audits, zero receipt/event/audit for both receptionist refusals, unchanged pre-existing expense and template digests, no overrides, 2,514 bills, 2,416 payments and primary v810 with the post-baseline digest. The test roles were kept active for qualification on the corrected build.

## Corrected candidate on shared staging

Worker `d3f6d5bb-7b92-42fb-829f-7cfdb103e395` served the independently reviewed `index-B5sIl2A-.js` (SHA-256 `54fd4878ba968a05feecd3c9cd1110985340244542028a2167d2d8733adb2e3d`) with the corrected summary refresh SQL. The two browser profiles remained independently signed in. Each case used a distinct tagged ₹23 expense.

| Matched split payment | RPC server | Click to HTTP result | Actor totals | Observer totals | Primary version |
|---|---:|---:|---:|---:|---:|
| Add, previous build | 705.040 ms | 977 ms | 1,806 ms | 9,356 ms | 808 → 809 |
| Add, corrected build | 126.435 ms | 317 ms | 788 ms | 1,795 ms | 810 → 810 |
| Delete, previous build | 792.297 ms | 1,040 ms | 8,506 ms | 12,406 ms | 809 → 810 |
| Delete, corrected build | 51.581 ms | 250 ms | 605 ms | 1,230 ms | 810 → 810 |

These are single, matched staging trials with the same ₹11 cash / ₹12 UPI split. Timings vary between trials. For example, the Add used to seed the competing Delete took 1,227.602 ms server-side. No production percentile or speed guarantee is inferred.

- Cash-only and UPI-only each added and removed exactly ₹23 in the selected channel on both terminals. The split moved the same total into the two expected channels. One-Time Expenses and Net Earnings reversed on Delete, while gross revenue, bills, recurring monthly costs and normalized net profit retained their prior values.
- A receptionist independently attempted Add and Delete against the run-owned fixture. Both returned the role error. Their audit IDs and mutation events were absent.
- Both admins clicked Delete on the same displayed revision. The harness held the observer's request before forwarding it, let the actor commit, then released the competing request to the real server. The server refused it with HTTP 400 and `expense_changed`. The second admin cleared the resulting conflict. Both report views returned to the initial totals, with one successful deletion.
- For lost responses, the harness first verified the real committed receipt, then aborted browser delivery. The queue stored one failed action. Each submitting terminal reloaded and selected Live actions → Retry. The endpoint received the identical envelope and returned the original stored receipt with `idempotent: true`. Both queues emptied, with one Add and one Delete in the database.

The recovery sequence passed separately on the live candidate and on a controlled writer-off browser profile. For the latter, the exact compatibility bundle `index-C4KBk72u.js` (SHA-256 `044e04e829163b8dbf3e2f4a711cc67e4d9ee505730936d5d117872da416f5c8`) loaded only in the submitting profile. It recovered each already-pinned command. The main staging deployment retained 100% traffic and both terminals reopened the corrected Analytics report. All six final cases passed without a report read retry.

Final hosted SQL reconciliation counted 14 committed expense receipts, 14 matching events and 14 matching audits across the two commands from the first candidate and the 12 commands from the final six cases. The two trials' four receptionist refusals and the losing Delete left zero receipts, events or audits. Zero run-labelled expenses remained. Historical expense and recurring-template digests, zero override count, 2,514 bills, 2,416 payments and primary v810 / MD5 `a8456b14b88bc707f55ba57f40c503ae` matched the post-baseline measurements. Both temporary staff profiles and organization memberships were inactive, and the temporary credentials file was removed. [Trial-level receipts and report totals](expense-staging-observations.json)

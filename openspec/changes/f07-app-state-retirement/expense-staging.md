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

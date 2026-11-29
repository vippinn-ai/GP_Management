# One-off expense staging qualification

## Baseline on 29 November 2026

Two independently signed-in administrators used Analytics on shared staging project `tkbdyzxwwbhkpztgjjxh`. Worker `81aa878f-f593-40f8-8ba3-831046c4e448` served the verified App-Combo acknowledgement bundle `index-7LDM61vQ.js` (SHA-256 `c7e2938832f6d0374ba4a2cbdb17b56b5756e91e8827583513a3f72b81350005`). Each browser kept Analytics open on Today. The submitting administrator created one run-labelled ₹23 expense (₹11 cash and ₹12 UPI), then deleted the same row. Each command reached the generic admin RPC exactly once. The first harness invocation stopped at the report period selector before any expense command. The second invocation produced the figures below.

| Action | RPC server | Click to HTTP result | Actor row / totals | Observer row / totals | Primary version |
|---|---:|---:|---:|---:|---:|
| Add | 705.040 ms | 977 ms | 1,804 / 1,806 ms | 9,355 / 9,356 ms | 808 → 809 |
| Delete | 792.297 ms | 1,040 ms | 1,824 / 8,506 ms | 12,405 / 12,406 ms | 809 → 810 |

Each row is one controlled observation. Click timing began immediately before Playwright submitted the control, and includes browser scheduling. The HTTP result was measured at receipt parse in the request guard. Both operators saw One-Time Expenses move from ₹0 to ₹23 to ₹0 and Net Earnings move from ₹0 to −₹23 to ₹0, with the correct cash and UPI splits. Normalized monthly expenses remained ₹2,500 and normalized net profit remained −₹2,500. The run-owned expense was deleted. The post-baseline staging primary was v810, MD5 `a8456b14b88bc707f55ba57f40c503ae`, with 2,514 bills, 2,416 payments, prior expense-row digest `649204a8b1e0b5eabe4958f35a14421b`, recurring template digest `947ceaf0b7effa2b372849124600bd6b` and no overrides. See [raw observations](expense-staging-observations.json).

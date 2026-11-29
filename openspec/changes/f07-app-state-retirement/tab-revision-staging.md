# Apply Combo and immediate Reject Tab in staging

## Baseline on 29 November 2026

Two administrators signed in to staging project `tkbdyzxwwbhkpztgjjxh` on Worker `f84ebb7d-90f9-4039-8a8e-5901f6826690`, JavaScript SHA-256 `e2a4a1b05862ef384c0a28063ea58ac76afcad1c9a4abfff067be9fc9197893d`. The actor opened a run-owned tab, applied its ₹25 combo, and clicked Reject while the Apply response was held. The harness held incoming Realtime change messages on the actor's connection to isolate what the submitting client learned from its own response. The second operator retained normal delivery.

The pre-response Reject click showed the pending-sync alert. Apply subsequently reported Synced at 1,599 ms. Both operators saw ₹25. The actor then confirmed Reject without refreshing. Supabase returned HTTP 400 and `customer_tab_changed` in 364 ms.

| Tab revision evidence | UTC timestamp |
|---|---|
| Tab opened and Reject's expected revision | 07:57:40.049385 |
| Committed Apply and actual tab revision | 07:58:51.673118 |
| Before/after in the Apply response | Both absent |

One application and one zero-priced included line remained on the open tab. No other operator changed its contents. The initial harness attempt timed out on the already-selected tab chip before Apply. A second attempt reused that exact empty tab after checking the opening event. During the subsequent cleanup on the same browser the request guard blocked a revision that differed from the reviewed current row. That attempt did not record the proposed token and is retained as a failed run. In a fresh signed-in browser, the other administrator reviewed the ₹25 contents and rejected the tab with the exact current revision. Both historical rows were unchanged, there was no bill, and the run-owned SKU retained two physical units with no stock movements. The primary snapshot stayed at v808. [Trial captures and cleanup receipt](tab-revision-staging-observations.json)

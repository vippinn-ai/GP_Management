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

## Candidate on shared staging

Worker `81aa878f-f593-40f8-8ba3-831046c4e448` served JavaScript SHA-256 `c7e2938832f6d0374ba4a2cbdb17b56b5756e91e8827583513a3f72b81350005`. Each case used two separately signed-in administrators, a fresh tab and the same ₹25 combo. The actor's incoming Realtime change messages were held to make delivery order deterministic. The other terminal received its updates normally.

| Case | Local total visible | Observer total visible | First Reject | Applications preserved | Outcome |
|---|---:|---:|---:|---:|---|
| Single Apply | 183 ms | 1,793 ms | 330 ms | 1 | Closed without refresh |
| Same operator applied twice | 799 ms | 2,390 ms | 466 ms | 2 | Closed without refresh |
| Lost Apply response and retry | 179 ms | 1,381 ms | 327 ms | 1 | Closed without refresh |
| Peer applied after actor | 841 ms | 2,413 ms | 339 ms | 2 | Closed after review in 392 ms |
| Peer applied before actor | 183 ms | 1,873 ms | Client required review | 2 | Closed after review in 542 ms |

UI intervals start immediately before the actor’s first Apply preflight and end at the visible total. In peer-before, the actor saw ₹25 from their own Apply while the observer saw both applications at ₹50. The peer-before client showed its review alert before sending an HTTP request. HTTP time includes the browser guard’s read of the tab revision. Each row is one controlled run.

Reject was clicked once before delivery of each actor’s first successful Apply response. It showed the pending-sync alert and submitted no rejection. The lost-response case recovered the identical original mutation through Live actions. Replay retained the original actor, application, changed row IDs, event and revision pair; the queue emptied. No duplicate charge was present.

When the peer wrote after the actor, the server refused stale Reject. When the peer wrote first, the subsequent Apply receipt exposed a newer base revision than the actor had seen. The client required review before sending Reject. A deliberate review of the full ₹50 tab preceded the successful close. Each closed tab preserved the original applications and zero-priced included lines and had no bill. The shared test inventory retained two units and zero stock movements until fixture cleanup. [Exact commands, revisions, actor IDs and events](tab-revision-staging-observations.json)

## Fixture reconciliation

A separate staging query found six rejected, unbilled test tabs across the baseline and candidate, nine applications and nine corresponding one-unit, zero-priced lines, zero bills and zero linked payments. The dedicated combo and inventory item were archived. The single two-unit cleanup adjustment returned stock to zero. Both disposable staff profiles and their venue memberships were inactive, and their private credential file was removed. The primary snapshot remained at v808.

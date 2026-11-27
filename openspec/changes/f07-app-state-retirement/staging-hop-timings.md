# F07-01 staging measurements · 27 November 2026

Staging Worker entry index-DLA4hvSl.js, project tkbdyzxwwbhkpztgjjxh. Initial version 760, stored column 521896 bytes, logical JSON 4927937 bytes, no open sessions or tabs. The installed hop body hashes to 4bcd4f61e087040d484b654e2f02b4ef. The production body hashes to 418de681fa162b38a16c38dbc3e294e6 (Git a7b576c2); staging additionally preserves the locked session start time. Production was used for read-only dependency discovery only.

## Database experiment

A rollback-only transaction created a temporary hop function. It reversed the staging timing-preservation difference, asserted the production MD5 before instrumentation, and placed clock_timestamp boundaries around the existing SELECT FOR UPDATE, JSON patch construction and UPDATE. A unique synthetic running session was closed with a synthetic audit. Timings below are milliseconds up to the original function's server-duration marker, before event insertion and commit. SQL Editor staging query ID 0a2c7d0e-3d67-459e-9ab3-3d7473ab0352. Results transcribed from returned rows.

| Case | Logical bytes | Locking SELECT elapsed | Build patch | Rewrite row | Server total |
|---|---:|---:|---:|---:|---:|
| Current staging, first baseline | 4,927,937 | 0.423 | 170.449 | 116.965 | 950.778 |
| Synthetic padding stress | 14,041,268 | 0.152 | 4,120.761 | 2,460.849 | 6,691.520 |
| Current staging, second baseline | 4,927,937 | 0.481 | 256.116 | 113.347 | 883.260 |
| Expanded historical collections | 11,961,441 | 1.430 | 4,590.690 | 682.713 | 5,829.993 |
| Current staging, first acquisition without fixture pre-lock | 4,929,091 | 2.907 | 243.393 | 119.135 | 757.393 |

Expanded history repeats staging records with synthetic IDs for older bills, payments, sessions, tabs, audits, items, movements, customers and pauses. It uses the September historical count targets, not a copy of today's production data. Padding is a separate stress case. The first four fixtures set the input JSON before calling the hop, so that transaction already owned the row lock. Their lock wait for another owner was zero by construction. The independent first-acquisition sample left the row untouched before the call; 2.907 ms includes reading and locking, and is an upper bound on blocking in that sample. The browser-side sampling attempt saw no matching active backend, so it supplies no live lock-wait estimate. No deliberately blocked queue or production contention distribution was measured.

## Two authenticated operators

Unique manager/receptionist roles, separate Chrome contexts, existing staging UI and installed RPC. Both saw the same occupied test station before submission. The original preparation attempt timed out in an optional start-time edit before submitting a hop. The resumed run required the exact previously created fixture and submitted one hop. Browser clock was a single runner's monotonic clock; times below are elapsed from just before the confirmation click was dispatched. Locator visibility times include harness detection delay.

| Milestone | Elapsed ms |
|---|---:|
| Hop request issued | 71.805 |
| HTTP 200 response headers | 1,215.144 |
| Manager's continuation dialog visible | 1,287.662 |
| Receptionist's occupied station shows Available | 8,346.975 |

Returned server duration 923.504 ms. Observer visibility followed HTTP response by 7,131.831 ms. The test did not split that gap into realtime delivery, reads, state merge and render. This was one browser hop at native staging scale; the larger-scale SQL experiments rolled back and generated no visible events.

The QA continuation was billed through the UI. Postflight returned zero open sessions/tabs, one closed QA session, one QA bill, zero rollback-probe sessions and zero active temporary roles. Both generated roles were deactivated and the credential file removed. QA historical bill and event records were retained.

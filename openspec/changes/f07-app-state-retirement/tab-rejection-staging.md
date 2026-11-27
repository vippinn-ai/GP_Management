# F07 customer-tab rejection staging evidence

## Baseline on 27 November 2026

The verified staging Worker served `index-ChcDIbir.js` from the session-rejection release. A Manager opened a uniquely named consumables tab and reserved one base unit of COCONUT WATER. Both Manager and Receptionist were independently signed in and saw the exact tab with one item. Timing starts immediately before the Reject Tab click. The UI endpoint is the disappearance of the named open tab from the consumables panel's open-tab list. These totals include browser detection time. The server marker precedes event insertion and final commit.

| Legacy trial | Click to HTTP headers (ms) | Server (ms) | Manager (ms) | Receptionist (ms) | Snapshot version |
|---|---:|---:|---:|---:|---|
| a1 | 709 | 472.033 | 802 | 7,345 | 770 → 771 |
| a2 | 624 | 382.754 | 790 | 9,367 | 771 → 772 |
| a3 | 590 | 369.470 | 794 | 3,313 | 772 → 773 |
| Median | 624 | 382.754 | 794 | 7,345 | |

All three UI submissions called the legacy `reject_customer_tab` exactly once, closed the tab with the specified reason, retained its inventory line and quantity, and created a single rejection event and audit. The closed tab had no linked bill and was absent from the observer's open-tab list after reload. Physical stock stayed at five units and the item's movement count stayed at eleven. Initial a1 preparation timed out during a click after opening the fixture. A staging query established the exact fixture was open with zero lines. The harness resumed that one tab by ID and name and submitted one rejection.

## Snapshot timing

The [rollback-only SQL probe](tab-rejection-baseline-timing.sql) verified staging using the exact a1 tab, actor and legacy normalized function body fingerprint. It ran a temporary instrumented copy of that body on a synthetic tab row without pre-locking the snapshot. The locking SELECT includes row lookup and lock acquisition. Its elapsed time bounds wait for another transaction from above.

| Trial | Locking SELECT (ms) | Construct patch (ms) | Snapshot UPDATE (ms) | Server total (ms) |
|---|---:|---:|---:|---:|
| 1 | 0.435 | 227.127 | 115.716 | 574.542 |
| 2 | 0.312 | 184.255 | 123.218 | 327.656 |
| 3 | 0.341 | 141.969 | 139.331 | 304.032 |
| Median | 0.341 | 184.255 | 123.218 | 327.656 |

All three transactions rolled back. Snapshot version 773 and MD5 `8570c24fca488fe668f25f1cec5b99be` matched before and after. There were zero retained probe tabs, zero open tabs and zero open sessions. The production environment received no writes from these tests.

[Per-trial observations](tab-rejection-staging-observations.json)

## Candidate and interrupted response

The independently verified staging candidate served `index-Dwk3lBcc.js`, SHA-256 `8e63ea8f6a8ed8f9eef1edf3307454aaacc88980c12557470343dd11fcf0176c`. Three serial trials used the same pair of staging operators, fixture procedure and click-to-removal endpoints as the baseline. Each sent one `commit_customer_tab_rejection`, produced one audit and event, and retained the exact recorded stock line and quantity. The normalized tab was closed with the expected reason and no bill. Physical stock and movement count stayed at five and eleven respectively.

| Candidate trial | Click to HTTP headers (ms) | Server (ms) | Manager (ms) | Receptionist (ms) | Snapshot version |
|---|---:|---:|---:|---:|---|
| c1 | 328 | 110.251 | 799 | 1,298 | 773 → 773 |
| c2 | 322 | 101.875 | 806 | 1,821 | 773 → 773 |
| c3 | 824 | 544.859 | 1,294 | 1,797 | 773 → 773 |
| Median | 328 | 110.251 | 806 | 1,797 | |

The observer's median improved from 7.345 s to 1.797 s, and the submitting Manager's median was similar at 794 ms before and 806 ms after. The third candidate server time exceeded every legacy sample. With three sequential trials per release, these data describe the observed staging workload.

A separate interrupted-response test dropped the HTTP response after the server committed. The Manager saw the native unconfirmed-action alert. The offline Receptionist still showed the tab, then saw its removal 2.808 s after reconnecting. The Manager reloaded using the feature-disabled build, SHA-256 `c7e92b825d250fc475ce6b860b75a3d89d1062b46436f491e086be302701a408`, routed only to that browser. Live actions Retry replayed the identical request on the original RPC and returned the original event ID with idempotency confirmed. Verification found one rejected tab, one audit, one event, one retained stock line, no linked bill, and snapshot version 773. The observer's tab list still excluded the fixture after reload. An earlier recovery attempt stopped during asset verification, before browser launch. The database confirmed zero matching tabs and a clear floor before the successful fresh run.

After the checkout/rejection races, a separate staging SQL postflight reconciled all seven timing and recovery tabs against their normalized rows, retained item, event, audit and expected mutation ledger count. Both temporary operators were disabled and their credential file removed. The venue had zero open tabs and zero open sessions. The snapshot still matched the pre-candidate version 773 and MD5 `8570c24fca488fe668f25f1cec5b99be`.

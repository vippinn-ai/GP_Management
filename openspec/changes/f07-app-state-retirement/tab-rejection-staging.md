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

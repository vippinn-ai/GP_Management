# F07 Issue Bill · first staging release

## Operator journey

Start at Issue Bill on a synced session or customer tab. Measure the request to commit_checkout_bill_v2, the receipt becoming available to the issuing operator and the station becoming available on an independently signed-in terminal. Record waits before submission separately. Read back exactly one durable bill, the linked session/tab, payments and stock effects. A successful test with a small fixture does not establish production tail latency.

## Ownership and change

Financial v2 owns the commit, resolves conflicting writes and supplies the canonical receipt. The staging change is frontend-only. Prepare the bill using isolated copies of the current and carried sessions, tab, affected bills, stock and customer. Keep historical records shared and read-only. Preserve the mutation ID, financial patch, balance/stock expectations, actor checks, server acknowledgement and hydration order. Cover replacement stock returns, pending-bill settlement and customer resolution in parity tests.

The v2 checkout event publishes inventory_items from the same delta used for the stock update. For an explicitly empty array with no sale_variants key, skip the whole catalog read. Continue to fetch the changed session, bill, payments, customer and audit as applicable. Retain catalog refresh when stock changes or variants are signalled. Retain full-refresh and reconnect recovery.

## Evidence and release checks

- Compare the legacy and candidate preparation functions on identical synthetic history, and assert equal financial patches and immutable input. Elapsed time covers draft creation, one game close and patch generation only.
- Obtain separate architecture and implementation reviews. Run regression tests and build the staging artifact.
- Compare a game-only checkout through the shared staging URL before and after promotion. Record originating and observing terminal behavior and bound reads to checkout separately from startup and background traffic. Check a paid or discounted settlement, observer release and durable database outcome. Preserve prior frontend version for rollback.
- Report the number of observations and limitations. Post-commit reads, receipt generation and browser history scans can still contribute latency. A failed refresh after a confirmed commit requires a distinct recovery design before changing acknowledgement semantics.

## Local preparation measurement

Synthetic dataset with one active game plus equal counts of historical bills, closed sessions, payments and audit rows. Node on the development Mac, 10 warm-ups and 40 measured iterations per version per size, alternating execution order. Each pair produced identical financial command data. Times below are milliseconds.

| Historical bills | Serialized fixture bytes | Previous median | Candidate median | Previous p95 | Candidate p95 |
|---:|---:|---:|---:|---:|---:|
| 100 | 45,608 | 0.19 | 0.03 | 0.28 | 0.04 |
| 1,000 | 460,508 | 2.25 | 0.27 | 3.14 | 0.54 |
| 5,000 | 2,336,508 | 8.59 | 1.09 | 10.58 | 1.36 |

Array traversal still scales with row count. This measurement isolates history preparation and excludes network, rendering, receipt and server latency.

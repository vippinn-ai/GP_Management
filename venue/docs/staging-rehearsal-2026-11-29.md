# Shared staging financial and migration rehearsal, 29 November 2026

Candidate `fe07792` plus the reviewed PostgreSQL fractional timestamp fix in this rehearsal. An independent reviewer read the hosted staging bundle `/assets/index-D8UddAWV.js`, verified the staging project identifier against the repository guard, and confirmed the production project identifier was absent. The reviewer used the assigned staging QA login for read-only financial and operational queries on `org-primary`. The observed bill was issued by the separate cashier test. The load, database locks, freezes and restores below ran against disposable local copies.

## Shared staging accounts

Two successive paginated reads of the normalized bills, payments, inventory and session status fields returned identical rows. The final snapshot included 2,529 bills, 2,430 payments, 185 inventory items, nine stations, 1,787 sessions and 1,386 customer tabs. The 2,451 issued and 39 pending bills each reconciled to their underlying payments in integer paise. The other bills comprised 16 replaced, 13 voided and 10 refunded. No payment referenced a missing bill.

| Measure | Observed |
|---|---:|
| Pending bills and outstanding balance | 39 · ₹206.00 |
| Gross recorded cash payment rows, all statuses | ₹204,435.01 |
| Gross recorded UPI payment rows, all statuses | ₹4,856.00 |
| Historical Gross Revenue eligibility (issued and pending bill payment rows) | ₹200,602.01 |
| BILL-20261129-018 | One bill · ₹1.00 total · ₹0 received · ₹1.00 due · zero linked payments |

The two gross tender figures count original payment entries even when a bill was subsequently replaced, voided or refunded. The archived status-filtered measure is separate. Merchant statements, cash drawer counts and bank payout evidence were outside this run.

## Source divergence blocks a live handoff

| Source | Bills | Payments | Inventory items | Closed hopped sessions with no closing bill link |
|---|---:|---:|---:|---:|
| Normalized staging tables | 2,529 | 2,430 | 185 | 0 |
| Historical app_state JSON at version 833 | 719 | 705 | 175 | 26 |

Matching bill and payment IDs in the legacy JSON had the same tested amounts as the normalized rows. Nine shared inventory IDs had different quantities. Their legacy JSON stock total exceeded the normalized stock total by 149 units. During the cashier test, the normalized ledger gained one bill while the legacy JSON version stayed at 833. Its version alone cannot establish a consistent normalized export. A real handoff requires a fenced, complete normalized extraction and a reviewed resolution of stock and historical session discrepancies. No shared staging writer was frozen.

## Diagnostic migration and three-till load

A privacy-reduced financial projection used the actual normalized bill and payment IDs, dates, statuses, tender and amounts and the normalized stock counts. Customer labels and staff owners were synthetic; there were no open sessions or customer tabs in the normalized source. The test used catalog base prices and a reduced item projection; it did not certify combo, variant or regulatory history. The importer archived all 4,959 historical bill/payment records, imported the 39 outstanding balances, and created zero new collections on admission. The local-only fixture used simulated fence evidence.

Three separate SQLite connections and till identities each issued 100 sales concurrently. Every checkout was submitted a second time with its original command ID. Independently summed payment rows matched the expected tender amounts, the venue report matched the invoice and collections totals, and 600 print jobs existed.

| Measure | Result |
|---|---:|
| Cash | ₹10,049.50 |
| UPI | ₹10,149.50 |
| Card | ₹10,249.50 |
| New billed and collected | ₹30,448.50 each |
| Closing receivables | ₹206.00 |
| Customer copies / venue copies | 300 / 300 |

The original importer on Python 3.9 rejected a real PostgreSQL timestamp with a five-digit fraction. After the parser was corrected, the reviewer reran the unmodified source timestamps. Admission took 196 ms and the concurrent command workload took 238 ms. Per-sale p50 was 0.52 ms and p95 was 1.94 ms. Serializing the resulting 603,442-byte venue state took 19.29 ms. These are single-Mac database/service-call timings. Queue draining, network, rendering and printer throughput require separate measurement.

## Rollback evidence

The reviewer stopped the local writers, froze the admitted ledger at its final audit digest, invoked the real backup and restore commands to a new database and compared the digest and tender amounts on the recovered database. A financial table update on the restored copy was rejected. On a separate disposable PostgreSQL-compatible fixture, 28 DML/TRUNCATE statements across seven representative tables and the simulated old checkout RPC were rejected while fenced. An unverified release was refused; the verified release restored writing on that fixture.

This exercised lossless venue recovery and the legacy fence/release mechanism separately. Transferring post-handoff invoices, allocations, stock and receipts back into the actual legacy application has not been demonstrated. With the divergent sources above, a full shared rollback and release remain open. Production was untouched.

## Post-snapshot printer witness

At 23:43 IST an independent read-only query to the normalized staging bill and payment tables found exactly one `BILL-20261129-019`. It was pending, with ₹5.00 billed, ₹0 received, ₹5.00 outstanding and zero associated payments. This bill was created after the 2,529-bill migration snapshot above and is excluded from its totals. This query verifies the ledger record; physical copies are verified separately at the printer.

## Retained-history load and printer timing

In a separate synthetic test, three authenticated HTTP clients ran synchronized reads, cash checkouts and exact retries against 2,529 previously issued venue sales. The nine fresh sales and nine retries ended with 2,538 bills, 2,538 payments, 5,076 original copy jobs, ₹253,800 in sales and collections, and zero due. Median checkout was 3.6 ms (maximum 8.1 ms). The median full-state response took 811 ms and transferred 4.81 MB per till. These localhost readings exclude physical printing and browser rendering.

The supervised Mac USB witness armed before bill -019 was issued from shared staging. It read the committed normalized bill, rendered the existing branded receipt template twice and sent the customer and venue copies with distinct cut commands. Measured from first observation of the committed bill, USB accepted the customer copy after 1,082 ms and the venue copy after 2,722 ms. USB transmission itself took 779 ms and 1,533 ms respectively. Bill -018 used manually initiated text-only printing. CUT TEST 03 physically verified full separation with ESC i; the first two cutter variants left the full paper width attached. The stage witness runs once for a labelled checkout. Shared staging still hosts the legacy cash desk.

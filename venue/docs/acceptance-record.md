# Software acceptance record

Candidate `fe07792` on `codex/f14-gpos80-printing` extends `970548e` on the F03/F07 baseline `393b86c`. This record covers local test databases, three independently authenticated Chromium sessions, a simulated merchant and simulated printer delivery.

| Gate | Evidence and disposition |
| --- | --- |
| Independent architecture and code | A read-only reviewer reproduced an issued legacy bill with ₹450 outstanding and a mismatched payment which had passed admission. Admission now refuses this source. The reviewer verified admin-only merchant exception data, invoice numbering conflicts including paid historical bills, Windows UTF-8 and India time handling, and full payment automatically issuing the combined bill. A separate review checked withdrawn UPI payees on-screen and before dispatch. Passed for the local candidate. |
| Payment and print bridge | A duplicate signed card confirmation produced one payment, one bill and two ordered jobs. Changing a balance after a QR was queued suppressed it at dispatch while preserving the original document. The bridge exercised uncertain transmission, per-copy recovery and repeat acknowledgment. No actual cardholder or printer was involved. |
| End-to-end and reconciliation | Real cashier UI exercised both modes, admin collection, another round, partials, rerouted receipts, rejected unauthorized writes, recovery after reload, combo cancellation, LTP and stock, discounts and rounding, returns, replacement and void. Independent SQL matched ₹2,230 sales, ₹2,210 collections, ₹10 refund, ₹5 sale credit and ₹25 outstanding. Net electronic payout was ₹1,277.64 after ₹2.36 in fees and tax. A one-paise discrepancy failed reconciliation. |
| Recovery | Disposable source import, PostgreSQL-compatible legacy fence fixture, SQLite frozen backup/restore, original and restored writer rejection, disconnected archive catch-up and safe replay passed. No dates, customer records or totals from the live venue were used. |

Reproduce the suites using [acceptance instructions](../../tests/venue-e2e/README.md). For the Python suites run `python3 -B -m unittest discover -s venue` and `python3 -B -m unittest discover -s scripts/gpos80/bridge` in an environment with the bridge requirements installed. Venue tests need local loopback permission. Both front-end builds and the existing 676-test regression suite passed.

## Physical POS acceptance on 30 November 2026

Vipin confirmed that the application fit the Windows POS screen and the attached printer printed successfully on the tested till. This closes the screen and basic printing check for one of the three Windows tills. Physical qualification on the other two tills and the three-till internet outage rehearsal remain open.

## Conditions for release

Shared staging, representative retained-history load, actual credentials and mappings, legacy writer fencing, bank statements, and a rehearsed handback require deployment-specific evidence. Confirm that functions currently operated from the cloud app are supported or have an agreed operating procedure before fencing that writer. Each delivered Windows till needs physical print and witnessed LAN-only cold-start acceptance. Qualify the actual acquirer and reader before enabling provider automation. Fiscal issuance requires accountant-approved examples and implementation for any uncovered documents or tax treatments. Production remains subject to Vipin's explicit approval.

# Combo definition staging evidence

## Baseline, 29 November 2026

Staging project `tkbdyzxwwbhkpztgjjxh` served entry SHA-256 `8728b9788c90613b4a8bd5dcdddf590759c04600bff8e114862e66671a4499fc`. Two distinct signed-in Administrators opened Inventory → Combos. The actor created each consumables combo with price ₹25 and one unit of run-owned article A, then edited it to ₹35 and two units of article B. The observer stayed signed in with no manual refresh. UI timings run from the submit click to the exact combo and price appearing in each client's Configured Combos list.

| Legacy trial | Action | Server ms | HTTP ms | Actor ms | Observer ms | Primary snapshot |
|---|---|---:|---:|---:|---:|---|
| b1 | create | 700.697 | 977 | 1,297 | 9,866 | 795 → 796 |
| b1 | edit | 776.389 | 1,080 | 1,290 | 9,860 | 796 → 797 |
| b2 | create | 991.044 | 1,315 | 1,795 | 19,421 | 797 → 798 |
| b2 | edit | 855.138 | 1,186 | 1,810 | 7,927 | 798 → 799 |
| b3 | create | 961.309 | 1,299 | 1,799 | 12,882 | 799 → 800 |
| b3 | edit | — | 19,585 | — | — | 800 (request timed out) |
| b4 | create | 610.344 | 820 | 1,299 | 15,405 | 800 → 801 |
| b4 | edit | 777.509 | 1,093 | 1,288 | 3,806 | 801 → 802 |

The third edit reached the staging RPC and returned PostgreSQL error `57014` after 19,585 ms. [Raw attempts and receipts](combo-definition-staging-observations.json)

SQL independently verified that b3 retained its ₹25 definition and A×1 fixed item at snapshot v800. The failed command had zero events, audit entries or committed mutations. A fresh b4 pair succeeded. Overall, four of four creates and three of four edits succeeded; medians use successful attempts only.

- **Create** median server 831.003 ms, HTTP 1,138.0 ms, actor 1,547.0 ms and observer 14,143.5 ms.
- **Edit** median server 777.509 ms, HTTP 1,093 ms, actor 1,290 ms and observer 7,927 ms.

Run the staged phases through `scripts/verify-f07-catalog-edit-staging.cjs` with its pinned module SHA and private role directory. Each `combo-baseline` or `combo-candidate` trial creates one uniquely named package then edits it. `combo-recovery` runs both with dropped responses; `combo-history` checks application to the same open tab before and after edit. `combo-cleanup` deactivates only receipt-verified definitions and reconciles the two catalog SKU fixtures.

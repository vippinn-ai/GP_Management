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

## Candidate timings and retries

Staging Worker `ad361850-bcb6-4b0d-a4c0-e581decec5e2` served asset SHA-256 `a2f6254034743981455f2cc85fe6adde8cb4b38f851cbc6ca004cc1c5f7b5c6a`. The same two administrators, item IDs, data and Configured Combos visibility checks ran for three new create/edit pairs. All six candidate saves succeeded.

| Operation and build | Successful / attempted | Median server | Median click to HTTP | Median actor | Median observer |
|---|---:|---:|---:|---:|---:|
| Create, legacy | 4 / 4 | 831.003 ms | 1,138 ms | 1,547 ms | 14,143.5 ms |
| Create, candidate | 3 / 3 | 46.358 ms | 226 ms | 789 ms | 1,293 ms |
| Edit, legacy | 3 / 4 | 777.509 ms | 1,093 ms | 1,290 ms | 7,927 ms |
| Edit, candidate | 3 / 3 | 45.577 ms | 265 ms | 790 ms | 1,295 ms |

Two additional trials dropped a successful response, first from Create and then from Edit. For each, the submitting browser reloaded the feature-off SHA-256 `89ce1cfbf0bf225f858186c085ee4a5056b366ffb6b0b587d781a6bd42fa206f`, found the one failed command in its durable queue and retried it. Each replay sent the identical command and returned the full stored receipt with the idempotent marker set. Live actions showed Synced and each queue emptied. The create remained revision 1 and the edit remained revision 2. Their event IDs were `event-3bae39e5-9d9c-4f00-87d0-cba200a5fd30` and `event-60e10bfe-50da-46d0-836c-f609a821f591`.

## Two-operator tab history

The second administrator opened a real staging customer tab and applied revision 1 at ₹25 with article A×1. The first administrator published revision 2 at ₹35 with article B×2. The second administrator's already-open Sale panel displayed the new price and contents, and the second application succeeded. The original application and included line remained byte-identical to their pre-edit records. The tab displayed ₹60. Both included lines were priced at zero, with the charge captured on their respective applications. Both articles retained their physical stock of two and zero stock movements before cleanup.

| Application | Definition | Package price | Included line | Persisted quantity |
|---|---:|---:|---|---:|
| `combo-app-2a059b0b-4c19-4844-a443-1003b7ca9edc` | 1 | ₹25 | Article A at ₹0 | 1 |
| `combo-app-29230034-a3ab-47db-8825-b20e1be6491f` | 2 | ₹35 | Article B at ₹0 | 2 |

The history browser run captured a cleanup failure immediately after the second application. The tab rejection RPC returned `customer_tab_changed`, which it raises when the submitted revision differs from the tab's current `updated_at`. The application RPC updates that timestamp. The original rejection timestamp was not recorded. An independent SQL read at that point verified one open tab, both correct historical rows and zero bills or payments. In fresh signed-in browser sessions the observer submitted the exact current revision `2026-11-29T07:20:20.044478+00:00`. Rejection succeeded and both operators saw the tab close. All original application and line fields still matched after rejection.

All nine run-owned combo definitions were deactivated with receipt-guarded normalized edits. The two test articles were adjusted to zero and archived. Independent SQL reconciled 19 normalized save receipts against their events and actor audits (10 acceptance operations and nine deactivations), zero active fixture definitions, zero active fixture articles, one rejected unbilled tab, zero open test tabs, and zero bills or payments. The primary snapshot stayed at v802, MD5 `4361f0a4c76102fe55526618d319ac27`, before and after cleanup.

The staging staff manager disabled the run-specific Admin and Receptionist. A separate database read verified both profiles and both org-primary memberships inactive; the temporary credentials file was removed.

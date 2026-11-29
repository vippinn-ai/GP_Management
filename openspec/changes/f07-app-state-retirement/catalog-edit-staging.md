# F07 existing catalog item edit staging measurements

Three serial price-only edits used the verified tab-rejection release, two separately authenticated Admin accounts and a unique zero-stock Beverages item. The original price was ₹20. The edits set ₹21, ₹22 and ₹23 respectively. Each elapsed time starts immediately before the submitting Admin clicks Update Item. UI endpoints are the first visibility of the new price in the item's exact row in each independently open catalog.

| Legacy trial | Click to HTTP (ms) | Server marker (ms) | Submitting Admin (ms) | Observing Admin (ms) | Snapshot version |
|---|---:|---:|---:|---:|---|
| a1 | 1,822 | 1,354.145 | 2,484 | 10,363 | 774 → 775 |
| a2 | 1,229 | 919.083 | 1,407 | 11,926 | 775 → 776 |
| a3 | 1,252 | 918.005 | 1,401 | 7,178 | 776 → 777 |
| Median | 1,252 | 919.083 | 1,407 | 10,363 | |

Each UI edit used one `commit_admin_data_change` command. Initial fixture creation was separate and advanced the version from 773 to 774. The [rollback-only SQL probe](catalog-edit-baseline-timing.sql) verified the installed handler and the exact item creation event, timed its locking SELECT, JSON patch construction and final snapshot UPDATE, then rolled back each price edit.

| SQL trial | Locking SELECT (ms) | Build patch (ms) | Rewrite row (ms) | Server marker (ms) |
|---|---:|---:|---:|---:|
| 1 | 0.330 | 456.460 | 104.733 | 706.436 |
| 2 | 0.324 | 374.415 | 91.933 | 503.681 |
| 3 | 0.315 | 369.925 | 234.184 | 644.896 |

The locking SELECT includes row retrieval and is an upper bound on time waiting for another transaction. The snapshot remained at version 777, MD5 `f473ca05592df2032bbfa0c5973b4632`, after the three SQL trials. The owned item still cost ₹23 and no probe audits remained. [Per-trial observations](catalog-edit-staging-observations.json)

## Staging transaction checks on November 27, 2026

A repeatable-read transaction in staging project `tkbdyzxwwbhkpztgjjxh` created synthetic records under `f07-cat-db-20261127-r1-` and called the installed RPCs using the staging fixture administrator's authenticated identity. The transaction explicitly rolled back.

| Operation | Observed result |
|---|---|
| Edit a ₹12 item with an existing issued ₹12 bill line | Current price became ₹19. The bill remained issued and paid at ₹12. Its line retained the original description and unit price. |
| Set Opening Stock from 10 to 14, create a category, add a two-unit ₹32 variant | The typed item, variant and category rows matched the command. The item's catalog revision and row version were both 1. The server marker was 88.49 ms for this single multi-field edit. |
| Resubmit the identical command | The RPC returned the same receipt with its idempotent marker. One audit, one operational event and one ledger row existed across both calls and four denied commands. The edit created zero payments or stock movements. |
| Change the billed item's reusable mode | The server returned `inventory_reusable_history`. |
| Set a reusable item's stock to four with two units in an open tab and three in an unbilled hopped session | The server returned `inventory_stock_reserved`. Changing its reusable mode also returned `inventory_stock_reserved`. |
| Submit an older full-row admin write with matching expected stock and no catalog revision | The installed `commit_admin_data_change` returned `inventory_catalog_changed`. |

The snapshot remained at version 777 and MD5 `f473ca05592df2032bbfa0c5973b4632` before the edits, after the assertions and in a separate post-rollback query. That last query found zero fixture records across all 14 checked inventory, billing, session, tab, audit, event and ledger tables. The issued bill was a seeded fixture for historical-price checks. The local PostgreSQL proof exercised actual checkout and refund commands in addition.

## Deployed candidate

The candidate served `index-B-LxeCSQ.js` with SHA-256 `5a09fb9f937fb75a71e54bb96f1f535d66c550c4a7ac1695e25981b1e2b90232`. The two Admins used the same catalog and the same zero-stock item for three serial price updates to ₹24, ₹25 and ₹26. Each update used one `commit_inventory_item_edit`, one catalog revision, one event and one audit. The independent catalog displayed the correct price after reload.

| Candidate trial | Click to HTTP (ms) | Server marker (ms) | Submitting Admin (ms) | Observing Admin (ms) | Snapshot |
|---|---:|---:|---:|---:|---|
| c1 | 385 | 101.020 | 902 | 896 | 777 → 777 |
| c2 | 482 | 181.723 | 896 | 1,408 | 777 → 777 |
| c3 | 504 | 163.735 | 996 | 1,401 | 777 → 777 |
| Median | 482 | 163.735 | 902 | 1,401 | |

The observing Admin's median fell from 10.363 s to 1.401 s. The submitting Admin's median fell from 1.407 s to 0.902 s. These are three staging trials per release with browser detection overhead. The server markers exclude final commit, network and rendering.

## Concurrency, retry and authorization

- Two Admins opened independent drafts at revision 3. The first set the price to ₹27 and advanced to revision 4. The second submitted its original draft with a different price and received HTTP 400 for a stale catalog revision. The editor displayed the conflict and the first price remained visible on reload. There was no event, audit or ledger row for the losing mutation.
- A Receptionist authenticated to staging and attempted an otherwise valid command on the exact QA item. The RPC returned `organization_access_denied`. The original price remained and the command left no event, ledger entry or audit.
- The recovery test intercepted the server's committed response and dropped it before the submitting browser received it. The editor retained the warning. The disconnected observer held the prior price, then showed the committed price 4.638 s after reconnecting. The submitting browser loaded the same code with new catalog edits disabled (SHA-256 `ac95fb099f540a28e01c8d498eb0a50d5cd17cf4bd1f009bbc8cc3059ad84cd3`). Retry sent the identical command and returned the original event ID. Catalog revision advanced once and compatibility version stayed 777. An earlier attempt timed out during initial sign-in, before opening a draft or issuing a command. SQL confirmed revision 4, ₹27 and four committed edits before the fresh recovery trial.
- An additional recovery trial used a second dedicated zero-stock item. After the flag-disabled reload, its local durable queue contained precisely the original failed command before Retry. After Retry, Live actions showed Synced and the durable queue was empty. Two sends yielded one event, audit and revision. The observer recovered in 2.998 s. The snapshot version stayed 779 throughout the edit and replay.

## Cleanup and final reconciliation

Both dedicated items were restored to ₹20, archived through the existing UI, and retained zero stock. A separate database check reconciled all eight candidate edit receipts, mutation IDs, events and actor audits. The rejected and unauthorized commands had zero events, ledger rows or audits. Neither fixture had a stock movement. The final snapshot version was 780, MD5 `7f2b6bf7257f282fba8a661e7bedcc2d`. The three increments after version 777 correspond to the first fixture archive and the second fixture creation and archive. Both temporary staging profiles were disabled and their credential file removed. The venue had zero open sessions and zero open customer tabs.

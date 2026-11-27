# Manual inventory stock movement staging evidence

## Legacy baseline, 27 November 2026

Two separate Chrome sessions signed in as different administrators against the staging Worker and database project `tkbdyzxwwbhkpztgjjxh`. The served asset was `index-B-LxeCSQ.js`, SHA-256 `5a09fb9f937fb75a71e54bb96f1f535d66c550c4a7ac1695e25981b1e2b90232`. A zero-stock, ₹20 QA item named `F07 Catalog f07-stock-1127a` was created using the existing catalog UI. Every movement targeted that item's generated ID and a unique reason. The observer stayed signed in on Inventory → Catalog.

| Restock +1 | Server (ms) | Click to HTTP reply (ms) | Click to actor journal (ms) | Click to observer journal (ms) | Snapshot version |
|---|---:|---:|---:|---:|---|
| t0 | 748.594 | 1,024 | 1,296 | 9,364 | 781 → 782 |
| t1 | 909.985 | 1,208 | 1,841 | 13,918 | 782 → 783 |
| t2 | 892.340 | 1,237 | 1,869 | 13,411 | 783 → 784 |
| Median | 892.340 | 1,208 | 1,841 | 13,411 | |

Each click reached `commit_admin_data_change` once and created exactly one matching stock movement and audit with the submitting operator. Final stock was three. A preliminary browser selector timed out before selecting the item. The successful t0 preflight confirmed zero stock, zero prior movement for its reason and snapshot v781.

A rollback-only copy of the deployed PL/pgSQL handler measured its snapshot-locking SELECT, JSONB patch assembly and snapshot UPDATE through the elapsed-time marker. The three median durations were 0.442 ms, 417.501 ms and 137.358 ms respectively. The locking SELECT includes execution overhead and measures uncontended acquisition in these samples. Before and after all three samples, stock was three, snapshot version was 784, its MD5 was `e66580f0ab9754572e1ee518562a4c28`, and zero probe movements remained. All underlying measurements, receipts and the selector failure appear in [the observations](stock-movement-staging-observations.json). The [rollback-only timing SQL](stock-movement-baseline-timing.sql) pins the installed function source and run-owned creation receipt.

The UI harness runs via `scripts/verify-f07-catalog-edit-staging.cjs <phase> <trial>` with a unique private role directory, `F07_STAGING_RUN_DIR`, matching `E2E_RUN_ID` and the served JavaScript SHA in `F07_EXPECTED_ASSET_SHA256`. Use `create` first. `stock-baseline`, `stock-candidate`, `stock-denial` and `stock-recovery` require `F07_STARTING_STOCK`. Movement types are `restock` and `adjustment`, selected by `F07_MOVEMENT_TYPE`; positive quantities use `F07_MOVEMENT_QUANTITY`. The report observer check is enabled by `F07_REPORT_OBSERVER=true`. Recovery also requires `F07_ROLLBACK_DIST` and `F07_ROLLBACK_SHA256`. Restore stock to zero and run `archive` before deactivating test accounts.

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

## Candidate acceptance

The staging Worker served `index-qDf2hCOy.js`, SHA-256 `29d1b06238685427cd9b8b221a62552fcb67cada120fe39c4b4e4fef53399cb3`. The same item, two operators, +1 clicks and journal visibility checks exercised `commit_inventory_stock_movement`.

| Restock +1 | Server (ms) | Click to HTTP reply (ms) | Click to actor journal (ms) | Click to observer journal (ms) | Snapshot version |
|---|---:|---:|---:|---:|---|
| c3 | 91.422 | 305 | 793 | 1,297 | 784 |
| c4 | 139.011 | 353 | 788 | 860 | 784 |
| c5 | 98.807 | 299 | 1,304 | 789 | 784 |
| Median | 98.807 | 305 | 793 | 860 | |

- A separate deduction moved stock from six to five. The observer had already opened Inventory Report and displayed six in the item's Current Stock cell. The same cell showed five 2,321 ms after the click without user interaction.
- A separately signed-in Receptionist submitted an otherwise valid command for the owned item. The server returned HTTP 400 with “Only an administrator can record stock movements.” Stock remained five and the attempt created zero movements, audits, events or ledger entries.
- A guarded request reached the server and committed a +1 restock. The browser dropped its response. A disconnected observer saw the new journal entry 2,315 ms after reconnection. The submitting browser reloaded the flag-off asset `2d17cbb6ca7157e91394806e4a69aba48f4d2f2f86128a97cada03c35b718b67`, found the single failed command in durable storage, and retried the exact original command. The server returned the same event ID with `idempotent=true`. The client displayed Synced and its durable queue was empty.
- A final manual deduction of six restored stock to zero. Before archive, an independent SQL read reconciled nine movements, signed total zero, nine matching movement audits, six normalized committed receipts and six matching normalized event / movement / audit sets. The catalog revision remained zero throughout manual movements. The primary snapshot was still v784 and its MD5 matched the pre-candidate sample byte for byte. Fixture creation and archival use the generic catalog commands.

The existing archive UI then removed the zero-stock item from both operators' active catalogs. A post-archive SQL read confirmed the item inactive at ₹20, stock zero, nine movement audits, six complete normalized receipts, and zero rollback probe rows. Archive moved snapshot v784 → v785 (MD5 `2b6fd58803aaced8b097cdb50bde8e7a`).

After the checkout-race owner released the accounts, the QA Admin and Receptionist were deactivated. A direct read of both run-specific profiles confirmed `active=false`. The generated credential file was removed and its absence verified.

## Concurrent checkout and manual stock movement

Two independently signed-in staging users called the actual HTTP RPCs against separate items and tabs in the dedicated test organization `f07-stock-race-f07stock1127b`. The receptionist submitted checkout. The administrator submitted the manual movement. Each tab had one line captured at ₹12, one unit reserved and ten units physically on hand.

A separate PostgreSQL connection published a start signal in the test organization's profile, then locked only the target item's row. The clients waited for that signal. The coordinator released the row after `pg_blocking_pids` showed both RPC backends in the expected order. These deliberately contended runs verify serialization. The candidate UI timing table above measures normal click latency.

| First command | PostgreSQL wait chain on Nov 27 (UTC) | Committed effects and replay |
|---|---|---|
| Checkout | 11:30:55.424 checkout PID 1583164 waited on coordinator 1583177. At 11:30:56.925 movement PID 1583170 waited on checkout PID 1583164. | Sale deducted 1. Restock applied +4 to 9. Final stock 13. Identical restock replay returned its original event `event-aa3566b7-82d0-4b9b-af5f-3a388d0e2d3a`. |
| Manual deduction | 11:31:06.973 movement PID 1583174 waited on coordinator 1583179. At 11:31:08.549 checkout PID 1583176 waited on movement PID 1583174. | Deduct applied −2 to 10, then sale deducted 1 from 8. Final stock 7. Identical deduction replay returned its original event `event-0d71fab6-7dc6-442a-b82e-a37486287b81`. |

An independent SQL read found one issued ₹12 bill, one ₹12 cash payment, one captured ₹12 line, one sale movement, one manual movement, one matching manual audit and one committed receipt and event per command in each trial. Both catalog revisions were 0 and both item row versions were 2. The movement and audit actors matched the test administrator. The checkout actors matched the separate receptionist. The pre-race archive read and post-race read both returned snapshot v785, MD5 `2b6fd58803aaced8b097cdb50bde8e7a`. Its last update at 11:26:35 UTC preceded both qualified races.

**Fixture reconciliation.** A preliminary timing-based trial in `f07-stock-race-f07stock1127a` reached final stock 13, but the movement won despite the checkout request starting first. It produced no observed lock chain and was excluded from acceptance. Deleting the test organization triggered a report dirty-date insert referencing the removed parent. The transaction rolled back. Managed PostgreSQL denied a proposed session-local cleanup override. Both test organizations were deactivated and all four test memberships were deleted. Independent postflight found zero active test organizations, zero memberships, zero race bills or command events in the lounge organization and normal trigger mode. No shared reporting triggers were changed.

| Retained staging records per inactive test organization | Preliminary `1127a` | Qualified `1127b` |
|---|---:|---:|
| Items, tabs, tab lines (each) | 2 | 2 |
| Bills, bill lines, payments (each) | 1 | 2 |
| Stock movements, audits, operational events (each) | 2 | 4 |
| Operational and financial command receipts (each) | 1 | 2 |
| Activity events | 4 | 8 |
| Analytics and inventory-report dirty-date entries (each) | 1 | 1 |

**Reproduction.** The [SQL generator](../../../scripts/prepare-f07-stock-checkout-race-staging.mjs) takes the staging project ref, phase, unique run ID, staging test admin UUID and cashier UUID. Run the generated `seed` SQL on staging. Start the [authenticated runner](../../../scripts/verify-f07-stock-checkout-race-staging.mjs) once per order with the private staging env directory, same run ID and `sale-first` or `stock-first`. Wait for both local `.ready` documents, then execute each matching generated SQL phase. Use `verify` to reconcile committed rows and `retire` to deactivate the isolated organization and remove its two memberships.

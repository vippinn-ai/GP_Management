# Catalog item creation staging evidence

## Legacy baseline, 27 November 2026

Two independently signed-in administrators used the staging Worker on project `tkbdyzxwwbhkpztgjjxh`, pinned entry SHA-256 `b4d05ab3b780a184ff4e75e70f65a27443a193537ff478306022c5df0e5c62f7`. The submitting operator entered three distinct run-owned names with price ₹20, opening stock two, threshold zero, category Beverages, base sale enabled and no variants. The submitting operator clicked Create Item. The observing operator remained on the active inventory catalog in a separate browser context. Both UI times end when the exact new row and price appear.

| Trial | Server ms | Click to HTTP ms | Click to actor ms | Click to observer ms | Snapshot |
|---|---:|---:|---:|---:|---|
| b1 | 968.423 | 1,347 | 2,007 | 10,857 | 792 → 793 |
| b2 | 866.598 | 1,241 | 1,408 | 8,761 | 793 → 794 |
| b3 | 1,116.427 | 1,599 | 1,941 | 9,796 | 794 → 795 |
| Median | 968.423 | 1,347 | 1,941 | 9,796 | |

Each command called the generic admin RPC once, advanced the primary snapshot and created one run-owned item with the expected price and stock. See [raw trial receipts](catalog-creation-staging-observations.json).

## Candidate performance and recovery

Staging Worker `71b5e690-84ab-4182-a91b-ff0c56c7d9d8` served the verified candidate SHA-256 `8728b9788c90613b4a8bd5dcdddf590759c04600bff8e114862e66671a4499fc`. The same two administrators created three additional items with the same catalog fields and stock.

| Median of three | Legacy | Candidate |
|---|---:|---:|
| RPC server execution | 968.423 ms | 106.157 ms |
| Click to HTTP response | 1,347 ms | 340 ms |
| Click to actor catalog | 1,941 ms | 909 ms |
| Click to observer catalog | 9,796 ms | 1,469 ms |

All three candidate creates used `commit_inventory_item_creation`, recorded the submitting user's audit and event, retained the opening two units with zero stock movements, and left the primary snapshot at v795. Each timing measures staging under the conditions of this run.

A separate recovery trial dropped the successful RPC response. A reload onto the feature-off bundle with SHA-256 `21e2a2a33b0d7297e3a649683df912f5e1b84d7d0d2fe13632cd442fc593473b` found the original failed create in durable storage. Live actions retried its identical payload and received the full original receipt with only the idempotent marker changed. Both operators saw the item, the requester displayed Synced, and its durable queue was empty. Original and replay event ID was `event-dde3ef8e-5f54-455d-910d-ee83befcde99`.

## Initial snapshot to subscription gap

The observer first opened a real customer tab, then reloaded the app. The browser harness held that observer's actual outbound join for the operational event channel, and a complete initial catalog page excluded the new item. The first operator created it before the server accepted the observer's subscription. The harness suppressed the delayed creation WAL frame and verified that a revision scan found version 1, followed by an item-ID-scoped catalog read. The same observer then added one of the new items to their already-open tab. Both clients saw exactly one line with quantity one. The observer rejected the tab after the test. Its closed row had the exact test reason, a null bill ID, unchanged physical stock of two and zero movements.

| Successful g2 proof | UTC |
|---|---|
| Observer completed initial catalog read | 12:10:48.405 |
| Observer's operational join held | 12:10:49.976 |
| Creator's successful HTTP response observed | 12:10:50.779 |
| Released join accepted | 12:10:50.910 |

The observer saw the new catalog row 1,424 ms after the click. One delayed creation event was deliberately suppressed. The create event belonged to `61cc2f83-69d1-46ab-9d89-9df7f7b1e497`. The tab-add event `event-5ed20739-3788-4b93-8f87-4acfa1bd9ce4` belonged to the observing Admin `17987c5a-0660-465c-96a5-9c7392b8c475`. Snapshot samples before tab opening, after opening, around the create, after the add and after the rejection all read v795.

The first gap trial also recovered the new row after a suppressed creation event and a successful revision scan. Its subsequent UI selection timed out: Playwright found the exact tab already selected and the tab details heading intercepted its redundant click. No item-add was sent. The successful trial used a fresh item and tab; the harness now verifies the selected chip before acting. Both attempts and receipts are in the observations.

## Reconciliation and cleanup

The cleanup runner verified the creation event, actor, manifest ID and exact name of each of the nine items before adjusting its two opening units to zero and archiving it through the staged stock and availability RPCs. It matched the failed g1 tab's original opening actor and required zero lines before rejecting that empty tab. Independent database reads confirmed nine inactive zero-stock items, nine create audits and six matching normalized creation ledger/event/audit sets. There were nine cleanup stock adjustments totaling −18 units. Both tabs closed with no bill: g1 had zero lines and g2 retained its single tested line. Snapshot version was 795 with MD5 `386c5ae0398035ba9ac8f6d5ba7b6064`. Both temporary user profiles were disabled and the run credential file was removed.

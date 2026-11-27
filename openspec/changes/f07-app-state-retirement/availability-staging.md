# Inventory archive and restore staging evidence

## Baseline, 27 November 2026

The staging Worker served `index-qDf2hCOy.js`, SHA-256 `29d1b06238685427cd9b8b221a62552fcb67cada120fe39c4b4e4fef53399cb3`, configured for project `tkbdyzxwwbhkpztgjjxh`. Two separately authenticated administrators used independent Chrome sessions. They alternated archive and restore three times on the same run-owned ₹20 item, initially created with zero stock and then restocked with two units. The requester began on the source catalog list. The observer was already on the destination list. Timings start at the confirmation click for archive and at the Restore click for restore. The actor metric ends when the row leaves its source list; the observer metric ends when the row appears in its destination list.

| Legacy trial | Server ms | HTTP ms | Actor ms | Observer ms | Snapshot |
|---|---:|---:|---:|---:|---|
| archive-1 | 955.825 | 1,220 | 1,400 | 16,660 | 786 → 787 |
| restore-1 | 1,324.817 | 1,685 | 1,856 | 12,397 | 787 → 788 |
| archive-2 | 904.296 | 1,312 | 1,970 | 17,806 | 788 → 789 |
| restore-2 | 696.623 | 1,086 | 1,344 | 6,629 | 789 → 790 |
| archive-3 | 810.213 | 1,132 | 1,403 | 16,236 | 790 → 791 |
| restore-3 | 1,020.340 | 1,429 | 1,861 | 17,675 | 791 → 792 |

Each legacy action issued one generic `commit_admin_data_change` RPC, recorded a correctly attributed audit, advanced the catalog revision once and rewrote the primary snapshot. All six preserved the two-unit stock balance and sole seeded stock movement. Archives recorded reason, actor and timestamp. Restore cleared those fields. The final item was active at revision 6. See [the per-click receipts and timing samples](availability-staging-observations.json).

Three rollback-only transactions instrumented a source-fingerprint-checked copy of the installed legacy function; each archived then restored the same item. Median locking-SELECT, JSONB patch and subsequent snapshot-UPDATE intervals were respectively 0.332, 351.303 and 132.341 ms for archive, and 0.036, 324.144 and 139.251 ms for restore. The restore follows the archive in the same transaction and already owns its lock. Before and after the probes, snapshot version was 792, MD5 `60908da8a28ab505d38a37fdcca90d9c`, serialized JSON length 4,952,124 bytes, and zero probe audits remained. An initial probe omitted the legacy catalog revision precondition and the server rejected it; the corrected probe included the live revision. [Rollback-only SQL](availability-baseline-timing.sql)

## Candidate acceptance

Staging Worker `fa0851e0-e017-4186-9748-53b9fe833ad7` served `index-4vewokyq.js`, SHA-256 `b4d05ab3b780a184ff4e75e70f65a27443a193537ff478306022c5df0e5c62f7`. Two operators repeated the same three archive/restore pairs on the same ₹20 item with two units. Each submitted action called `commit_inventory_item_availability` once, advanced the catalog revision by one, preserved stock history and left the primary snapshot at version 792.

| Action (median of three) | Legacy server ms | Candidate server ms | Legacy HTTP ms | Candidate HTTP ms | Legacy actor ms | Candidate actor ms | Legacy observer ms | Candidate observer ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Archive | 904.296 | 158.281 | 1,220 | 421 | 1,403 | 887 | 16,660 | 1,329 |
| Restore | 1,020.340 | 82.686 | 1,429 | 311 | 1,856 | 908 | 12,397 | 1,474 |

Suggested invocation on a fresh staging run: use the shared catalog harness to create the dedicated item and the stock-movement harness to seed two units. Run the phases `availability-baseline`, `availability-candidate`, `availability-denial` and `availability-recovery` using `F07_AVAILABILITY_ACTION=archive` or `restore`, a unique trial label and a pinned deployed SHA. The shared harness verifies the stage project, roles and fixture manifest before each trial. Recovery also requires the independently hashed feature-off build and its dist path. After restoration and a reconciled stock adjustment to zero, `F07_FIXTURE_STOCK=0` permits archiving the run-owned item.

## Lost responses, permissions and cleanup

Archive and restore each committed successfully while the requester's browser dropped the response and the other administrator was offline. After reconnection the peer saw the correct resulting list entry in 2,862 ms for archive and 2,982 ms for restore. In both trials, the requester reloaded the feature-off bundle with SHA-256 `ef8ccc3c5c203aeb82c7adc183511f385e87afc84ecda1742c23d7bcbdf721c6`. Its durable queue contained one failed command with the original mutation ID. Retry sent the identical command to the normalized RPC, received the full original receipt with its idempotent marker set, displayed Synced and emptied the durable queue. The archive event was `event-c3d36c33-e2b8-419a-89c5-e9327b4d93bd` and the restore event was `event-8ed9c165-f195-46d8-a231-d2ee8ac214c5`.

A signed-in Receptionist submitted a valid archive against the active item and a valid restore against the archived item. Both received HTTP 400 with the administrator-only error. Independent SQL verified zero ledger records, events and audits for both denied commands. A preliminary sign-in attempt returned the UI's generic invalid-credentials error before sending a business command. At that point the browser harness had not recorded the underlying login HTTP status. Both role checks succeeded when spaced out.

Cleanup deducted the two seeded units and archived the item. Independent SQL found it inactive at revision 15 and ₹20, with two stock movements totaling zero. Nine committed normalized availability receipts each matched their event, actor and audit. The eight archives and seven restores across both phases account for all fifteen lifecycle audits. The snapshot remained v792, digest `60908da8a28ab505d38a37fdcca90d9c`. After the race below, the temporary Admin and Receptionist profiles were disabled, both inactive flags were independently verified, and the run-specific credential file was removed.

## Archive versus adding to an open tab

Two independently authenticated staging users used the installed HTTP RPCs against isolated organization `f07-availability-race-f07avail1127a`. The Administrator archived an existing item while the Receptionist added one two-unit line for the same item to an open customer tab. Each trial began with a fresh item priced at ₹12 and ten physical units. A separate PostgreSQL connection held only that fixture item row, then released it after observing the two real RPC backends in the intended wait chain.

| First request | PostgreSQL wait chain (UTC on November 27, 2026) | Committed result |
|---|---|---|
| Archive | At 11:49:31.156, archive PID 1584868 waited on coordinator 1584884. At 11:49:32.639, add PID 1584867 waited directly on archive PID 1584868. | Item inactive at catalog revision 1 and row version 1. The add returned `inventory_item_inactive` and left zero tab lines. One Administrator archive audit, receipt and event persisted. The exact replay returned event `event-245d519d-f7d4-4fa8-8984-8e66ddaa8ac1`. |
| Add line | At 11:49:37.802, add PID 1584863 waited on coordinator 1584887. At 11:49:39.295, archive PID 1584874 waited directly on add PID 1584863. | One Receptionist tab line persisted. Archive returned `inventory_item_in_use`, leaving the item active at catalog revision and row version 0, with zero archive audits or receipts. The exact add replay returned event `event-9aacb0d1-3903-4ee8-b583-8fcddd2ce3be`. |

An independent read reconciled both event actors, unchanged ₹12 prices, stock of ten each, zero stock movements and zero bills. Before and after contention and after cleanup, the shared snapshot stayed at v792, MD5 `60908da8a28ab505d38a37fdcca90d9c`. Guarded ordinary SQL deleted the test tabs while their organization still existed and then deleted the organization. A separate check found zero test rows across all 42 organization-scoped public tables, zero test organizations and zero remaining event IDs.

The [race runner](../../../scripts/verify-f07-inventory-availability-race-staging.mjs) prints guarded SQL for `seed`, `archive-first`, `add-first`, `verify` and `cleanup`. Each phase takes the staging project ref, fresh run ID and two staging test UUIDs. Start `worker-archive-first` and `worker-add-first` with the same arguments plus the private test-account directory. After both workers have written their readiness files, execute the two corresponding generated SQL gate phases. The local PG17.12 proof separately verified that replaying a committed archive after a subsequent restore returned the original receipt while the item stayed active at revision 2 and the count of availability receipts stayed at two.

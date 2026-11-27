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

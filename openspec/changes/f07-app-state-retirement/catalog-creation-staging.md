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

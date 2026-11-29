# Combo Archive and Restore staging evidence

## Two-operator baseline

On 29 November 2026, two independently signed-in administrators used Inventory → Combos on staging project `tkbdyzxwwbhkpztgjjxh`. The served JavaScript SHA-256 was `a2f6254034743981455f2cc85fe6adde8cb4b38f851cbc6ca004cc1c5f7b5c6a`. Each trial started with a fresh pair of browser sessions. The actor archived and restored the same run-owned ₹25 consumables combo. The second administrator watched the badge on the already-open combo list without refreshing. The harness verified both badges before each click, the persisted parent revision, the included article, its two units of physical stock, the absence of stock movements and the actor's audit after each transition.

All durations are milliseconds. Server time comes from the RPC receipt. HTTP, actor and observer timings start at the click and end at the response headers or the first observation of the expected badge.

| Trial | Operation | Server | Click to HTTP | Actor | Observer | Snapshot version |
|---|---|---:|---:|---:|---:|---|
| b1 | archive | 758.732 | 1,140 | 1,301 | 10,352 | 802 → 803 |
| b1 | restore | 665.233 | 919 | 1,299 | 7,844 | 803 → 804 |
| b2 | archive | 1,516.852 | 1,869 | 2,296 | 17,391 | 804 → 805 |
| b2 | restore | 781.190 | 1,062 | 1,288 | 8,339 | 805 → 806 |
| b3 | archive | 945.522 | 1,238 | 1,871 | 17,401 | 806 → 807 |
| b3 | restore | 731.081 | 1,027 | 1,292 | 9,846 | 807 → 808 |

Archive medians were 945.522 ms server, 1,238 ms HTTP, 1,871 ms actor and 17,391 ms observer.

Restore medians were 731.081 ms server, 1,027 ms HTTP, 1,292 ms actor and 8,339 ms observer.

Each of six successful legacy calls advanced the primary snapshot once. The final restore left the combo active at revision 7. [Trial receipts and fixture IDs](combo-availability-staging-observations.json)

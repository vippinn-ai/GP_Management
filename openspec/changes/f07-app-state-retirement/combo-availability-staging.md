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

## Matched candidate and lost responses

Staging Worker `f84ebb7d-90f9-4039-8a8e-5901f6826690` served JavaScript SHA-256 `e2a4a1b05862ef384c0a28063ea58ac76afcad1c9a4abfff067be9fc9197893d`. The same administrators and combo completed three more archive/restore pairs. The submitting client sent one `commit_combo_availability` command per transition. Each receipt named exactly the combo, audit and event changed. The observer stayed on the Configured Combos list throughout each pair.

| Operation and cohort | Median server ms | Median click to HTTP ms | Median actor ms | Median observer ms |
|---|---:|---:|---:|---:|
| Archive, Legacy | 945.522 | 1,238 | 1,871 | 17,391 |
| Archive, Candidate | 90.098 | 288 | 785 | 1,287 |
| Restore, Legacy | 731.081 | 1,027 | 1,292 | 8,339 |
| Restore, Candidate | 63.422 | 253 | 793 | 1,295 |

The test dropped the successful HTTP response after Archive and again after Restore. Each browser reload served the writer-off build `7587cc09a581b9a48372b9be315d40f4dd7430c8438bb6c25d592dde6d444e59`. Retrying from Live actions re-sent the identical command and returned the full original receipt with the idempotent marker. The queue emptied and Live actions read Synced. One revision advanced per logical operation.

## Apply while a combo is being archived

Operator B opened staging tab `customer-tab-2aae761d-a156-4804-bd2a-44841743098f` and applied the active combo. B clicked Apply again while it was still available. Playwright held this second request before forwarding it. Operator A archived the combo, and B’s stale Apply reached the server after Archive committed. Supabase rejected it with `combo_definition_changed`. The first application and included line remained byte-identical. Restore made the card available to B again, and a new Apply succeeded. The staging browser test fixes arrival order at the transport layer. The local PostgreSQL tests separately verify concurrent database lock waits.

| Application | Definition revision | Combo price | Included units | Included unit price |
|---|---:|---:|---:|---:|
| `combo-app-dacfce70-b63d-4930-9ef8-b30d841f8d6d` | 15 | ₹25 | 1 | ₹0 |
| `combo-app-4b0fcb68-6f73-48c4-bb8c-c675d145fbc9` | 17 | ₹25 | 1 | ₹0 |

The open tab displayed ₹50. Rejection used the current tab revision, preserved both applications and included lines, and closed the tab without a bill. Before cleanup the item had two physical units and zero stock movements.

## Cleanup

The final archive left the fixture combo inactive. Its inventory article had one recorded two-unit cleanup adjustment, returned to zero stock and was archived. The primary snapshot stayed at v808 throughout candidate availability, recovery, tab acceptance and cleanup. [Staging observations and IDs](combo-availability-staging-observations.json)

The staging staff manager deactivated the disposable Admin and Receptionist and removed their local credential file. A separate database read verified both profiles and their org-primary memberships inactive (Admin `5dd71047-0259-4add-83f5-acc9a3da0078`, Receptionist `5736df65-fcec-47bd-b272-753d03002cbe`).

# F07 startup staging acceptance

On 27 November 2026 at 15:08:49 IST, Cloudflare deployment `ef857606-f706-4576-939c-e0cb0ed0be32` assigned 100% of `gp-management-staging-pages` to version `37d8c879-c444-400e-99b9-322d2b0120dc`. The previous version was `c56f35ff-97cf-4844-80db-a15da0307f93`. Clean build `efc3995` reproduced the previous staging bundle byte-for-byte. The served candidate HTML and `index-BZmkZK_V.js` matched reviewed commit `45babd6` built with the same staging configuration. The asset SHA-256 was `96b555bc089c1765f80ef278a4f6171379815843defb4a74739b40ac50fc9000`. The rollout changed frontend assets only.

## Operator timings

Three serial matched trials per journey and version used the same staging data, Admin and desktop Chrome environment. Every login checked the served module, staging origin and database identity. A usable floor displayed Online and Synced, and a station's Start or Manage control passed Playwright's actionability check. Fresh sign-in starts at the Sign In click with credentials filled. Cold restore starts at navigation in a new browser context with previously authenticated storage. Warm reload reuses the cold-restore context and browser cache. Timings include authentication and UI work where applicable. Staging was a shared online service and these were sequential deployments.

| Journey | Baseline floor times (ms) | Candidate floor times (ms) | Median floor, before → after | Median bootstrap, before → after |
|---|---|---|---|---|
| Fresh sign-in | 4861 / 3847 / 3839 | 5371 / 3353 / 2870 | 3847 → 3353 ms | 2291 → 1430 ms |
| Cold restored launch | 3602 / 3121 / 3118 | 2206 / 2722 / 2689 | 3121 → 2689 ms | 2184 → 1422 ms |
| Warm reload | 2363 / 3233 / 2913 | 1914 / 1862 / 1876 | 2913 → 1876 ms | 2087 → 1257 ms |

The first candidate sign-in was slower than all three baseline sign-ins. These samples support the observed median improvements and request reductions. They cannot establish mobile or production tail latency.

At the cold-restored median, encoded REST bytes transferred by readiness decreased from 183,292 to 174,433 (medians calculated independently). These are Chrome network transfer measurements for completed nonzero REST transfers, including response headers. Telemetry separately measured 682,948 bytes for the serialized application data on every matched boot, with equal collection counts. All tested startups requested only id, version and updated_at from app_state. The candidate still waits for complete authoritative data before enabling the floor. An earlier baseline on the preceding QA dataset led to this fix after the customer directory was the final response on all six fresh/cold starts.

## Data, reports and recovery

- Staging returned 1,529 customer IDs to each boot. All were unique and matched an independently paginated database read. Both versions rendered 1,529 Customer Profiles entries. The candidate used two directory GETs and the previous version used four. A named historical QA customer opened with billed visits.
- The historical previous-dues bill BILL-20261127-026 remained searchable. The financial report showed identical four overview KPIs, and the backend Inventory Report loaded with identical item and movement table contents. The complete gateway-level record comparison has separate [parity evidence](startup-parity.md).
- An independent Receptionist disconnected with a confirmed subscribed realtime socket. An Admin started an exact synthetic game while the observer was offline and moved its start to 26 hours earlier, verified through the staging database. The disconnected observer still showed its previous available station. On reconnect the occupied station reappeared in 3811 ms on baseline and 2295 ms on candidate, with one example per release. After another reload, the Receptionist could open Manage on the prior-day game. Each QA session closed once on a fully discounted bill, with zero payment rows, respectively BILL-20261127-027 and BILL-20261127-028.
- The first diagnostic used an incorrect offline-label locator and exited before creating a fixture. Baseline cleanup also needed two locator corrections before submission. The Admin verified the exact still-open fixture and issued its single cleanup bill. The candidate completed the full workflow and cleanup in one run. Postflight verified both temporary staging roles inactive and removed their credential file.

[Per-trial transfer counts, timings and page comparisons](startup-staging-observations.json) preserve the measurements without customer names, raw rows or credentials.

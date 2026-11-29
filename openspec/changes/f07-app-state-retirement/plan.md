# F07 · Retire full application state
Proposed 27 November 2026. Reviewed source baseline 9796d7f. Implementation and release decisions are pending.

## Production findings · 27 November 2026

The [served asset receipt](production-frontend-2026-11-27.json) matches the retained production rebuild of c0e0d21 byte for byte. Use that Git revision to assess runtime changes. The F07 branch inventory below describes an older implementation.

| Journey | Production-matched source and observed evidence |
|---|---|
| Startup | Normalized bootstrap reads app_state metadata (id, version, updated_at). Its overlay loads config, catalog, combos and live data. The second group loads bill/payment history, expenses, stock movements, recent audits and customer directory before returning the snapshot (src/dataGateway/normalizedGateway.ts:324). Measure the cost of these dependencies on the floor's critical path. |
| Realtime | Compiled normalized realtime flag is on. October production metadata confirmed operational_events publication. Current publication and actual client traffic require readback. |
| Issue, adjust and recover | Compiled financial-v2 selection routes to commit_checkout_bill_v2 and commit_financial_adjustment_v2. Recovery can query get_financial_mutation_result. September production reconciliation found 44 committed checkouts and seven adjustments and verified installed v2 entry points free of app_state references. The 27 November dashboard showed ten HTTP 200 checkout-v2 POSTs in the displayed last-24-hours results. A read-only catalog query confirmed that the installed checkout, adjustment and result-recovery bodies each contain no direct app_state reference. |
| Operations and administration | September production logs showed five commit_admin_data_change timeouts and two hop_session timeouts. An admin stack identified the app_state UPDATE. Hop touched the snapshot but its slow statement was undetermined. On 27 November the installed admin and hop bodies still referenced app_state and their hashes matched the September closeout. Current latency and transitive helper costs still need measurement. F03 is independently scoped. |

The twelve enabled flag names are in the receipt. Standalone normalized config, catalog and combo flags default false in this source; normalized bootstrap explicitly requests all three. Do not use the migrated machine's environment file to infer compiled settings.

## Older F07 branch inventory · 9796d7f
| Entry point | Dependency and consequence |
|---|---|
| App startup and login | App.tsx:216 parses the local snapshot. useAppSync.ts:137 and App.tsx:1652 load the remote snapshot on session restore and explicit login respectively. backend.ts:232 reads profiles and the primary JSON row. AppData (types.ts:381) spans 18 collections/settings. Profiles are separately authoritative. |
| Live device sync | backend.ts:317 subscribes to the primary row, refreshes profiles and converts the received JSON to an application snapshot. useAppSync.ts:214 consumes it. App-level save and conflict ordering depend on the row version. |
| Ordinary edits and operations | App.tsx:949 and :966 feed autosave or a blocking commit. useAppSync.ts:229 handles local persistence and :247 remote autosave. App.tsx:1038 flushes queued operations, :1075 reloads/rebases on conflict. backend.ts:255 replaces the sanitized document conditional on its version. |
| Hop and issue bill | App.tsx:2955 and :3318 read a fresh snapshot. Hop saves at :2988. Issue waits for pending operational work, saves at :3816 and uses bills/payments for receipt output at :3830. These are distinct business commands. |
| Permissions and recovery | App.tsx:4346 reads current state during a permission change. Retry at :5235 can submit previously captured state against a later version. Local cache, pending operations, startup inventory migration (:568) and user permissions require explicit replacements. |
| Browser computation | The root clock ticks every second (App.tsx:222, hooks/useClock.ts:8). Root-level history scans, inventory reporting and customer analytics (App.tsx:649 onward) can run while other pages are visible. Time these independently of network traffic. |

The June baseline in ../supabase-normalized-rpc-migration/baseline.md recorded 2,501,760 stored bytes. Current wire sizes, latency and deployed code are unknown. The exact-commit interactive atlas is in test-artifacts/f07-code-atlas/explorer.html. Search public.app_state and trace backend callers. The graph describes static relationships. Dynamic SQL and callback targets require direct review.

## Proposed data boundaries
| Screen or workflow | Read on entry or selection | Update after a change |
|---|---|---|
| App shell and floor | Current identity, permissions, venue configuration, station occupancy and open session summaries, including sessions from previous business days | Targeted station/session events. Keep ticking timers local to visible cards. |
| Session, hop and customer tabs | Selected session or tab, pauses, carried charges, linked session chain, reserved items and applicable pricing snapshots | Session/tab commands return affected records, including both sides of a hop and changed availability. |
| Sale and checkout | Searchable sellable catalog, selected customer/open dues, selected billable items and current prices or locked rates as applicable | One authoritative issue transaction returns bill ID, receipt fields, settlement and stock effects. Retrieve a receipt independently by bill ID after reload. |
| Bill register and customers | Filtered, cursor-paged register, customer search, selected customer's detail, open balances regardless of age | Refresh affected detail, balance and register entries. Preserve older bill search and receipt reprints. |
| Inventory, reports and dashboard | Item availability, paged movement history, date- and business-day-scoped aggregates for the visible panel | Invalidate affected item and reporting period. Exports request their complete selected range independently of the page cursor. |
| Settings, users and expenses | Authorized settings, profiles or expense period/templates for the active view | Scoped writes with server-side permissions and targeted invalidation. |

## Delivery sequence and exit criteria
1. **Identify the running baseline.** Match deployed frontend build, feature flags, installed function definitions, table policies and realtime publications to source. Compare staging separately. Original checkout 345b34a contains phase1 backfill/parity, page gateways, phase4 operational RPCs, phase5 checkout, phase6 events and phase10 financial v2. Phase5 still locks and updates the primary blob. Phase10 has a scoped checkout path with prerequisite flags. Record active, available and missing paths per operation, including fallback and SQL helpers. Port only verified gaps to the agreed base. F03 remains independently tracked.
2. **Measure the operator journeys.** Capture cold/warm login to usable floor, issue click to durable bill, receipt display, time to reuse the table and visibility on a second device. Record p50/p95, request/response and realtime bytes, query count, version conflicts, retries and browser main-thread time. Compare equal data, devices and network at representative and enlarged history sizes. Reuse the existing proposed budgets of under 10 KB per common command request and under 25 KB per affected screen update. Set timing targets from the measured baseline before rollout.
3. **Establish authoritative records and shadow reads.** Reuse verified normalized tables, keys, RLS and indexes. Backfill or reconcile from a consistent version, account for intervening writes and verify per-ID links, amounts, open/closed status, stock and business-day attribution. Keep legacy IDs, historical rate/discount snapshots and receipt details. Shadow sampled reads in staging, including closed history and pre-migration data. A missing page slice must never serialize as an empty collection into a full snapshot.
4. **Bound reads and rendering.** Start with register/history and an independently loadable floor. Introduce per-view loading, stale/error and refresh states. Cache by venue/user/role and query, clear on logout or role change. Fetch detail on selection and keep active drafts across invalidations. Move report derivations off the floor's one-second render path. Verify partial fetch failures, local-only mode, customer search, exports and prior-day open sessions. Page reads may switch independently while the source of truth stays coherent.
5. **Move writers by transaction.** Inventory every app, admin, script and database writer before switching authority. Migrate session/tab/stock operations first, then checkout, settlement, voids and replacements. Use stable operation IDs, concurrency checks and transactional updates. Issue must atomically close the correct session/tab, release the station, post stock, bill, payments/dues and audit, and return canonical receipt data. After a timeout look up the operation result before another attempt. Drain or reconcile outstanding local operations and fence old clients before enabling normalized-only writes. Publish compact change IDs with versions; deduplicate and refetch on gaps or reconnect.
6. **Prove retirement and recovery.** In staging test with legacy access disabled, two operators contending for a station or final stock, concurrent issue, timeout after commit, reconnect, device restart, hop continuation, split/partial payments, historical receipt reprints, adjustment/reversal and archived items. Compare bill lines, totals, balances, quantities, audit records and cross-device floor visibility. Verify routine startup, billing and background jobs produce zero legacy reads, writes and subscriptions, including server-side helpers. Compare latency/bytes with step 2. Rehearse rollback: a read flag is reversible only while its source remains current. After normalized-only writes, use a compatible forward fix or quiesce writers and rebuild and verify legacy state before restoring its writer. Keep a point-in-time backup with a tested restore and agreed retention window before archival or removal.

**First proposed change after the busy-window comparison:** investigate and specify the hop command on c0e0d21. Six committed hops took 3.37–7.59 seconds over seven days, including two on the busiest day; no admin commit events were recorded. First isolate snapshot cost in staging. See the [draft specification](hop-spec.md) and [tracker](tracker.md) for evidence, limitations and acceptance criteria.

The [retirement specification](retirement-spec.md) records the production catalog inventory, read/write ownership, ordered migration and recovery criteria. [Staging timing evidence](staging-hop-timings.md) confirms the hop patch and rewrite as the first implementation target.

## Current handoff
The first server-owned operation is implemented on codex/f07-slowness and exercised against staging. See [staging acceptance](hop-acceptance.md) for the actual contract, measured outcomes and rollout gates.

## Next performance measurements after hop
Bill closing and app startup are explicit priorities following the operator's report. See [the two journey definitions and acceptance criteria](retirement-spec.md#operator-performance-priorities-after-hop). Measure both before choosing the next performance fix.

Vipin selected Issue Bill first. [The Issue Bill staging specification](issue-bill-spec.md) covers the scoped browser draft, game-only refresh and acceptance. Startup remains a separate measurement priority.

The [startup specification](startup-spec.md) and [full snapshot parity evidence](startup-parity.md) cover the first startup release. It retains complete operator data and compatibility version metadata, reduces required requests, and moves report-only work off the floor. See the [tracker](tracker.md) for shared staging acceptance and any subsequent promotion.

### Existing catalog item editor

Implementation `5fe61fb` on `codex/f07-slowness` moves the existing-item form to `commit_inventory_item_edit` under `VITE_BACKEND_NORMALIZED_CATALOG_EDIT`. The mutation contains one item ID, its revision when the form opened, the edited fields, and an optional expected and intended quantity. The server owns the item, its variants, any added category, the audit and the change event in one transaction. Browser reads fetch an item and its variants together. One row version orders physical stock updates as well as metadata changes. A separate catalog revision lets a price edit proceed when a concurrent sale changes only stock.

The generic admin RPC still owns creating an item, restocking, archiving and restoring. On adopted items, its compatibility guard checks the catalog revision and expected stock. Unversioned terminals must refresh before editing those items. The [tracker](tracker.md) records rollout state, timing and rollback requirements. [Staging acceptance](catalog-edit-staging.md) covers the operator workflow and mixed-writer behavior.

### Restock and Deduct / Adjust

The [manual movement specification](manual-stock-movement.md) moves these two admin actions from the generic snapshot writer to a transactional delta command. Staging acceptance measures both signed-in operators and reconciles physical units, signed history, checkout effects and idempotent replay. Production promotion requires a separate decision. Catalog creation, archive and restore continue through the generic admin path. [Staging measurements](stock-movement-staging.md)

The next inventory operation after Restock and Deduct is [Archive and Restore](inventory-availability.md). Qualify the open-work race, durable retry and both operator views in staging before production approval.

After Archive and Restore, qualify [New Item](new-item.md) in shared staging, covering exactly-once creation and a connecting operator adding it to a tab.

The next operation after New Item is [Create and Edit Combo](combo-definition.md). Qualify both save paths together and verify existing and subsequent applications on an open tab.

**Follow-up after combo definition saves.** Applying a combo to an open customer tab updates its server revision. The applying terminal can display the new lines before its cached revision catches up. In staging an immediate Reject correctly conflicted. Compare the actor's code and timing on the previous build, then specify how Apply should acknowledge the committed tab revision before its next guarded action. Acceptance should include immediate Apply → Reject, two operators editing concurrently, and preserving genuine conflicts. The separate Combo Archive/Restore writer still needs its own baseline and migration.

Next staging qualification: [Combo Archive and Restore](combo-availability.md). A transition must preserve both legacy and normalized recipe read paths. Availability ownership is independent of full-definition ownership, so toggling a pre-migration combo must not promote incomplete compatibility JSON to the authoritative recipe.

After Combo Archive and Restore reached production, the [Apply Combo acknowledgement specification](tab-combo-acknowledgement.md) became the active staging task. Measure immediate rejection on the previous build, then verify that the applying operator can use the exact committed revision while a competing operator's unseen changes still require review. [Baseline and staging results](tab-revision-staging.md)

After Apply Combo acknowledgement reached production, move [one-off expense Add and Delete](one-off-expenses.md) off the generic snapshot writer. Compare the same report windows and two signed-in operators in staging.

After one-off expenses reached production, qualify [recurring template Create, Edit and January backfill](recurring-template-commands.md), including the separate lifecycle and override writers that must remain compatible.

Recurring template Create, Edit and January backfill completed [staging qualification](template-staging.md). Before any production release, use the existing pre/post laptop and mobile sync checks. Subsequent retirement work can address Activate/Deactivate, Delete and monthly overrides, including deletion racing with an override.

Final staging build 99cd7f8 passed the additional missed-final-event qualification. [Evidence and measured quiet-check cost](template-staging.md).

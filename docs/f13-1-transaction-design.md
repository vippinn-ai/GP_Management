# F13.1 | Sunday opening at 10 AM IST

Status — proposed architecture after the owner interview. No release clearance. Baseline 0486ba8. Preserve the separate F13 trials, F17 POS and F18 branding work.

## What the cashier sees

Three tills can work at once. The owner and support can watch remotely. Six connected users are a workload example, not a cap. Require independent staff identities. All tills show the whole floor and food tabs.

When A rejects Pool 1, show “Confirming rejection…” on Pool 1. A can use Pool 2 immediately. Release Pool 1 for reuse only after the server confirms. If the response disappears, look up the original action automatically. Never mark a table free merely because a request timed out. If the server refused it, restore the current table with the reason. Apply the same rule to food tabs. If connectivity is lost, show a clear offline banner and stop all transactions until reconnection and recovery. Distinguish an unavailable service from a disconnected device.

Each receptionist can run games and food. Ownership follows the customer through a hop. Independent tabs stay separate. A manager or admin can intervene or transfer selected open sessions and tabs at shift change. Preserve the starter, transfer history, issuer and collector independently. Any receptionist can settle an issued outstanding bill. Preserve existing restrictions for refunds, replacements and voids. Manager inventory and combo editing requires an explicit permission change from today's admin-only access. Keep cashier catalog edits off.

## Evidence and limits

The public production JS digest matched the F02 release. Its switches enable financial V2, normalized startup and operational writes. The inspected bundle did not enable the newer F07 rejection, hop and inventory switches. Cached tills can differ. In the production function definitions six routines directly reference public.app_state.

| Action | Current route and consequence |
|---|---|
| Reject game or food tab, hop game | reject_session, reject_customer_tab and hop_session use the shared document. Their commit_* successors exist. |
| Create, edit, archive and restore items or combos, record stock movements | The older frontend branches use commit_admin_data_change, which accesses the document. Dedicated functions exist. Check the tax wrapper and older client entry points too. |
| Issue or replace bill, settle, write off, refund or void | V2 checkout and adjustment have no direct reference. Legacy commit_checkout_bill and commit_financial_adjustment do. |
| Start, pause, resume, edit live details, frame actions, food lines and combo application | No direct reference identified in primary routines. Check dependent triggers and reads separately. |
| Startup and conflict recovery | Normalized startup reads app_state metadata and loads multiple other datasets. A large refresh can be expensive even without the document. |
| Edit customer profile | Changes to related sessions, tabs or bills can fall outside the admin patch and reach the disabled full-save fallback. Cover this path separately. |

Read-only production statement statistics at inspection showed one hop_session at 5,523 ms, six starts with a maximum of 1,217 ms, three V2 checkouts with a maximum of 1,201 ms and one V2 adjustment at 138 ms. These are statement execution times for retained authenticated calls. The time window is unknown. There was no rejection sample. No causal attribution to size, locks or network is possible from these figures. The separate historical F13 staging issue took 11.46 seconds through last display despite zero browser app_state requests.

Code anchors in src/App.tsx include syncOperationalQueue, commitCriticalOperationalChange, rejectSession, commitAppDataChange and the role checks around line 1320. See src/dataGateway/{featureFlags,rpcClient,normalizedGateway}.ts and supabase/{phase4-reject-rpcs,phase6-admin-data-change-rpc,phase10-financial-v2-rpcs,f07-session-rejection}.sql. F17 at 9b1ac36 demonstrates local ownership. Hosted enforcement remains open.

## Architecture decision

Use one server transaction per business action in the existing Supabase PostgreSQL database. Reuse verified financial rules, mutation receipts and dedicated commands. Replace the browser-wide serial queue for critical operations. No database migration to another provider, separate API server, hosting upgrade or venue hardware is needed to evaluate this first.

1. Send the smallest intent with a unique action ID and expected record revision. Persist only the recovery information required across a refresh, scoped to venue and operator. No offline trading. Separate unrelated requests. Disable only the affected controls and protect shared resources on the server.
2. Authenticate the actor on the server. Check venue, role, active ownership, current revision and business rules inside the transaction. Serialize conflicting changes on the affected records in a consistent order. Protect station occupancy, hop chains, last stock unit and outstanding balances even across browsers. Avoid a venue-wide lock. Enforce the same rules for dashboard, POS, legacy calls and direct writes. Old clients must refresh if they cannot comply.
3. Commit the business changes, financial and stock entries, audit, original action result and durable change notification together. Preserve existing rounding, taxes, reservations, frames, discounts, combos and bill numbering. Print only a confirmed bill. Reprinting must never issue a second bill.
4. Return the confirmed changes directly to the submitting till. A timeout is an unknown result. Query by action ID and resume safely using the same ID and identical intent only when deduplication is guaranteed. Reject ID reuse with different inputs. Distinguish a business refusal from an uncertain response. If recovery cannot establish the outcome, isolate that item, show a reference for the manager and never silently discard it.
5. Notify authorized screens about affected records only. Apply newer revisions, ignore duplicates and repair missing updates on reconnect, focus and bounded periodic comparison of active records. Include closures, transfers and deletions. Never depend on delivery of a single live notification. Keep historical reports and unrelated data out of cashier confirmation.
6. For transfer, validate the selected owner and revisions under lock. Record former owner, new owner, authorizer and time. Refuse stale edits from the old till. Route unassigned existing work to manager review. Keep issued bills collectible by all authorized cashiers, with balance checked atomically.

Square uses [order versions](https://developer.squareup.com/docs/orders-api/manage-orders/update-orders) and [safe retries](https://developer.squareup.com/docs/build-basics/common-api-patterns/idempotency). Stripe Terminal distinguishes [pending and completed actions](https://docs.stripe.com/terminal/payments/collect-card-payment?terminal-sdk-platform=server-driven). PostgreSQL supports [row locking](https://www.postgresql.org/docs/current/explicit-locking.html). Supabase supports [targeted broadcasts](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes). These are design references, not guarantees of venue performance.

### Alternatives

- A dedicated service near the database becomes useful for external orchestration. Adding one now introduces another request boundary and still requires database safeguards.
- Changing database provider would require requalifying transactions, access controls and data migration. No evidence yet warrants that cost.
- The separate venue server requires local hardware, backups and remote replication. Offline trading is outside the agreed scope.
- The organization is Free. Production is in Sydney and staging in Singapore. Compare database execution, browser time and remote display separately before evaluating Mumbai or more compute. Staging latency cannot certify production. Check [regions](https://supabase.com/docs/guides/platform/regions) and [pricing](https://supabase.com/pricing) before any purchase.

## Delivery and evidence for a release decision

1. Start with one complete rejection and restart on two independent tills. Include food rejection and hopping next. Prove authorization, lost-response recovery, unrelated work and observer updates together. Verify the deployed build switches and actual invoked routines. Do not simply flip all flags.
2. Extend that pattern to the other critical flows. Integrate the F17 POS and dashboard against the same server rules in an isolated checkout. Reuse existing regression coverage for pricing, billing, stock and receipts. Keep F18 themes optional. Preserve earlier tests and results and rerun affected checks for the combined build.
3. Rehearse the following with independent logins, realistic history, three cashier browsers, manager and remote observers. Include a busy stretch with overlapping work, varying the order of actions. Use no fixed repetition count. Investigate slow cases and repeat the affected scenario after correction.

| Scenario | Evidence required |
|---|---|
| A rejects Pool 1 while working on Pool 2. B tries to reuse Pool 1. | Only Pool 1 waits. Exactly one close, one valid restart and no stale occupancy. |
| Game hops to drinks, manager transfers during an edit, old cashier tries again | Ownership follows the hop and transfer. Old edits are refused. One consolidated bill. Separate tabs remain separate. |
| Concurrent sales of the last item, combo change and stock adjustment | Valid reservations, quantities, price snapshots and audit. No overselling or duplicate deductions. |
| Concurrent checkout and two cashiers collecting the same pending balance | One valid issue, correct balance and collector. No duplicate collection. Check physical receipt and reprint. |
| Drop the reply after commit, refresh mid-action, miss a notification and disconnect | Recover the original result without another charge or stock change. Block offline transactions. All screens converge. |
| Simultaneous billing while manager monitors and transfers a shift | Dashboard and POS agree. No cross-owner writes or unrelated blocking. |

Measure click to confirmed result and click to correct display on each affected screen separately. Record slowest cases and the fraction within three seconds, plus server duration and recovery time. Treat three seconds as the normal connected target. Explain outliers and report interrupted cases separately. Reconcile bills, payments, balances, stock, audit and ownership against starting records. Never trade correctness for a faster display.

Before Sunday at 10 AM IST, review physical POS and printer evidence, old-client handling, outstanding actions, backups and rollback compatibility. A rollback must preserve newly committed sales and ownership protections. Unresolved financial, permission or recovery defects block recommending launch. If only the POS interface is unready, consider the existing dashboard only after the same server protections and workflows are verified. Otherwise report the gap to the owner. No public push, staging deployment or production change is authorized by this document.

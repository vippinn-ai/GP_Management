# F13.1 | Implementation and launch tracker

**Current work** — [Hosted POS on staging](https://gp-management-staging-pages.breakperfectgaminglounge.workers.dev/) is deployed with the F13.1 database. See [database tests](#staging-results) and [hosted checks](#hosted-frontend--19-dec-ist). Production is unchanged. **Release status** — not cleared. Sunday 20 December 2026, 10 AM IST is the business opening. [Design and interview decisions](f13-1-transaction-design.md). Local branch codex/f13.1-design starts at 0486ba8.

Checked tasks have the evidence recorded below. Local implementation, hosted verification and physical checks are separate. Append discoveries and decisions to the log and add new work to the appropriate checklist. Keep earlier evidence even if a decision changes.

## M0 | Baseline
- [x] Record ownership, shifts, hopping, settlement, offline behavior, receipt confirmation, POS priority and timing expectations.
- [x] Trace full-document routes, inspect public build switches and production function references, and compare infrastructure options.
- [x] Preserve F13, F17 and F18 separately. Identify existing tests to reuse for the first change.

## M1 | Reject and restart safely
- [x] Trace game and tab rejection, queue blocking, lost acknowledgements, recovery and local persistence.
- [x] Define an explicit hosted configuration that selects dedicated rejection and hop commands and prevents accidental fallback to the shared document.
- [x] Prove configuration and command routing locally for both games and tabs, including a missing revision.
- [x] Dispatch venue-scoped rejections outside the ordinary batch and suppress duplicate submissions for the same record locally.
- [x] Replace dashboard controls with a record-specific status. Disable both food tab selectors for pending rejections. Prove the unaffected station remains available in the dashboard component.
- [x] Keep a confirmed closure over a stale open row in gateway snapshots and allow a new record for the same table.
- [x] Persist original identity before dispatch. Restrict recovery to the original operator and venue. Retry one transport failure using the same intent.
- [ ] Verify the full application with a delayed reply while the cashier works on another order. Confirm all navigation paths honor the pending state.
- [ ] Reconcile readback failures after a successful write and repeated timeouts without operator intervention. Verify the server receipt after refresh and reconnect. Avoid stale alerts after sign-out.
- [x] Hold incomplete pre-upgrade intents for review without replay or optimistic changes.
- [ ] Reconcile pre-upgrade queued actions with missing revisions before cutover. Do not manufacture revisions or silently discard them.
- [x] Use three separate Chrome contexts with a controlled gateway for delayed confirmation, lost response, unrelated work, retries and observer refresh.
- [x] Verify serial start, occupied table refusal, rejection, restart, old receipt replay and checkout using the isolated database.
- [ ] Exercise rejection, restart, stale updates, lost reply and concurrent work using independent tills. Check audit, stock and table availability.

## M2 | Server permissions and shifts
- [x] Add local parent and child guards, authenticated owner columns, and manager review for unassigned orders.
- [ ] Inventory all write entry points and audit fields. Map existing open orders to verified owners and flag unassigned ones.
- [ ] Enforce actor, venue, ownership and version on all writes, including legacy paths. Keep the entire floor visible.
- [x] Implement server transfer, shift controls and continuation inheritance. Verify the transfer ledger and linked food tab in an isolated database.
- [ ] Verify the same transfers, manager exceptions and continuation workflows from hosted tills.
- [x] Verify another receptionist can settle once and retain collector identity in the local database.
- [x] Extend manager access on six dedicated inventory and combo routes and the restricted item tax wrapper. Verify creation and restock, cashier denial and legacy admin denial.
- [x] Exercise six dedicated catalog functions and the tax wrapper in the isolated fixture.
- [x] Verify the six dedicated catalog routes on staging and assign an existing tax category on item edit.
- [x] Verify cashier denial, manager POS transfer, competing starts and concurrent rejection versus transfer on staging.
- [ ] Check legacy access, manager exceptions and direct database privileges across the remaining paths.

## M3 | Remaining transactions
- [ ] Replace global waiting for start, pause, resume, lines, frame and hop actions with record-specific confirmation. Preserve order where actions depend on each other.
- [x] Verify food reservations, deletion, duplicate delivery, stale rejection and release in serial SQL.
- [ ] Cover inventory creation, edits, availability, reservations, movement, combo definitions and tax assignments with dedicated writes. Check customer profile fallback.
- [ ] Confirm checkout and adjustments before printing. Preserve numbering, money, taxes, rounding, discounts, payments and audit. Verify reprint and outstanding balance races.
- [x] Add a browser-offline banner and stop new work through the shared hosted write guard and dispatcher.
- [ ] Verify all write paths, including direct calls and service outages that leave the browser online. Recover uncertain actions on reconnect without offline replay of new sales.

## M4 | Screens and integration
- [ ] Deliver targeted changes, repair missed events, ignore stale revisions and reconcile closures without reloading history.
- [x] Combine F17 POS with dashboard and the opt-in hosted profile. Resolve four conflicts and run all six F17 browser suites.
- [x] Verify manager POS and two cashier dashboards against staging, with a missed live event, dropped replies and reload after commit.
- [ ] Verify hosted F17 workflows, station reuse and role restrictions with independent terminals. Defer optional themes.
- [ ] Verify cached client upgrades, old pending actions, reconnect and remote monitoring.

## M5 | Evidence and release decision
- [x] Run local regressions and both builds.
- [x] Run three concurrent staff actions and an independent observer read against the staging database.
- [ ] Rehearse launch volumes on independent devices with remote observers. Capture cashier and last-screen timings separately against three seconds. Investigate outliers.
- [ ] Reconcile every affected balance, bill, stock movement, ownership transfer and audit. Check actual tills, receipt printers and shift changes.
- [ ] Review backups, compatible rollback and remaining risks. Record explicit environment approval before any deployment. No public push or production changes in this workstream.

## Activity log | IST

- 19 Dec 02:24 — Created tracker before implementation. Baseline evidence is in the design. Start with existing sessionRejection tests for games and tabs, plus gateway tests. No environment changes.
- 19 Dec 02:25 — Traced the serial loop in src/App.tsx and revision-based routing in src/dataGateway/rpcClient.ts. The two existing SQL rejection handlers retain command identity and check the actor and fingerprint. Existing recovery already rebases interrupted commands. The offline dependency install lacked the CLI download. Installed the locked dependencies with npm ci without changing the lockfile.
- 19 Dec 02:26 — Added the opt-in VITE_BACKEND_TRANSACTION_PROFILE=f13.1 switch in src/dataGateway/featureFlags.ts. It selects game rejection, food rejection and hop together and validates normalized prerequisites. The gateway refuses missing revisions on these routes. Leaving the profile unset preserves the previous flag selection. The public application has not been switched over.
- 19 Dec 02:27 — Added src/rejectionDispatch.ts and wired it into src/App.tsx. Commands retain the existing durable queue format. A separate in-flight set prevents the ordinary batch or a realtime rebase from starting the same rejection twice. Only transport errors with no RPC code get one automatic retry. Business refusals and unverified results do not trigger a new transaction. The previous serial queue remains for other operations. This is an incremental local change.
- 19 Dec 02:28 — Scoped recovery by operator and venue, required local persistence before dispatch and added browser-offline handling. Updated dashboard and food-tab controls. First suite run failed because Node 26 supplied an unusable localStorage. Reran with NODE_OPTIONS=--no-experimental-webstorage to use browser test storage. All 787 tests then passed. No tests skipped.
- 19 Dec 02:29 — Added a dashboard rendering check for Pool 1, Pool 2 and a food tab. Added gateway regression coverage for stale session and tab snapshots after confirmation, including a new order at the same station. Files are src/panels/DashboardRejection.test.tsx, src/rejectionDispatch.test.ts and src/dataGateway/dataGateway.test.ts.
- 19 Dec 02:30 — Final local suite passed 790 tests across 91 files. F13.1 TypeScript and Vite build passed with a bundle size warning. No hosted credentials used for the build. No staging or production writes, public push, hardware checks or performance claims. A browser rendering test and mocked gateway calls do not establish independent-terminal behavior.

## Reproduce the local checks

Run in this worktree with dependencies installed. This build checks compilation only. It has no deployment step.

~~~sh
NODE_OPTIONS=--no-experimental-webstorage npm test -- --run
VITE_BACKEND_TRANSACTION_PROFILE=f13.1 \
VITE_BACKEND_NORMALIZED_BOOTSTRAP=true VITE_BACKEND_NORMALIZED_LIVE_READS=true \
VITE_BACKEND_NORMALIZED_REALTIME=true VITE_BACKEND_RPC_OPERATIONAL_WRITES=true \
VITE_BACKEND_RPC_FINANCIAL_WRITES=true VITE_BACKEND_FINANCIAL_RPC_V2=true \
VITE_BACKEND_NORMALIZED_BILL_HISTORY_READS=true VITE_BACKEND_NORMALIZED_REPORT_READS=true \
VITE_BACKEND_INVENTORY_REPORT_READS=true VITE_BACKEND_NORMALIZED_CUSTOMER_SEARCH_READS=true npm run build
git diff --check
~~~

### Continued implementation · 19 Dec IST

- 02:32 — The native PostgreSQL test cluster could not allocate shared memory even outside the sandbox. Left system settings and other processes untouched. Added a temporary PGlite dependency for isolated, serial SQL verification. Separate simultaneous database connections remain a release check.
- 02:33 — Integrated F17 source and local checks from 9b1ac36 in this isolated worktree. Combined the pending rejection and read-only rules in four overlapping sections of App and Dashboard. Original branches unchanged. Hosted POS activation still requires verified ownership.
- 02:34 — Existing start audit rows accept client-supplied user IDs. Do not automatically trust them for historical ownership. Preserve existing data and require manager assignment for unverifiable open orders. Check session and tab parents, items, combo applications and pause logs at the database boundary.
- 02:35 — Local SQL candidate supabase/f131-order-ownership.sql adds an authenticated owner to games and tabs and protects parent and child writes. The transfer command checks venue, recipient, revision and actor, includes linked games and records an audit and targeted event. Ran scripts/verify-f131-local.mjs twice against a blank database during development. Serial checks cover owner spoofing, direct updates, manager transfers, old owner, wrong venue, inactive recipient, linked games, duplicate command IDs, repeated receipts and unavailable app_state. Native lock races remain unverified.
- 02:37 — Wired the hosted profile to server owner columns, manager transfer controls and F17 POS. Removed the global saving flag from POS controls. Enabled the dedicated inventory and combo routes in the opt-in build only. Corrected an initial TypeScript error on the dynamic projection and POS props. Build and 790 unit tests passed locally.
- 02:38 — All six existing F17 suites passed, 67 scenarios in Chrome against local fixtures. These include billing, settlement, food, stock, stale saves and access. The new scripts/f131-browser.mjs also passed with three isolated browser contexts and controlled delivery. Pool 2 could open while Pool 1 waited, another cashier rejected food, one dropped reply replayed the identical command ID, and the manager saw both closures after delivery. The fixture simulates the gateway. It does not measure hosted latency or independent database lock contention.
- 02:40 — Added the limited manager catalog migration and verified it installs twice. Corrected the test fixture's missing inventory creation audit field and required zero discount amounts. Verified manager creation and restocking, replay without duplicate stock, cashier denial and rejection of manager access to the generic tax/admin route. The existing V2 settlement accepted a second cashier, recorded that collector and kept exactly one payment on replay and a stale second attempt. These were serial tests using the selected dedicated F07 functions and V2 base schema, not a production clone.
- 02:42 — Added per-order scheduling for hosted operational writes in src/orderDispatch.ts. Different games and tabs can dispatch independently. The same order waits behind its earlier action. Catalog and non-order changes still share a lane. Financial confirmation keeps the existing checkout overlay until a verified result.
- 02:43 — Added server reads for exact actor, action ID, audit and order evidence. Four bounded read-only recovery checks plus focus and reconnect checks leave unknown results visible. Primary notifications still drive the live floor. A secondary 8–10 second active-version check fetches changed orders only. Silent missed delivery can exceed the three-second target. SQL and unit checks covered receipt identity, wrong actor and precise timestamp differences. 796 tests and the build passed.
- 02:44 — Added a dedicated admin profile edit with original-value checks, idempotent receipt and linked session, tab and bill updates. Verified permissions, stale edit refusal and linked values in the local fixture. An admin profile edit still refreshes the normalized snapshot after confirmation. Also revoked direct browser writes to membership, accounting and audit evidence in the candidate migration.
- 02:48 — Extended the SQL fixture to call actual start, rejection, restart and V2 checkout functions. Corrected the early-reuse assertion to match the existing “started on another device” refusal. The earlier receipt replay left the new session intact. Wrong-owner checkout rolled back and owner checkout produced one payment.
- 02:49 — Extended the Chrome scenario with an offline banner, failed food readback after commit, receipt lookup and a manager transfer reflected on the dashboard and POS. Pinned the selected revision so a changed order now requires reselection. All passed with the controlled gateway. Changed the missed-event fallback from 8–10 seconds to 1.6–2 seconds on visible online screens. Reads cannot overlap and two consecutive service failures invoke the read-only recovery path. At three continuously visible screens this adds about 90–113 small requests per minute. Measure hosted cost and timing before enabling. The interval alone cannot guarantee a three-second result.
- 02:50 — Added a pre-upgrade queue check. Retain old session and tab actions missing a venue or a required close revision for review. Do not overlay them, infer a revision, submit them, or expose them to a different cashier. Existing close receipts can still resolve a match. Actual till storage remains uninspected. 798 tests and the default build passed.
- 02:51 — Added signed-in actor checks to new audit, event and stock records. An incorrect start operator or audit user now rolls back the start in the fixture. Expanded direct table write restrictions. Installed the complete item availability migration after the fixture exposed a missing audit column. All six dedicated catalog routes passed locally with a manager, including tax assignment on edit, replay, combo edit, archive and restore. Checked final price, stock and tax assignment. The legacy adapter upgrades are still excluded.
- 02:51 — Exercised actual food tab open, item add, duplicate delivery, quantity change, delete and reject. Availability moved from 8 to 6 to 5 and back to 8. Rejection after another add released the reservation with physical stock unchanged. The previous revision could not reject a changed tab. Another cashier could not edit it.
- 02:52 — Read-only staging inspection confirmed the five critical financial, rejection and hop routines and seven expected catalog permission checks. References to base_app_state_version in the new hop and financial validator reject legacy input. They do not read the shared document. Ten F13 triggers remain on bills, payments and operational events. Preserve them. Existing staging can establish coexistence but cannot isolate F13.1 timing.
- 02:53 — Added a transfer path for a released unbilled hop. Reject a transfer that would split a linked order. Added partial indexes for the active version checks. Reran the SQL fixture, three-context Chrome scenario, 798 tests in 93 files, profile build and tracked diff whitespace check. Passed with a large bundle warning. Hosted changes require separate approval.

## Additional local verification

Use a disposable dependency directory outside the project. Chrome must be installed. The browser scenario runs a loopback Vite server, replaces the gateway in memory and blocks external requests.

~~~sh
export F131_DEPS="$(mktemp -d)"
npm install --prefix "$F131_DEPS" @electric-sql/pglite@0.6.1
node scripts/verify-f131-local.mjs
node scripts/f131-browser.mjs
~~~

## M5 rehearsal and rollback checklist

- [ ] Confirm target project, isolated test accounts, permission to write there and a restorable backup. Keep the original F13 work. Save pre-change grants, functions, triggers, client build and schema. Check existing function signatures and the catalog gate text. Stop on differences.
- [x] Verify F07 and financial V2 dependencies. Rehearse SQL under supabase in order, f131-order-ownership.sql, f131-order-recovery.sql, f131-manager-catalog.sql and f131-customer-profile.sql. Test the combined permissions with real authenticated roles. Do not infer an owner from a historical audit name.
- [ ] Use only tagged test orders and synthetic stock. Compare timing with the old triggers present and with a clean isolated baseline if available. Never drop the old triggers in shared staging to obtain a faster result. Record the project, build, trigger state and region for every result.
- [ ] Check every till for old queued work before upgrades. Reconcile action, account, audit and actual server result. Keep unmatched intents for manager review. Prevent obsolete clients from writing. Refresh all browsers and verify actual network routes and server permissions.
- [ ] Collect one row per action with till, role, command ID, initial revision, click, server receipt, final state at each viewer and final ledger references. Cover the six scenarios in the design. Record slow results and interrupted work separately. Verify the printer on an issued bill and reprint.
- [ ] If a permission, receipt or accounting check fails, stop new writes, preserve evidence and reconcile in-flight IDs. Restore only a compatible client with server guards intact. If none is available, keep writes paused. Rehearse restoring saved grants and functions in an isolated copy and compare post-change sales, payments, stock and ownership before authorizing any rollback. Never overwrite new sales with an older snapshot.

### Follow-up evidence · 19 Dec IST

- 02:54 — Added scripts/f131-preflight.sql. Staging metadata matched all 12 prerequisite signatures, definer and execution checks and the seven catalog gates. No existing F13.1 function names or owner columns collided. Ten previous F13 triggers remain. This is a read-only compatibility check, not a completed migration or backup check.
- 02:54 — Routed restored rejections through the same per-order scheduling decision as line changes. Blocked direct critical-action retries of held legacy intents. Verified both orderings and unrelated dispatch, reran the Chrome scenario, profile build, whitespace check and 799 tests in 93 files. All passed. The remaining hosted work needs approval. Separate database connections, network latency, real account permissions, actual queue reconciliation, receipt hardware and rollback are unverified. Checkout still uses the existing confirmation overlay. No production changes or push.

### Approved staging work · 19 Dec IST

- 03:06 — Vipin approved existing staging and test orders only. Rechecked target against the staging lock, 12 prerequisites and ten older triggers. Found one existing open tab. Keep QA records isolated. Both default E2E logins authenticated as the same account, so they cannot prove separate cashier permissions. Checking dedicated role fixtures.
- 03:16 — Verified three different test logins through the dedicated role harness. The first installation rolled back because my final trigger comparison selected mismatched columns. Verified zero new triggers and no snapshot schema, then corrected the comparison. The combined staging migration succeeded with ten new guards, ten unchanged F13 triggers and restricted f131_recovery metadata for rollback. Created a separate QA organization with two cashier memberships, one manager and two synthetic stations. No changes to the existing food tab, prior F13 triggers or production. The metadata snapshot covers the altered functions and grants, not an entire database backup.
- 03:17 — The staging tab opener required an audit object omitted by the local fixture. Added the same shape used by App and resumed with the already-started game. Three overlapping requests (game rejection, tab rejection and an unrelated start) plus a manager read completed in 306 ms. Reused the station and replayed the old close. Wrong-owner edits and checkout were denied. Manager transfer and new-owner checkout succeeded. Replayed the confirmed checkout and reconciled one bill for 10, one payment and ten audits. These are authenticated RPC timings. No dropped network response was simulated in this run.
- 03:19 — Local F13.1 frontend connected to the real staging backend using three independent Chrome contexts. The first test blocked all app_state access, including startup metadata. Restricted the exception to GET of id, version and updated_at. One metadata read per browser and no full-document requests. The dashboard showed Start on all three within 951 ms in the normal run and 1,863 ms after dropping the first successful response with one observer's websocket intercepted. Browser polling limits timing precision. Same machine, no physical terminals.
- 03:20 — With one drink and two tabs, only one add succeeded (268 ms for the pair). Two cashiers submitted payment on one synthetic outstanding bill. One succeeded and one received a changed-bill refusal (291 ms for the pair). Replayed the winning payment and rejected both tabs. Database showed one collection, zero balance, one historical line, physical stock one and no open QA orders. These checks are concurrent client calls, without proof of the lock wait order.
- 03:22 — Corrected the staging harness to preserve the guest identity after a hop and include session_hop_billed evidence. The new owner collected on the linked tab in 1,208 ms, then replayed the same checkout. This tab carried the game charge only. Identified a broader profile role than the staging membership on one actor. Added venueStaff to the hosted bootstrap. Filter out nonmembers and apply the role and active state for the selected venue. 800 tests and profile build passed.
- 03:23 — Verified the second cashier cannot reject from the dashboard. Corrected the manager POS test to expect a free card instead of a vanished station. After dropping the successful response, the cashier could restart in 864 ms. POS showed free in 1,860 ms and the other dashboard in 1,861 ms. No full app_state requests.
- 03:24 — In a second failure scenario, dropped both successful rejection responses on the owner and blocked the websocket on another cashier's browser. Observed two submissions with one unique ID, one exact receipt lookup, no remaining local queue, and all three usable displays by 1,862 ms. Recovery added one metadata read. All six dedicated catalog functions plus item tax assignment passed on the combined staging schema. Cashier creation denied. Replays preserved stock eight and combo price 71.
- 03:24 — Two cashiers started separate games and issued bills concurrently. Starts took 778 and 913 ms. Checkout RPCs took 918 and 1,084 ms. Both completions through a manager floor read took 1,347 ms. Two separate bill numbers and totals verified. Synthetic data in a new venue is smaller than launch history.
- 03:25 — Manager transferred a game in POS and both cashier dashboards exchanged permissions. Total confirmation was 2,897 ms. Replaced full post-transfer bootstrap with a targeted read of the order and linked games, keeping snapshot ordering and checking for missing rows.
- 03:26 — First retest still measured 2,892 ms, with one fewer metadata request. Changed timing to observe DOM changes directly instead of Playwright polling. Next run saw POS confirmation at 446 ms and both dashboards at 877 ms. Rejection showed free at 520 ms for the cashier and 1,016 ms for the last screen. All three received realtime events. Timing methods differ and this does not establish a consistent speedup.
- 03:27 — In an actual race one of two competing starts succeeded. Manager transfer won against a simultaneous rejection, and only the new owner could close it. Added actor and venue checks on hop retries and continuation starts. Hosted Live actions now shows failed action references for a manager to investigate. 800 tests and profile build passed.
- 03:28 — Reloaded the submitting browser after a successful server commit, withholding its response. Both other screens showed free by 1,175 ms and the refreshed cashier by 2,264 ms. Two requests shared one command ID. The queue cleared without intervention.
- 03:29 — Two cashiers plus a manager worked concurrently with a fourth independent observer login. Two starts and a tab open took 504–654 ms. The game checkout and two rejections took 492, 224 and 210 ms. The observer verified all three closures by 604 ms including its read. Reconciled the ledger, then deactivated only the isolated venue and its four memberships. The existing staging tab remained open.

## Staging results

**Initial database rehearsal before frontend approval** — Keep production unchanged. The targeted staging checks passed. This first rehearsal covers the local frontend connected to the staging database, synthetic records and independent Chrome contexts on one computer. It does not qualify the existing hosted frontend, launch history, separate venue terminals or printer. No public push, purchase or production change.

| Check | Evidence | Remaining limit |
|---|---|---|
| Concurrent billing | Two unique bills. Manager read by 1.347 s | API timing, no physical print |
| Lost responses | Two successful responses dropped, one command ID and one receipt lookup. Last screen by 1.862 s | Controlled network failure |
| Reload during rejection | Same ID replay, free after reload by 2.264 s | One Chrome device |
| Transfer | Earlier polling observation 2.897 s. Later DOM observation 0.877 s through both owner changes | Different timing methods. Margin under three seconds is uncertain |
| Stock and settlement | One reservation and one payment won the two respective races | Small synthetic catalog |
| Game hop | Guest game carried to tab, both transferred, one bill linked to both | No additional drinks charged on this particular bill |

### Reconciliation

The staging venue f131-qa-20261219-0316 retained 18 games, 5 tabs, 6 distinct bills and 6 payments. Synthetic billed and paid totals were both ₹150, including a seeded ₹100 pending bill. Every bill matched its payments, zero due. No outstanding games, open tabs, unassigned orders or unfinished mutation receipts. There were 69 audits, 13 rejected games with exactly one rejection audit each, four rejected tabs and six transfer events matching six transfer receipts. Seven initial stock units plus two restocked units left nine physical units. One historical reservation line was retained after rejection.

### Staging installation and follow-up

- The staging migration f131_staging_order_permissions_recovery_and_catalog combined scripts/f131-staging-snapshot.sql and the four candidate SQL files in the order above, within one transaction. The restricted recovery schema holds seven original functions, 92 previous table privileges and ten old trigger definitions. Confirmed all ten previous triggers still matched and the removed table privileges were absent. The first failed transactional install rolled back cleanly. A restore after committed activity and a full database backup remain unverified.
- The browser and API drivers are scripts/f131-staging*.mjs. They require the staging-only environment and role fixtures, a fresh QA venue, synthetic stations, explicit venue membership and a separate seeded pending bill for the race. Do not reuse the completed IDs or run against a business venue. Browser discovery is pinned to the QA venue. Only the startup metadata projection is allowed on app_state. Historical activity remains in the inactive QA venue. The new database guards remain installed on staging, including on older clients. The pre-existing open tab has no verified owner and needs manager review before cashier use.
- Before release, exercise the intended hosted client with real till browsers and representative history. Verify older browser queues, manager exceptions, mixed game and drinks pricing, receipt issue and reprint, sustained traffic, remote monitoring, genuine outages, and a restore rehearsal. Confirm the version lookup remains metadata-only. Review the active-floor probe cost. Checkout and some customer and hop dialogs still wait for confirmation.

### Hosted frontend · 19 Dec IST

- 03:45 — Vipin approved the new POS frontend on staging and Chrome/Safari testing. Verified the staging-only Worker configuration, staging project lock and authenticated Wrangler permissions. The preceding staging version is 59df5dbd-5a29-4e21-b8a3-0eb7a9d9ce79. Keep the database guards and evidence independent of any frontend rollback. No GitHub push.
- 03:47 — Built with the staging-only environment and F13.1 switch. Checked Supabase target and deployment dry run. Deployed gp-management-staging-pages version 11932dd3-c08a-4d89-9b18-be072f03f27c. Verified the hosted HTML and all 11 files under assets byte for byte. Main script SHA-256 9e7714b27f62a522b1055bf1327471101459fa61eeb90197c74de71b3c53ef4a. Opened a new isolated staging venue for hosted tests. Safari WebDriver is disabled on this Mac. Left settings unchanged.
- 04:05 — Native Safari rendered the hosted staging login. Automatic review blocked the saved-password control, so no Safari credentials were accessed. The first separate Chrome fixture lookup failed before writes. Fresh Chrome run passed the transfer through both cashiers in 1,338 ms and rejection through all screens in 869 ms. Food checkout reached saved bill in 1,318 ms with one ₹45 payment and stock down by one. Playwright WebKit 26.4 completed two bill issues and both receipt previews, but reported blocked HTTP printer probes from the secure page. Confirmed the same error on read-only startup. Added a Safari HTTPS fallback for receipt and frame helpers. The installer removed an older Firefox test browser during cache maintenance. Restored Firefox 148.0.2 from the same Playwright distribution and verified both browsers launched.
- 04:06 — Verified the previous deployment was still current before applying the Safari fix. Staging version 09cf2cc5-b521-4e3a-bd09-b4bb3167fc4e now serves index-DuDvmdnP.js with SHA-256 774b53ca785426f529a76a77bb312ce521464cf96a7ba4dec389c1099e8af14b. Rechecked HTML and all 11 assets against the build. 801 unit tests passed in 95 files. Build passed with the large chunk warning. Hosted WebKit 26.4 confirmed the new bill in 1,324 ms, showed customer and venue receipt previews in the register, and raised no browser errors. The secure Safari fallback skips the local HTTP printer helper. This does not prove physical printing or native Safari checkout.
- 04:07 — Chrome verified both receipt copies with the printer helper unavailable, saved bill at 1,322 ms. Two dropped rejection successes and a disconnected observer websocket recovered on all three screens by 1,740 ms, using one action ID and one receipt lookup. All tests in the isolated venue used real staging services with only venue discovery pinned.
- 04:08 — Checked normal staging sign-in without a pinned venue or a supplied session. Both Chrome and WebKit showed POS, the offline warning and the recovered screen after reconnect and reload. Sign-in took 4,356 ms and 5,364 ms respectively. A diagnostic Chrome run took 3,406 ms. Three customer pages loaded consecutively starting around 1,710 ms. No full document or unapproved write requests. Five test bills totalled ₹225, all paid, and exactly five units sold.
- 04:09 — Started the customer directory and staff membership reads alongside floor loading after resolving one venue. The full directory and staff checks still finish before publishing. All 801 tests and staging build passed.
- 04:10 — Final staging deployment e2197e51-4229-424c-a3d3-2768fbd3f3b2 served index-BHpPWkwz.js with SHA-256 a873d7c10f0de24b9f8fc37ed5a3a02679395dc943f8ed15e78e295644b2f878. Matched the hosted root HTML and all 11 assets to the local release. Normal sign-in, POS navigation, offline warning, reconnect and reload passed. Sign-in remains above target. No consistent speedup established. WebKit food issue and Chrome transfer and rejection passed on the final Worker.
- 04:11 — Reconciled f131-qa-20261219-0347 and deactivated this QA venue and three test memberships only. Three rejected games, six closed food tabs, six linked bills with six unique numbers, six payments, ₹270 billed and collected, zero balance, zero payment mismatches and zero unresolved mutations. Stock went from eight to two after six sales. Two transfers and 35 audits. Ten prior triggers still match. No production changes or public push.

## Current hosted evidence and open checks

| Final staging build | Measurement | Result |
|---|---|---|
| Chrome manager POS transfer | 552 ms manager, 867 ms old owner, 927 ms new owner | Both permissions changed |
| Chrome game rejection | 600 ms submitting cashier, 1,092 ms last screen | All three showed free |
| WebKit drink checkout | 830 ms to products, 1,339 ms to saved bill after issue | Both receipt previews visible |
| Regular staging sign-in to POS navigation | Chrome 4,348 ms, WebKit 3,861 ms | Functional, exceeds three seconds |

Times come from individual observations, not a latency guarantee. The Chrome and WebKit sign-in tests used the ordinary staging login and existing venue with order writes blocked. Transaction tests used separate authenticated browser contexts and a synthetic venue. The final run checked Chrome transfer and WebKit checkout. Chrome checkout and dropped-response recovery ran on the preceding build.

- [x] Deploy and compare staging assets. Check normal sign-in and reload, cashier rights, POS, saved bills, register copies and offline warning.
- [x] Investigate remaining authentication and bootstrap latency under representative venue traffic. Retain the slow samples.
- [ ] Native Safari sign-in and checkout remain unverified. Only the login page was checked in native Safari. WebKit tests used the configured test accounts.
- [ ] Verify actual tills, old pending actions, physical receipt issue and reprint, independent devices under sustained load, and restore after committed activity. Production remains outside this approval.

### Staging P0 and P1 follow-up · 19 Dec IST

- 04:15 — Approved scope covers remaining software checks on staging. Windows tills and physical printers are deferred to Vipin’s manual check. No production access or changes in this round.
- [x] Trace direct and indirect shared document calls and active switches.
- [x] Exercise six independent identities with mixed games, food, drinks, hops and checkout. Reconcile the ledger.
- [x] Interrupt issue, collection and inventory writes, then verify recovery and duplicate protection.
- [x] Review outliers, sign-in duration and the active floor fallback cost.
- [x] Rehearse catalog and privilege rollback locally and document the production compatibility checks that remain.
- Traced 36 staging entry points across 112 public functions including write triggers. All roots present. The tax wrapper can reach the old admin writer for admin changes. F13.1 inventory create and edit use dedicated commands. Settings and other legacy paths still need the shared document. This static check is scoped to named functions and triggers.
- First mixed run used four Chrome and two WebKit contexts with six distinct identities. Six metadata reads and no full document requests. Table rejection reached four screens in 619–1,009 ms. Deferred checkout saved in 1,338 ms. Linked checkout returned HTTP 400 and the tab remained open. Investigating separately before any rerun.
- 04:21 — Inventory test discarded the real response after a successful restock. Replayed the same command ID through the authenticated manager client. One increase from 8 to 10 and an idempotent response. This is a transport test at the command layer.
- Rehearsed restoration after posted sales in disposable PostgreSQL (PGlite). All seven saved catalog function definitions matched on restoration. Reversing that transaction restored all candidate definitions. Complete bill, payment and item records remained identical in both directions. Ownership and audit protections stayed in place.
- 04:22 — The linked fixture bypassed the required name and customer record in the UI. The financial service rejected that inconsistent identity. Saved valid customer details using the owner’s command. Dropped both checkout and settlement responses after server success. Both result lookups succeeded. The test then waited for all dialogs to disappear despite the saved receipt being visible. Updated the assertion to require that receipt. Ledger showed 2 bills, 2 payments, ₹205 billed and collected, one linked hop, one rejection, no open orders or mismatches.
- Rapid test sign-ins hit HTTP 429 on the staging username lookup (10 per minute per IP). Kept the limit, spaced the test runs, and retained six separate identities.
- 04:24 — Extended the isolated rollback rehearsal to the 92 prior staging privilege entries and complete game and tab records. Sales, ownership and stock survived, and reverting the transaction restored protected grants. Never apply the old direct write grants on a live project. Staging metadata still shows all ten prior triggers unchanged, seven protected catalog routines, zero public views or other table policies referencing app_state.
- A named tab cannot be linked directly to a synthetic nameless game. Staging rejected the mismatch before creating a tab. The second fixture carries the identical blank identity through the hop, then the owner names the tab before checkout. Check naturally named game continuation separately.
- Second mixed run on e2197e51. Rejecting cashier 1,214 ms, observers 3,388–3,496 ms. Deferred and linked receipts 3,827 and 3,841 ms. The POS observer still displayed two tabs five seconds later. Both checkouts committed. A different cashier collected the outstanding ₹75 in 2,338 ms despite the dropped reply. Kept the slow sample and added observer network timings.
- 04:27 — Traces on e2197e51 showed Chrome 3,661 ms and WebKit 3,037 ms from login to visible POS button. Username resolution and authentication took about 1.7 and 1.2 seconds respectively. Chrome then needed three sequential customer pages. Changed independent config and venue reads to run concurrently. Changed event handling to fetch related orders, payments, stock and audit together and publish in order. 801 tests passed. Staging version f56199e1-7339-4db0-b068-03eb77dd9fc1. Initially inconsistent during rollout, then index and 11 assets all matched local bytes.
- 04:29 — A named game and matching guest continued into a food tab and transferred to a second receptionist. All four screens freed the other game in 696–1,326 ms, but the server refused the quick linked bill because its items differed from the saved order. Confirmed one Water and one Fries in the database. After a fresh read the same order billed and both interrupted confirmations recovered, including settlement in 1,331 ms. Added a scoped tab read before displaying the checkout for hosted POS and dashboard orders. All 801 tests passed. No changes to server accounting rules.
- 04:30 — Staging version 03fa26da-56de-4d31-b0c6-ffcc0c50df34 verified against 12 local files. Six users, two browsers, three simultaneous operations. Previews in 307 and 1,650 ms. Reject 539 ms locally and 942 ms to last observer. Deferred issue 1,333 ms. Consolidated issue including dropped response and lookup 1,801 ms. POS observer cleared both tabs by 1,803 ms. Other cashier settled in 822 ms after a second lost response. Six metadata reads and no full document requests. Cumulative ledger 8 unique bills and 8 payments for ₹820, no unpaid balance or open orders. Stock 12 food and 6 drinks as expected.

#### Staging findings and release checks

- The browser guard permits only GET of id, version and updated_at from app_state. The staging F13.1 transaction profile dispatches start, live changes, item and combo changes, transfers, rejection, hopping, checkout, collection and inventory commands to scoped routines. The dependency audit is in scripts/f131-dependency-audit.sql. It includes direct calls and triggers on named write targets. The generic admin tax path and settings remain outside this retirement. Keep metadata for legacy version checks.
- The six active pages made 26 version checks over a 7.38 second span between first and last requests. At 1.6–2 seconds per visible client, budget roughly 180–225 requests per minute for six continuously visible screens, plus focus and reconnect events. Two or three screens normally make 60–113 per minute. The version query uses open order IDs and timestamps with partial indexes. Only differences fetch order details. Hidden, offline and busy pages skip checks. Retain the interval while missed events need quick recovery. Do not infer a subscription upgrade from these short runs.
- Before a separately authorized production release, run scripts/f131-preflight.sql read-only on the actual target. Require twelve compatible routines, review pre-existing triggers and ownership objects, and compare installed routines with the candidate. Obtain a tested backup, preserve grants, trigger definitions, functions and a matching frontend, and review existing open orders and old pending actions. The staging snapshot assumes ten historical F13 triggers. Do not apply that assumption to production.
- During any recovery pause new writes, reconcile command IDs and receipts against bills, payments, stock, ownership and audits. Retain server enforcement. A prior staging build such as f56199e1 still needs the checkout verification fix, so avoid returning cashiers to it without validation. If there is no verified compatible client, keep writes paused and fix forward. Do not overwrite committed sales. The local restoration exercise covers catalog routines and grants only. A full managed backup restore and an actual production preflight are unverified.

#### Final staging checks

- 04:31 — Repeated with the Chrome POS observer’s live socket blocked through four connection attempts. The fallback checked order versions, fetched changed rows and cleared both tabs by 2,128 ms. Reject reached the submitting cashier in 474 ms and last observer in 2,124 ms. Order checks and previews took 1,135 and 1,323 ms. Issue to saved receipt took 1,322 and 1,810 ms. Cross-cashier settlement took 1,331 ms. These are separate steps and exclude time spent reviewing the preview. Both deliberately lost replies were recovered by looking up the original result.
- Ten games and ten tabs, five matched transfers, five consolidated bills at ₹130, five deferred bills at ₹75 later settled, five audited rejections, ten distinct numbers, ten payments, ₹1,025 total, no mismatched bills or outstanding balances, no open tabs or games, no unresolved operational mutations. Stock matched 10 Fries and 5 Water remaining. Retired the synthetic venue, all six memberships and both temporary staging profiles. Removed the temporary credential file.
- Four Chrome and two WebKit contexts ran on one machine. The order tests preloaded authenticated sessions and pinned one QA venue. They simulated lost successful responses and missed live notifications. A prolonged outage through the receipt lookup and native Safari checkout remain unproven. Windows till screens, old browser queues, actual printing and cutting are deferred for manual access.
- 04:33 — Final Chrome sign-in samples 3,035 and 3,368 ms. WebKit 2,921, 3,418 and 4,496 ms. The first WebKit disconnect recorded seven fetch errors. Added phase logging and required a successful floor version response before reload. During a 2.1 second outage, seven background reads failed and retried while offline, covering open orders, inventory, combos and recurring expenses. WebKit recovered without page errors on that run and on a separate brief disconnect. Chrome also passed. The warning appeared and cleared. The original WebKit errors remain recorded. No checkout was attempted in those login tests.
- Software checks above record the completed staging investigation. Sign-in still sometimes exceeds three seconds, and the two final six-user runs cannot establish a worst-case guarantee or sustained independent-device performance. Keep the production decision separate. No production access, public push or plan upgrade.

### Combined review · 19 Dec 2026, 15:14 IST

- [x] Confirm F17 source integration and compare F18 against its F17 base. Rehearse the combination in isolation. No change to deployed staging or production.
- [x] Review hosted architecture and record the accepted login range, limitations, findings and evidence in the [integration review](f131-integration-review.md). Local combined checks passed with the profile correction, including 804 unit tests, 67 POS scenarios and a new regression for profile preservation.
- [ ] Preserve uncertain financial references across reloads and verify missed payment and inventory updates, including grouped actions. Include the tested F18 profile patch in the integration branch.
- [ ] Independent review and combined hosted end-to-end checks. Windows tills and printing remain manual. Production remains on hold.

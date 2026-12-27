# Minimum gaming hour

## Billing contract
27 December 2026. Every new ordinary timed session locks its start rate and pays for at least 60 active minutes. Subtract pauses before applying the floor. Retain fractional minutes, existing bill rounding and the existing start-rate rule after 60. A Game Hop starts a separate minimum on the destination. Resuming a pause, recording a frame, adding food and reopening checkout never create another minimum. A carry to a food tab retains the source amount.

| Active time | Snooker ₹600/h | Pool ₹300/h |
|---|---:|---:|
| 0 or 10 minutes | ₹600 | ₹300 |
| 60 minutes | ₹600 | ₹300 |
| 61 minutes | ₹610 | ₹305 |
| 90 minutes | ₹900 | ₹450 |

Ten minutes on each type of table in one hop costs ₹900 before adjustments. A 75-minute visit with 20 minutes paused costs one hour. Preserve food, unit sales, package pricing, discounts, LTP and saved bills. Track actual frame durations separately and reconcile the difference against the invoice.

## Implementation and checks
1. Branch from production-line main cb2ffb68. Compare the installed start and financial functions against the branch. Keep KOT, other worktrees, credentials and environment files outside this change.
2. Mark new timed pricing snapshots. Preserve the marker through normalized reads. Reject old-client timed starts after activation with a refresh message. Existing unmarked sessions retain their terms.
3. Compute active minutes from intervals once. Add only the shortfall to billed minutes. Show elapsed play separately on POS and Manage. Verify live totals, checks, checkout, linked sources and receipt quantities use the same charge.
4. Update the server calculator before its existing amount and line-description validation. Require the food-package prerequisite. Fail on ambiguous migration matches. Exercise SQL offline alongside client boundaries, pauses, midnight, Game Hop, package and historical cases.
5. Run unit tests, build and diff checks. Before release, test real start, pause, resume, hop, LTP, frame settlement, check, checkout, receipt, replacement and historical reprint against an isolated production-line database and Worker. Confirm underpriced checkout fails. Use synthetic records. Leave shared staging and its QA tenants untouched.

## Release and rollback
Review the branch against current origin/main and confirm no KOT commits or migrations. Use a focused PR and CI. Do not merge KOT into this release or deploy to the shared staging Worker. Reconcile KOT later by bringing released main into its branch and retesting both workflows. Obtain immediate approval for production changes. Verify a quiet window, no active or unbilled carried sessions, drained tills and matching function definitions. Capture private pre-change definitions and Worker version. Hold starts, apply only the reviewed migration, deploy the matching Worker, refresh every till and verify read-only. A paid test requires separate authorization. If verification fails before new starts, restore both definitions and previous Worker together. Once marked sessions exist, keep compatible checkout until all are settled and use a forward fix. Never edit issued bills to undo deployment.

## Confirmed exceptions and local results
The owner's correction supersedes the initial discount selection. A winning eligible solo LTP source waives the entire gaming line including its minimum. Existing authorized staff discounts also apply to the full amount. For a ₹600 minimum, a 10% staff discount leaves ₹540 and an LTP win leaves ₹0 gaming. Food remains separate. A prepaid 30-minute game played for 40 minutes has only 10 overtime minutes. A food-only package never removes the gaming minimum.

Local verification on 27 December 2026
- With Node 26 use `NODE_OPTIONS=--no-experimental-webstorage TZ=Asia/Kolkata npx vitest run` to let the browser test environment supply storage. All 851 tests passed. The default Node 26 storage setting caused unrelated storage tests to fail.
- `npm run build` passed with a chunk-size warning.
- `node scripts/verify-minimum-hour-local.mjs` passed for both rates in isolated Chrome. The test signs in, starts play, pauses, resumes, adds a ₹60 cola, reviews the customer copy, pays ₹360 or ₹660, opens Analytics and logs out. No printer is contacted.
- Install @electric-sql/pglite@0.6.1 outside the repo, then run `MINIMUM_HOUR_DEPS=/path/to/install node scripts/verify-minimum-hour-db.mjs`. Passed against in-memory PostgreSQL using the repository start RPC and financial calculator with the F04 package distinction. Covers repeated migration, stale-client rejection, unmarked billing, both rates, pauses and combos. This is separate from the browser test. The full hosted financial commit still requires validation.
- Production read-only preflight found both expected patch points exactly once. Recheck before release. The owner put hosted testing on hold until a separate environment is available. No shared staging or production changes for this feature.

## Independent review follow-up, 27 December 2026

Three independent reviewers traced hop and LTP, frames and receipts, and the database. Review found a missing frame setting in the five-table setup, independent of the code branch. The owner authorized the correction separately. Group frame breaks were enabled and rates and LTP rechecked on all five main-venue tables in both environments.

Review corrections in this branch
- Dashboard Game Hop now shows the same estimate as POS, including the saved waiver. During a hop the start is read-only and the normal checkout discount controls are hidden. The hop rejects an end before the saved start or open pause.
- Normalized reads prefer the typed pricing snapshot used by the financial RPC over conflicting compatibility data. Legacy raw-only fallback remains.
- A start between live clock ticks uses the start as the earliest live estimate. Frame and checkout timestamps remain independent.

Repeatable local checks after corrections
- All 851 Vitest tests and the build passed. The browser test now covers the two payments with food, direct solo win at ₹0, 110 minutes with a 35-minute pause at ₹750, three snooker-to-pool hops (win ₹300, loss ₹900, group ₹900), and two saved ₹100 frames on one ₹600 bill.
- The database test now includes real local financial commits, stale quote rejection, missing flag rejection, pending frame guard, saved frame settlement, F03 hops, LTP outcomes, and same-event financial replay. It loads selected repository SQL plus the F04 calculator prerequisite. Hosted authentication, network concurrency, actual printing and production traffic remain separate checks.
- Keep the previously recorded F27 immediate item-add and hop race in hosted regression scope. No claim that a local run resolves that issue.

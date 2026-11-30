# F01 previous dues on Issue Bill

Add Select all and Deselect all to the shared session and tab checkout panel. Use the current eligible bill list and customer lookup, preserve all-selected initialization, and let staff adjust each row after either action. Update selection and proposed cash/UPI together. Clearing selection must preserve the rows and zero both amounts. Issue Bill remains the point where checkout records payments against the selected dues.

Verify none, all and a subset, a list longer than eight, cancellation and reopening, tender modes, unrelated and previously closed balances, and linked payments after checkout and refresh. Run independent code and architecture reviews and local browser tests on both checkout routes.

## Local verification on 30 November 2026

The production build passed. With Node 26 and NODE_OPTIONS=--no-experimental-webstorage, the full Vitest suite passed 729 tests in 82 files. Independent architecture and code reviewers approved the corrected draft update. They found and retested the empty-selection stale-tender case.

Run node scripts/f01-previous-dues-browser.mjs for the local browser acceptance matrix. Ten Chrome scenarios passed across session and customer-tab checkout. Each entry point covered zero eligible bills, clearing a single due, paying all eight, paying two of ten by split tender, and entering a partial UPI payment against three selected dues. Checks covered cancellation, reopening, linked records and persisted balances after reload, receipt outbox copies, keyboard controls and narrow tab layout. No hosted RPC execution or physical print occurred. Repository ESLint still reports a pre-existing preserve-caught-error violation in operationalSync.ts and six warnings.

## Hosted staging acceptance, 30 November 2026

The owner approved deploying application commit `7721b52` directly to staging. Worker version `209bce49-b033-4935-8520-b15e84578637` served the reviewed homepage and eleven matching assets. One initial run stopped before checkout submission on a payment-mode selector. Its single test session was closed as rejected with zero bills or payments.

In hosted Chrome run `f01-20261130-hosted-02`, five timed sessions issued staging bills BILL-20261130-001 through -005. The first three left ₹30 due each. On bill 004, staff cleared all and selected 001 and 003, leaving 002 outstanding at ₹30 after reload. On bill 005, Select all collected 002. Changing selection alone produced no financial changes. Five distinct checkout submissions resulted in five closed sessions and five settled bills with zero outstanding. The hosted run exercised session checkout. The ten local browser cases also exercised customer tabs. No production release or GitHub push occurred.

The guarded harness is `scripts/f01-previous-dues-hosted.mjs`. The isolated worktree retains the original and successful JSONL journals under `test-artifacts/f01-20261130-hosted-01`, `test-artifacts/f01-20261130-cleanup-01` and `test-artifacts/f01-20261130-hosted-02`. Successful QA bills and payments remain in staging history.

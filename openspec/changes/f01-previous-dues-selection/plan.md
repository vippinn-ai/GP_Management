# F01 previous dues on Issue Bill

Add Select all and Deselect all to the shared session and tab checkout panel. Use the current eligible bill list and customer lookup, preserve all-selected initialization, and let staff adjust each row after either action. Update selection and proposed cash/UPI together. Clearing selection must preserve the rows and zero both amounts. Issue Bill remains the point where checkout records payments against the selected dues.

Verify none, all and a subset, a list longer than eight, cancellation and reopening, tender modes, unrelated and previously closed balances, and linked payments after checkout and refresh. Run independent code and architecture reviews and local browser tests on both checkout routes.

## Local verification on 30 November 2026

The production build passed. With Node 26 and NODE_OPTIONS=--no-experimental-webstorage, the full Vitest suite passed 729 tests in 82 files. Independent architecture and code reviewers approved the corrected draft update. They found and retested the empty-selection stale-tender case.

Run node scripts/f01-previous-dues-browser.mjs for the local browser acceptance matrix. Ten Chrome scenarios passed across session and customer-tab checkout. Each entry point covered zero eligible bills, clearing a single due, paying all eight, paying two of ten by split tender, and entering a partial UPI payment against three selected dues. Checks covered cancellation, reopening, linked records and persisted balances after reload, receipt outbox copies, keyboard controls and narrow tab layout. No hosted RPC execution or physical print occurred. Repository ESLint still reports a pre-existing preserve-caught-error violation in operationalSync.ts and six warnings.

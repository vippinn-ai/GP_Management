# Venue acceptance

Run from the repository root. The browser suite builds on the installed Playwright dependency and needs Python 3.9+, local loopback access and Chromium. Set CHROME_BIN to a Chromium executable on hosts without Playwright Chromium. On macOS the runner also recognizes the standard Google Chrome installation.

~~~sh
npm run build:venue
node tests/venue-e2e/acceptance.mjs
python3 -B tests/venue-e2e/opening.py
python3 -B tests/venue-e2e/cutover-admission.py
python3 -B tests/venue-e2e/provider-to-printer.py
~~~

The browser run creates a temporary SQLite authority, three independently authenticated counter contexts and synthetic merchant credentials. All browser traffic outside the local authority is blocked. The fixture removes its private data afterward. The simulated payment confirmation never contacts a merchant or bank.

The acceptance matrix covers a guest ordering another round, retained print mode, a running check, partial cash on an open tab, lost response and reload, concurrent billing, admin credit and collection, receipt routing, a fixed-amount UPI request with duplicate callback, old dues allocated to multiple bills, a payment reversal, a sale adjustment, and restore and replay. Monetary checks read SQLite independently of the reports endpoint. The fixture reconciles six billed sales totaling ₹2,230, seven payments totaling ₹2,210, a ₹10 payment reversal and a ₹5 sale adjustment. Cash is ₹920, UPI is ₹390 and card is ₹900. Expect ₹25 outstanding and a separate ₹1,277.64 bank payout for the electronic transactions after ₹2.36 in fees and fee taxes. A second bank statement deliberately short by one paise must fail reconciliation.

The print tests verify customer-only checks and partials, final receipt pairs and a retained paid venue bill, plus paired immediate paid checkouts. They simulate Windows spooler outcomes, including uncertainty, an explicitly approved retry of the missing copy, and a delayed acknowledgment from its obsolete attempt. The opening test migrates a prior bill and open tab and isolates historical paid amounts from post-cutover collections. The provider-to-printer test takes an authenticated card result through the actual HTTP worker with an in-memory spool sink.

These checks are local software acceptance. A deployment still needs the account/stock and historic report reconciliation against its real source data, confirmation that its old writer has been fenced, physical Windows print acceptance and provider sandbox acceptance before enabling the corresponding live operations.

The admin resolves a signed, unmatched payment event with merchant evidence in Records. The cashier selects a combo with a required item choice, discounts ₹89.49 by 10%, rounds to ₹81, then rejects it. The admin subsequently replaces an unpaid ₹100 bill, returns its two stock units and voids its ₹95.50 replacement. The closing balance and net sales each drop by exactly ₹100 while collections remain stable.

The browser suite also imports a native gaming catalog and sells two stock items across a paused, resumed and hopped LTP game. It checks the missing-outcome guard, waived play, two closed sessions, one stock deduction on an exact checkout replay, and separate table clearance. An archive disconnected while this bill was issued rejects a gapped replay, catches up to the exact event sequence and digest, and accepts a repeated suffix once. After a controlled handoff, the original database and a restored backup both reject financial writes.

Run the origin fence rehearsal against the disposable embedded PostgreSQL implementation with an installed PGlite module:

~~~sh
PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite/dist/index.js node tests/venue-e2e/legacy-writer-fence.mjs
~~~

The fixture creates seven representative legacy tables and a simulated checkout function. It verifies the organization guard, denied DML and TRUNCATE, available historical reads, and a verified rollback. The deployment still needs its real source schema, independent connections, actual staff credentials and three installed Windows tills for its witnessed rehearsal.

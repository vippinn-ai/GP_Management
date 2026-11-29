# Venue service operation

The Python service owns a single venue SQLite file on the server's **local disk**. All three tills use the same HTTPS origin and a dedicated static venue build. Keep the SQLite file and its WAL together on the host. Restrict the database, secrets, backups and archive replicas with operating-system permissions and encryption. Use a UPS for the server and network. Network fileshares, independently writable clones, and a parallel writable legacy cloud checkout are incompatible with the single-writer design.

## Provisioning and startup

Use a supported Python 3.9+ and Node runtime matching the locked project build. Build the local venue bundle and the native gaming pricing helper during provisioning. Stage the latter at `venue/.build/game-pricing.cjs` and place Node on the venue process's PATH. Web assets, sign-in and cash ledger requests work over the venue LAN without internet.

~~~sh
npm ci
npm run build:venue
node venue/build-game.mjs
python3 venue/server.py --db /secure/venue.db user cashier1 --role receptionist
python3 venue/server.py --db /secure/venue.db user admin --role admin
python3 venue/server.py --db /secure/venue.db device till-1
python3 venue/server.py --db /secure/venue.db pair-code till-1
python3 venue/server.py --db /secure/venue.db serve --host 0.0.0.0 --port 8765 --cert venue-cert.pem --key venue-key.pem --web-root dist-venue
~~~

Passwords are prompted interactively. BP_VENUE_PASSWORD supports private fixture provisioning. Issue each print helper its own device secret. Enter the short-lived pairing code once in the till browser during sign-in. The service associates the browser with that till and uses a secure HttpOnly cookie on the LAN. For local development loopback pairing is optional. Use `--require-pairing` to exercise it. Configure merchant account details only after verifying the account with the bank. A prefilled UPI URI can include a specific balance. Final confirmation uses verified merchant-side evidence.

## Migration and rehearsal

Use `import_opening.py` only with a reconciled handoff on an unused writer. Opening bills preserve their original ID, number, issue time and source snapshot. Opening balances and advances never create synthetic collections. Compare audit totals, stock, open sessions, owner mappings and pending payments to the original export before enabling writes. Dates that overlap cutover require retained historical sales/collection reports from the old system. The imported opening total is carried into the as-of balance report.

Import the native gaming catalog and open game sources from the same fenced AppData snapshot. Supply an explicit mapping for every unbilled hopped session, open session and open customer tab. The destination is an empty, pre-provisioned, owner-bound venue tab. Linked predecessor sessions must share their destination. The importer captures native locked rates, source items, combo applications, pending pauses and reservations. Resolve previously normalized opening tab charges before attempting native import to prevent double counting. To rehearse on an empty catalog fixture:

~~~sh
node venue/build-game.mjs
python3 venue/gameplay.py --db /secure/test-venue.db --app-data venue/fixtures/game-catalog.json --mapping venue/fixtures/game-mapping.json
~~~

The gaming workspace uses the existing TypeScript pricing, checkout-line, LTP waiver and inventory multiplier functions. Staff can start, pause, resume, hop and end play, add catalog items/variants and issue once. A pending game bill reserves inventory. Billing deducts the units atomically and links all predecessor sessions. Reusable units do not reduce on-hand quantity. End play before final checkout. Menu prices and statutory invoice timing require accountant-approved configurations. The cashier can apply native game and consumable combos, discount a whole tab or a stable game line, round to the nearest rupee and reject pending game/catalog charges with a reason. Admin can void or replace an issued venue bill. A replacement uses an already-prepared tab belonging to the same customer account and transfers the original allocations without recording another receipt of money. Return stock only after verifying that the corresponding goods should re-enter inventory. The adjustments journal keeps the original invoice, lines, payments and sale movements.

## Bill and receipt copies

A running check, unpaid bill, payment QR request or advance receipt prints one customer copy. The venue retains the original digital document. On final collection of an issued bill the collecting till prints the customer payment receipt, the venue payment receipt and an itemized paid bill for the venue under the original bill number. With multiple allocations, each fully settled bill gets its venue copy. An immediate paid checkout prints the combined bill and receipt once for each party. A later reversal and recollection produces fresh payment receipts; staff can reprint the original settled bill with an audit reason.

The required copies are stored in each new document. Older archived documents use their original two-copy policy. Recovery and reprints stay attached to the original queue entries.

## Reconciliation, restore and rollback

The database retains individual tender legs, allocations, linked advances, payment reversals, separate sale credits, initial document pairs and reprint attempts. Business days start at 07:00 India time. Each report date range shows gross billed value, sale adjustments, collections, refunds and closing receivables. Credit notes reducing a paid sale must follow any required tender reversal. A payment reversal alone can reopen a balance. Keep the legacy report and the provider batch/fee records for closeout.

Run backup to a new destination on a protected volume. The service uses SQLite's backup API and checks the resulting DB, foreign keys and audit chain. Restore to a different unused file on an isolated host first. Restored sessions must sign in again. The printer/device credentials in the backup are sensitive.

~~~sh
python3 venue/server.py --db /secure/venue.db backup /secure/backups/venue-0001.db
python3 venue/server.py --db /rehearsal/restore.db restore /secure/backups/venue-0001.db
~~~

For rollback after new transactions, stop service writers and payment/print workers, fence both systems, capture a verified backup and reconcile the complete event history after cutover before re-enabling any writer. Never activate a restored clone while another copy can process payments. See the cutover tools for guarded admission. For cloud replication publish the outbound archive to a dedicated receiver. Replica import validates ordered event IDs, continuity and checksums, and idempotently accepts an identical replay.

## Operator correction commands

- Price changes use paise for fixed amounts and basis points for percentages. A 10% reduction is 1000 basis points. The original charge and reason-labelled discount/rounding appear separately.
- A payment reversal records money actually returned and restores the corresponding balance. A sale credit reduces the billed amount. Void/replacement records a dated credit against the original bill, tracks returned stock when authorized, and preserves issue and payment history.
- Replacement requires a matching durable customer account key and sufficient balance on the prepared replacement tab to absorb confirmed money. Refund any excess first. Opening legacy invoices use their original correction workflow until a full tender/stock history is available.
- On a halted or ambiguous print, stop the worker, inspect the Windows queue and physical paper, and record the observed outcome. An in-flight attempt must age two minutes before manual resolution. A new copy attempt receives a distinct ID. Old printed or archived QR amounts are checked again at dispatch.

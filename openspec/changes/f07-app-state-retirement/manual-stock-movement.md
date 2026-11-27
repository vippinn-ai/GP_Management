# Manual inventory movements

## Scope and ownership

The Stock Movement panel previously cloned the application data, changed the selected item's stock, prepended a signed movement and an audit, and submitted a generic admin patch. The database rewrote the primary snapshot. The staged replacement sends the selected item, movement type, positive quantity in individual stock units, reason, captured catalog revision, and stable command, movement and audit IDs to `commit_inventory_stock_movement`. It covers Restock and Deduct / Adjust. Checkout, refunds, catalog creation and archival retain their own contracts.

The authenticated server verifies the admin's organization, locks the item and applies the signed delta to the current quantity. A concurrent sale can change the quantity without invalidating the selected units. A metadata change requires the operator to reselect the item. A deduction must leave enough stock for open reservations, including retained lines on unbilled hops. Cigarette restocking converts packs to individual units at submission. A cigarette deduction takes individual units.

The transaction updates typed and compatibility item fields together and advances the row sequence. It inserts one movement, one audit, one event and one ledger record. A failed attempt rolls back these changes. Captured historic movement/audit IDs are immutable through the earlier generic writers. Identical retries by the same actor return the stored receipt. The client verifies the signed movement and audit against the original command, reads the latest item and handles a later row version if another stock transaction has since committed.

## Qualification and rollback

Use the same staging item and two signed-in operators to compare restock visibility on both builds. Check stock and history, a deduction with a second operator already viewing the report, a dropped response followed by same-command flag-off retry, authorization, and cleanup. Exercise an actual financial-v2 checkout overlapping a stock movement and reconcile the captured bill, payment, stock and movement/audit records. Use database lock observations to distinguish true overlap from two sequential requests.

`VITE_BACKEND_NORMALIZED_STOCK_MOVEMENT` enables new commands and requires catalog recovery. A compatible feature-off frontend routes new actions through the generic admin RPC but still delivers pinned commands using their original RPC and identity. Keep the ledger, history guards, table permissions and catalog row protections installed during rollback. Compare both terminal queues before any separately authorized production change. The F07 tracker and staging observations record the qualified artifacts and test outcomes.

# One-off expense creation and deletion

The Reports panel records actual paid expenses and computes totals by business day, category and payment method. Managers can add a one-off expense. Administrators can add and delete. Keep the recurring template, override and backfill operations on their existing paths. Preserve existing records, exact cash and UPI splits, expense dates, audit attribution, access rules and historical reads.

On the current staging release, measure the time spent locking and rewriting the primary snapshot, the time until the submitting terminal is ready and the time until a second terminal sees the expense and correct report totals. Record the snapshot version and digest. Repeat matched add/delete actions after migration.

Move each operation into an authenticated, organization-scoped server command. Add and delete must persist the expense change, audit, operational event and retry receipt atomically without touching app_state. Scope retries to the original venue, operator, command and payload. Delete checks the revision the operator reviewed. Older receipts, delayed replies and racing operators must never revive a deleted expense or remove somebody else's data. Keep legacy terminals and recurring operations compatible with authoritative expense records.

Verify cash, UPI and split accounting, queries over the correct business dates, role checks, safe response loss/replay, and sync on two independent terminals. Compare the one-off amount, payment split and profit before creation, after creation and after deletion. Verify recurring and revenue totals, prior expense history, bills and payments. Run independent code and architecture reviews and reconcile staging fixtures before any production decision.

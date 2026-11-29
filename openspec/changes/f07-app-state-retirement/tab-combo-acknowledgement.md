# Apply Combo followed by Reject Tab

## Defect and acceptance

The applying terminal can show its new package and included lines before it receives the server's new tab revision. The existing Reject command checks the revision it was shown. A rejection immediately after Apply can therefore fail even when no other operator has changed the tab.

A successful Apply must acknowledge exactly the revision transition caused by the submitted command. Capture both the previous and the persisted successor while the server holds the tab lock. Match the acknowledgement to the venue, signed-in operator, mutation, customer tab and combo application before using it. Updating a revision is safe only when the terminal can account for the matching visible tab contents. Never silently substitute the latest server timestamp or retry a destructive rejection against a later revision. Preserve the installed Reject precondition and all existing application/stock/billing behavior.

## Qualification

- Measure click → Apply acknowledgement → immediate Reject result and capture expected/actual revisions on the current staging build. Record whether realtime was deliberately delayed to expose the sequence.
- Verify immediate rejection of an acknowledged self-write, without refresh. Protect a click during pending Apply and a lost acknowledgement replay. A rejected tab retains its original applications, charges and included lines, and creates no bill or payment.
- Insert a real second-operator change before or after the first operator's Apply. A terminal missing the change must not close that newer tab without review. Replaying the Apply must not duplicate stock reservations or replace the original receipt with a later revision.
- Handle legacy receipts/queues and the compatible rollback path safely. Compare the primary snapshot and scoped fixture effects, run independent code and architecture reviews, and qualify in staging before a production decision.

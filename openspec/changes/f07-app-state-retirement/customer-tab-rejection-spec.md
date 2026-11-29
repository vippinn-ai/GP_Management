# F07 customer-tab rejection

## Goal and release boundary

A Manager or Receptionist can reject an open consumables tab with a reason. Both the submitting operator and another signed-in operator must see the committed outcome. Production access in this stage is read-only. Qualification includes an independent design review, independent implementation review, database transaction tests and shared-staging tests.

## Contract

The opt-in route uses `commit_customer_tab_rejection(jsonb)`. Capture the typed tab's exact `updated_at` revision when the operator submits. Persist the mutation ID, target, reason, audit ID and expected revision. The server authenticates the actor, checks venue access, and serializes with checkout and tab edits on the normalized tab row. Reject a stale revision, a closed tab, or a tab already linked to a bill. The server sets its own closing time, clears incoming continuation links, and records the rejection audit, compact event and replayable result in one transaction. Preserve item and combo history. Closing releases the reservation while physical stock, stock movements, bills and payments stay unchanged. A previously linked hop can be claimed again when the remaining ownership checks permit it. A different open consumer retains its own existing link.

Both full floor reads and by-ID refreshes must retrieve the tab revision. The submitting client verifies normalized closed/rejected state, reason, cleared continuation links, absent bill, and audit identity before acknowledging the action. The second operator consumes the event and refreshes the affected tab. New actions are enabled by `VITE_BACKEND_NORMALIZED_TAB_REJECTION`; previously queued commands keep their original route. Rollback uses the same code with that flag off so an interrupted new command can still replay.

## Measurements and acceptance

- Measure three legacy and three candidate two-operator rejections on the same staging UI. Record RPC and end-to-end timings, second-operator state, item reservation, snapshot version and fixture postflight. Isolate legacy snapshot lock/lookup, patch construction and update in rollback-only SQL.
- Exercise genuine transaction contention and both checkout/reject orderings. Only one terminal transition may win. The losing rejection must leave no audit or ledger row, and the losing checkout must leave no financial records.
- Cover stale tab revisions, item edits, billed and already-rejected tabs, continuation release, preserved historical lines and stock, exact replay and conflicting reuse of an ID. Verify old writers cannot reopen a committed rejection.
- Rehearse an interrupted acknowledgement and a disconnected observer, including recovery using the flag-disabled build. Record cleanup of all QA accounts, open fixtures and surviving evidence.
- Compare the installed legacy functions and their producers across environments. Document any prerequisite before considering production promotion. Keep the existing staging-only `reject_customer_tab_v2` endpoint available for its original caller contract.

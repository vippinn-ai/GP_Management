# Archive and Restore inventory items

## Scope and invariants

Move Inventory → Catalog → Archive and Restore from the generic admin writer to one server command. The admin submits the item ID, action, captured catalog revision, stable mutation and audit IDs, and optional archive reason. Authenticate the operator and venue on the server. Store the receipt, one audit, one compact realtime event and the item transition atomically. Preserve quantities, movement history, variants, prices, existing bills and identity. Restore clears archive metadata. Both actions must leave the primary snapshot version and contents unchanged.

Archive and adding to a billable session or open tab share an item lock. If the addition commits first, archive must reject and preserve the line. If archive commits first, adding must reject and preserve the archived item. Test both orders with independent authenticated operators and establish actual lock overlap. Unbilled hopped lines also block archive. A replay of a committed command returns the original event even after the opposite transition. Rollback clients must recover pending commands through the same endpoint.

## Staging acceptance

Time repeat legacy and candidate archive/restore pairs on a tagged nonzero-stock item. Record server duration, actor acknowledgement, second operator visibility and snapshot effects separately. Verify role denial, unchanged stock, audit identifiers, cleared archive metadata, both race orders and lost acknowledgement recovery on the feature-off build. Close scoped QA fixtures, reconcile durable effects and collect independent code and architecture review findings. Production requires a separate approval after staging.

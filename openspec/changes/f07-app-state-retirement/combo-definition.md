# Create and Edit Combo

## Business behavior

A venue administrator saves one combo definition. The operation must atomically persist the parent, price, applicable stations and minutes, fixed items, choices and options, plus one audit, event and durable receipt. Record one stable command ID, combo ID and audit ID when the operator submits. Retrying the command returns its original result. An edit checks the revision captured when the operator opened the form. A stale edit must preserve the winning definition. Handle game and consumables combos under their existing rules.

Existing applications keep their captured price, selections, quantities and related lines on open tabs or sessions. A fresh application after an edit uses the current definition. Overlapping edits and applications must each observe a coherent definition. The separate Archive/Restore toggle must continue working. Saving a definition must leave the shared app_state snapshot intact.

## Shared staging qualification

Time Create and Edit separately on the existing and candidate builds. Record server duration, creating or editing operator acknowledgement, second operator visibility and primary snapshot effects. With two independently authenticated operators, apply a tagged consumables combo to an open tab, edit its price and contents from the other terminal, and apply again. Verify both snapshots, item lines, quantities and tab totals. Confirm no physical stock movement or financial posting from the definition save. Test uncertain acknowledgements for both operations, including feature-off recovery. Reconcile and close scoped fixtures. Obtain independent code and architecture review and record what was exercised at each layer. Production needs separate approval.

## Deployment and compatibility

The candidate needs both `VITE_BACKEND_NORMALIZED_COMBO_DEFINITION=true` and `VITE_BACKEND_NORMALIZED_COMBO_READS=true` along with the existing catalog and realtime flags. Apply the schema before enabling the writer. Keep normalized combo reads on in the compatible feature-off build so queued requests can be reconciled from their original receipts. A browser holding a pre-migration bundle must refresh before applying a newly owned definition. The database rejects stale terms. Combo Archive and Restore still use the generic admin RPC and must be qualified separately for retirement.

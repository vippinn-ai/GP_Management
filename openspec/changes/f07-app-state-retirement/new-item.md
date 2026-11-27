# New Item

## Command and business behavior

An authorized venue administrator creates one active inventory item through a dedicated server command. The client generates one stable mutation ID, item ID, audit ID and any variant IDs before submission. The transaction creates the item with its opening quantity, sale variants, category if needed, and inventory_created audit. Opening quantity follows the existing behavior of recording the initial balance without a separate stock movement. Keep per-item pricing, barcodes, reusable-item, pack and base-sale behavior consistent with the create form. Existing catalog edits and availability transitions continue to operate on the new row.

The transaction writes a compact venue event and a durable receipt. A retry after a lost response acknowledges the original creation once. A different request reusing an identity fails without partial writes. The operation must preserve the primary app_state version and contents.

## Two-operator staging qualification

Measure legacy and candidate creation in the UI, timing server execution, the actor's confirmation and visibility on the second terminal. Verify a second operator starting a session can load a catalog snapshot before the creation, miss the create event while joining, discover the new item after subscription and add it to an open customer tab. Check line identity, price, quantity, stock behavior and absence of duplicate rows. Verify retry using the same pending command, including through the compatible feature-off build. Reconcile items, variants, categories, audit, events, commands and financial effects, and close or deactivate scoped fixtures.

Review code and architecture independently before enabling the staging candidate. Document measurements, exceptions and cleanup in this change's tracker. Production approval is separate.

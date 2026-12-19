# Production readiness review · 19 December 2026

**Updated decision — the combined release is on staging. Hold production.** Vipin accepts occasional 3–4.5 second sign-in. Keep timing cashier actions and other screens separately.

## Version and review boundary

| Source | Evidence |
| --- | --- |
| F13.1 fec5aba4 | Current transaction implementation based on main 0486ba85. Prior staging evidence covers version 03fa26da-56de-4d31-b0c6-ffcc0c50df34. |
| F17 9b1ac36d | Its POS changes were incorporated into F13.1 as source. F13.1 then added hosted ownership and recovery. Do not merge F17 again. |
| F18 7870fc02 | Descends from F17 precisely. Review used only the 29-file delta from F17 in an isolated copy. Dashboard changes applied cleanly. Kept both sets of imports in App.tsx. |
| Prior F13 e0f1dac0 | Comparison only. Do not bring its competing sync implementation into F13.1. Two capabilities below merit focused coverage. |

The original assessment below preceded implementation. A separate Codex reviewer subsequently reviewed the baseline and revised candidate. The reviewer found that a delayed read could overwrite newer payments, one unresolved payment could block later recoveries and a full reconnect could leave the Bill Register stale. After corrections, the independent reviewer found no remaining blocker for staging. An independent Codex agent performed the review. Human release approval remains separate. See the [staging test record](f13-1-progress.md#combined-implementation--19-dec-ist). No production access.

### Resolution of findings

1. The original operator and venue now retain a minimal reference across reloads. Conflicting receipts are held until verification. Financial reads publish in order. A status check never makes a new payment. Missing evidence stays visible for manager reconciliation, with rechecks backing off to once per minute. A command that never reached the server cannot be proven absent by a single empty response.
2. The active-floor check also reads the 16 most recent relevant event IDs, recorded in the same transaction. Missing changes are applied in order. An older gap rebuilds normalized data. Collection and grouped write-off verify balances. The new per-venue row serializes relevant event publications, so assess sustained traffic before release.
3. The editable business profile uses the stored values. Theme and receipt display changes are separate. The patch below is retained as historical evidence and already applied in the combined branch.

## Findings in priority order

### 1. Recover uncertain payments across a reload before accepting further payment

In src/dataGateway/financialRpcClient.ts, both V2 financial commands look up the original result after a missing response. The earlier staging tests proved that path with the lookup available. If both requests fail, src/App.tsx keeps the checkout ID in checkout state and adjustment IDs in financialAdjustmentMutationIdsRef. A reload loses those references. src/dataGateway/orderRecovery.ts handles rejection and hopping only. Earlier F13 had a separate financialRecovery.ts.

This is a reconciliation risk. No duplicate collection was observed. Preserve a minimal reference by venue, cashier, affected orders and original command ID before dispatch. On reconnect or reload, check the original receipt and balance, show the result and hold conflicting operations until resolved. Do not automatically submit a second payment. Test a lost issue, full and partial collections, unsuccessful lookup, reload, cashier change and concurrent collection from another till. Verify actual payment count and amounts.

### 2. Confirm financial and stock freshness when notifications are missed

The visible-floor check in supabase/f131-order-recovery.sql and src/dataGateway/normalizedGateway.ts compares active orders and unresolved hops only. src/dataGateway/normalizedRealtime.ts handles renewed subscription. A standalone payment or restock does not need to change a live order. An open register or inventory page can therefore be stale while the floor appears current. The earlier fallback test proved table and tab visibility only.

In src/panels/BillRegisterPanel.tsx individual bill actions check normalizedRowsActionable. Grouped Settle and Write Off check selection alone. Those groups come from appData.bills in src/App.tsx. Verify current balances for the selected group before enabling confirmation, including after focus or reconnect. Include standalone collection and stock revisions in missed-event recovery or explicitly pause affected actions until the scoped read succeeds. Test with one socket blocked while HTTP still works. Confirm that both the register and stock update without a manual reload, stale group actions stop and no full app_state is requested.

### 3. Keep display branding separate from the stored profile

Confirmed regression in the uncorrected combination. Changing only a footer in a legacy-profile fixture also replaced the name and address and cleared the prior phone. F18 used displayProfile to initialize and refresh businessDraft, which saveBusinessProfile writes back. [The correction](f131-f18-profile.patch) keeps stored values in the editor and leaves display branding in previews. It applied cleanly in a dry run against F18. [The browser regression](../scripts/f131-branding-review.mjs) failed before and passed after correction. No real profile changed.

The physical printer bridge has its own fixed header in scripts/gpos80/bridge/receipt.py. Updating the web app does not update that installed bridge. Verify a newly issued bill, both copies, an older reprint, QR and cut on the Windows setup.

## Architecture assessment

Keep the existing hosted design. POS and Dashboard share commands. The F17 full local snapshot store is restricted to a browser without a configured backend. The hosted profile disables automatic whole-document saves and uses server membership, ownership triggers, order revisions, scoped commands and receipts. A manager transfers the linked chain in one transaction. Keep settlement available to any authorized cashier. F18 themes use browser storage scoped to user and venue. The separate venue till is a different entry point. Its build is not evidence of hosted POS behavior.

Per-order dispatch permits independent work. Ordered event publication protects read order but can delay later updates behind slow reads. Keep testing the last observer alongside the cashier. Customer edits in supabase/f131-customer-profile.sql update linked history and publish all affected IDs. Check a long customer history for excessive request size before broad rollout. Legacy settings retain shared-document dependencies. Preserve the staging route guard.

## Combined local evidence

- 804 tests across 96 files passed. Default, staging-profile and separate venue builds passed. Hosted-profile local bundle SHA-256 6007de67ad84a49dbef3c276a41959126b222c3a8f4961cd98d0597d7d11b537. The main bundle size warning remains.
- 67 Chrome fixture scenarios across six F17 suites passed, plus the profile regression. Repeated with locally copied dependencies after a linked dependency directory prevented Vite from serving fonts. The local fixture uses local permissions, so its manager behavior cannot qualify hosted transfers.
- Disposable PostgreSQL checks passed including ownership, settlement, receipt replay and reversible catalog permission restoration. Printer worker tests passed 12 with one QR test skipped for a missing dependency.

## Release status

1. Completed all three corrections and independent review.
2. Completed combined hosted staging tests with three cashiers and three viewers on one machine. The test venue reconciled at ₹820 with no balance due. See the tracker for disconnect tests, reloads, timings and remaining coverage. The original local evidence above predates integration. The final suite reached 812 tests and all 13 receipt bridge tests passed.
3. Check Windows POS and actual printers manually when available. Verify the installed bridge, browser scaling, cached frontend replacement and unresolved actions on each device.
4. Separately authorize production preflight, verified backup and compatible recovery. Require explicit release approval. Do not roll back sales or restore old direct-write privileges on a live venue.

## Final acceptance update · 19 December 2026

Vipin confirmed completion of physical Windows POS and receipt tests. Staging acceptance is complete for fc2bfd01. See the [final acceptance record](f13-1-progress.md#final-acceptance--19-dec-ist) for legacy queue tests, the missed-update test, the intermittent WebKit startup observation and the reconciled ledger. Production remains a separate decision with live preflight and backup checks outstanding.

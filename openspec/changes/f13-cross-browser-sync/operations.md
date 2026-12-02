# F13 till rollout and recovery

Use the verified candidate for the exact environment. A staging asset references staging Supabase and is unsuitable for production. Verify the active Worker, backend host, applied functions/grants, terminal trigger and supported roles immediately before rollout. Record each terminal, browser profile, operator, build, queue depth and any unresolved operation references. Bring dormant profiles online and reconcile the original actor and venue. Preserve all rows, receipts and till storage.

## Cashier actions

- **Checking financial operation.** Keep the displayed reference. Continue unrelated work. The till checks status with the original actor and venue after reconnect or sign-in. If this persists, give the shift lead the reference and approximate time. The lead verifies the committed mutation record, bill and payment together. A missing lookup alone cannot establish failure. Never issue a new payment or clear browser storage to resolve an unknown outcome.
- **Confirmed, updating register.** The command succeeded. Let the register refresh and use its normal receipt/reprint control if additional receipt data was unavailable. A recovery lookup does not automatically print again.
- **Stale screen.** Reconnect and bring the tab into the foreground. The floor and Bill Register automatically reconcile; a stale or permission conflict on a command requires reviewing the authoritative state before acting again.
- **Older rejection awaiting reconciliation.** Use its originating profile and verify the original venue/actor before resolving it. An old unbound entry cannot be safely dispatched to a newly selected venue. Keep its ID and seek an independent lookup.

## Acceptance and rollback

Before promotion build and checksum both a candidate and a same-source rollback for the target environment. The rollback disables peer recovery and new normalized rejection, suspends new session rejections, and retains support for recognizing persisted commands and financial status reconciliation. Keep additive SQL, both rejection handlers and terminal guards. Do not roll back by dropping the status ledger, changing stored commands, or restoring a database snapshot. If one till disagrees with verified financial data, suspend dependent operations, stop rollout, and reconcile read-only before any intervention. Production writes require immediate owner approval.

## View coverage

Floor and sale monitor live sessions, pauses, item/combination lines, active tabs and closures. The normalized Bill Register monitors its current filtered and loaded rows, payments, and related bills for receipt rendering. Register order and page membership participate in comparison. Historical report, inventory report and customer history queries already fetch on open and are refreshed again on return or reconnect. Recurring expense reporting keeps its specialized reconciliation. Broader historical summaries, management/settings, user changes, tax configuration, counts outside the active floor, physical printing and WAN-offline operation retain their individual workflows. No ten-second durability claim applies to those screens.

Record actual phase times separately. Till-local peer check samples are available through window.__GP_PEER_CHECKS__.getSamples(). Their bytes measure decoded JSON size and their durations measure read time. Collect DOM timings from the independent test observer. Exclude credentials, IDs identifying customers, and bill contents from shared evidence.

## Bill Register membership policy

The forward migration `supabase/migrations/20261201162404_f13_register_membership_reads.sql` changes SELECT on bills and payments for every authenticated caller, including reports and direct API reads. It checks the actor's active rows in `organization_members`. The three write policies retain the previous membership predicates. The explicit rollback is `supabase/f13-rollback-register-membership-reads.sql`. Both files use an atomic transaction and fail immediately on table lock contention.

Qualify changes to the membership helper, membership-table RLS or grants against this contract. Historical Phase 1, 7 and 9 bootstrap scripts recreate a permissive ALL policy. Running one on an upgraded installation requires reconciling the complete policy inventory before treating the Bill Register as qualified. Confirm four authenticated policies on each target, unchanged membership-table policy and grants, comparable projections for linked and ordinary bills, and authorized and denied operations. Use `F07_PG_DEPS=/path/to/embedded-postgres-dependencies node scripts/verify-f13-register-membership-local.mjs` for the disposable PostgreSQL regression.

## Compact register rollout

Install the additive migration `20261201171558_f13_compact_register_reads.sql` before serving the compact client. Verify the installed functions use caller permissions, authenticated operators can execute them, and anonymous clients cannot. Keep the previous `read_peer_view` contract available for open tills and rollback.

Measure three separate outcomes when qualifying the register. Record when the visible row appears, when the selected receipt contains its full lines and linked payments, and when the cashier receives confirmation. Record the decoded bytes for the list and any automatically requested receipt together. A 95-byte unchanged digest response measures an idle check. It cannot establish checkout response size or latency.

A row can appear while its receipt is loading. Open a financial action only after the selected bill or group is verified for the current actor and venue. If verification fails, keep the displayed error and reconcile the bill by its original identifier before acting.

## Private register wake and rollback

For candidate `a5185ac`, apply `20261202050255_f13_private_register_wake.sql` before the client rollout. Verify an actual authorized private channel join and matching committed event ID. The only payload used by the register is the durable event ID. Both the ordinary event subscription and the private hint cause an authorized read. Test with both transports withheld to qualify missed-event recovery.

Reverting the client stops its private channel joins. The database trigger continues to run until the database rollback is applied. To remove the incremental publisher, run `supabase/f13-rollback-private-register-wake.sql` against the verified target under the deployment rules. Verify removal of the trigger, helper and policy, and check ordinary cashiers still reconcile through the durable operational event and regular register read. A schema lock conflict leaves the transaction unapplied. Reconcile and reschedule a safe window if that happens.

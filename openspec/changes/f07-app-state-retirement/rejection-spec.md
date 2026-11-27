# F07 · Session and customer-tab rejection

Draft for workstream 2. Deliver session rejection first. Use its verified contract as the starting point for customer-tab rejection.

## Baseline before implementation

Both rejection handlers in supabase/phase4-reject-rpcs.sql lock and rewrite the shared snapshot. The 27 November production catalog inventory also found a direct table reference in both installed handlers. Compare installed definitions, grants, active frontend callers and feature flags before treating the checked-in SQL as the deployed contract. Trace pause handling, continuation, billability and stock reservation ownership through checkout and rejection. Record which side effects each operation requires.

On staging, capture the source and observer view before and after a representative session rejection. Record server lock wait, time spent updating the snapshot and elapsed time until a separate operator sees the committed change. Record the fixture, build, RPC version and timing method for a comparable rerun.

## Proposed command

The client sends the target, expected revision, command ID and operator-entered rejection details. The server authenticates the actor and verifies venue access, permissions, entity state and eligibility against authoritative rows. In one transaction, update the relevant rows, apply eligible reservation and pause changes, record the actor audit and publish a compact operational event through the existing transactional event table. Persist a replayable result. A retry of the same command returns the recorded outcome. Reuse of its ID with different input fails. The command must complete with application access to app_state disabled.

## Acceptance and rollout

- Compare floor visibility, continuation links, pause history, receipt eligibility, stock counts and actor audit against baseline fixtures. Cover open, already rejected, billed and continued records.
- Race two rejections and race rejection against checkout. Verify exactly one terminal transition and no duplicate stock restoration, bill or audit effect. Repeat with stale entity and stock revisions.
- Drop the response after commit, reconnect and retry. Verify the originating terminal recovers the outcome and an independent operator sees it live and after reload.
- Repeat baseline measurements under the same staging conditions. Attach results and independent code review to the tracker. Verify supported older clients cannot overwrite a committed rejection before enabling the new path.
- Qualify session rejection first. Repeat the baseline and acceptance cases for customer tabs, including tab-specific inventory handling, before their cutover.

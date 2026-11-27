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

## Session command and qualification

The installation requires the operational mutation ledger introduced by game hop. The authenticated RPC is `commit_session_rejection(payload jsonb)`. Send organization, mutation ID, kind, entity type and entity ID, with `reason`, `expected_revision` and `audit_log_id` inside the command. The server supplies the rejection timestamp, operator, pause closure, released continuation IDs and event. Retain the full timestamp precision of the session revision. Replay the same ID and payload after an uncertain acknowledgement. The client verifies the normalized session and actor audit before confirming the action. The observer consumes the committed event through normalized realtime.

A rejected session no longer reserves availability. Preserve the item rows and physical stock. Exercise the normalized candidate in the checkout ordering harness with `E2E_NORMALIZED_SESSION_REJECTION=true`. Preserve default legacy coverage. The local PostgreSQL proof additionally holds the winning transaction open until an independent session is waiting on the same locked row. Recheck both terminal orderings, older profiles and interrupted acknowledgements on staging. The production decision requires the measured shared-staging results and an explicit promotion decision.

### Rollback with a pending action

Use the candidate frontend built with `VITE_BACKEND_NORMALIZED_SESSION_REJECTION=false` to stop creating new commands. Keep its RPC, ledger, terminal guard and queue reader installed. This version routes a persisted `rejectionRevision` to its original RPC. The preceding frontend predates that field. Restoring the preceding frontend requires all affected profiles to have drained their new commands and reconciled their outcomes. Staging acceptance includes a lost acknowledgement followed by a reload onto the feature-off build in the same browser origin.

For the read-only catalog check on the target project, compare the installed legacy body with checkout MD5 `fe7f0231dfa0f6a9a4a8b2753732b3bb`. Record definition drift and grants before inferring production behavior from source.

```sql
begin read only;
set local statement_timeout = '5s';
select p.oid::regprocedure as signature,
       md5(replace(p.prosrc, chr(13), '')) as body_md5,
       position('public.app_state' in p.prosrc) > 0 as references_snapshot,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anonymous_exec
from pg_proc p
where p.oid in (to_regprocedure('public.reject_session(jsonb)'),
                to_regprocedure('public.commit_session_rejection(jsonb)'));
rollback;
```

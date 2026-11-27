# Production prerequisite for F07 session rejection

The production legacy session rejection function differs from the version used for the staging baseline. On 27 November 2026 the production source lacked the staging handler's actor/role validation, shared command-ID lock and replay-target checks. It also kept typed continuation links on the rejected session. During a mixed-version rollout, older browser queues can still call this function. Upgrade this one legacy handler before enabling the normalized command in production.

## Read-only catalog evidence

Both projects reported owner `postgres`, security definer and `search_path=public` for both rejection endpoints. Their execute grants were `postgres`, `authenticated` and `service_role`. Both projects also returned identical role/access, patch and error helper bodies.

| Function | Production raw body MD5 | Production LF MD5 | Staging raw body MD5 | Staging LF MD5 |
| --- | --- | --- | --- | --- |
| `reject_session(jsonb)` | 6b72173be6389bc9b97fbc7035915fc8 | f8ce42e2b57fe2a34b187bc3e1c5536e | 70e083b3bdabb55ac2d9fbef775c143a | fe7f0231dfa0f6a9a4a8b2753732b3bb |
| `reject_customer_tab(jsonb)` | 5663ab66a420913e9293515c16926d30 | c3bdf24959adf17d7a7b2afbb0a9b05b | 2779775f7a549e6f564ad1d8a0387a97 | 9b684b6f028eab03c5643e7cd051b5f2 |

Raw uses `md5(pg_proc.prosrc)`. LF removes carriage returns first. Git revision `0cc5d4af453a4204144ebae466d486bc44c91ce3` supplies the production-equivalent SQL, including the installed patch helper. Revision `428505d0515f512d33ca52dc333df4542e050771` supplies the reviewed staging-equivalent session function. The tab hashes document a separately scoped future migration.

## Rehearsed SQL and release order

1. Reconfirm the database project reference `rrdwbxvuwrbxefarxnse` and the installed catalog just before an authorized production release. The staging reference is `tkbdyzxwwbhkpztgjjxh`. The generator works offline. Print its SQL to a file for review with `node scripts/build-f07-rejection-prerequisite.mjs > /tmp/f07-session-rejection-prerequisite.sql`.
2. The generated transaction checks the current signature, owner, search path, execution privileges, source body and four helper bodies. It replaces only `public.reject_session(jsonb)` from the checked-in source and verifies the result and preserved grants before commit. Re-running it against the qualified result is a no-op. A guard failure requires a new catalog comparison.
3. Install the normalized rejection SQL with the frontend feature off. Confirm both rejection RPC contracts, the ledger and terminal guard. Recheck that the legacy customer-tab hash and grants match their pre-install values.
4. On the lounge laptop and mobile browser profile, identify the running build, bring each online, drain outstanding operations and verify Synced. Check the current build and flag on both after refreshing. Confirm any previously offline profile is accounted for before treating every terminal as upgraded. An in-flight old command can still use the qualified legacy rejection RPC. A queued normalized command requires a client that recognizes its persisted revision marker.
5. Enable the qualified frontend after staging acceptance and production approval. For a frontend rollback, use the same queue-aware build with the rejection flag off and retain both RPCs, the ledger and the terminal guard. An earlier build can return only after every normalized command has been reconciled on its originating profile.

## Local results

`scripts/verify-f07-session-rejection-local.mjs` creates a disposable PostgreSQL cluster. The 17.12 rehearsal installed the historical CRLF definitions, checked the production fingerprints, applied the generated prerequisite, and compared all public functions' body hashes, OIDs, owners, execution grants and configuration. Only the session function body changed. An unexpected search path stopped the transaction. Repeating the qualified installation preserved the entire catalog.

A command committed by the original production-equivalent handler replayed on the upgraded handler with the same event, one audit and no second snapshot increment. A new legacy-format command then closed its fixture with the authenticated audit actor, released its typed continuation links, advanced the compatibility version once, and returned the original event on retry. Both directions of cross-version command-ID reuse were refused. With the snapshot table subsequently unavailable, all normalized transaction, stock, replay and overlapping checkout/rejection proofs passed. Shared-staging observer measurements and browser rollback evidence live in the separate staging report. Production checks in this rehearsal were read-only.

### Event index during promotion

The normalized migration creates an index on operational event mutation IDs. Building this index inside its transaction takes a lock that can hold up new operational events. Schedule the install during a quiet window and use bounded lock and statement timeouts; staging used three seconds and 30 seconds respectively. Alternatively, prepare the same partial index concurrently in advance, outside a transaction, and verify its definition and validity in the catalog before running the migration. A timed-out or invalid index needs reconciliation before proceeding.

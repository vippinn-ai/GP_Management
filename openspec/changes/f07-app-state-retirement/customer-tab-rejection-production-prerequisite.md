# Customer-tab rejection production prerequisite

The 27 November 2026 read-only inventory identified different legacy tab commands on production and staging. The production command checks the event ID before acquiring a tab-specific lock. The staging command checks command identity under the shared mutation lock, binds the audit to the signed-in operator, and clears the tab's typed continuation array. Older frontend queues can call the legacy endpoint during rollout. The local rehearsal qualifies upgrading that endpoint before enabling normalized customer-tab rejection.

| Function | Production body MD5 | Staging legacy body MD5 | Production-equivalent Git source |
| --- | --- | --- | --- |
| `reject_customer_tab(jsonb)` | c3bdf24959adf17d7a7b2afbb0a9b05b | 9b684b6f028eab03c5643e7cd051b5f2 | `0cc5d4af` |
| `open_customer_tab(jsonb)` | ae7d4393c979302043c45323d53cdd7b | 04a233f457debeb000b150663fbd577b | `56aec8ab` |
| `link_customer_tab_continuation(jsonb)` | 513a69a911d89c7c7a4a919f420cc690 | 15ca3a5cd44c7786a151821eb2dbf76e | `c947577f` |

Each fingerprint is `md5(replace(pg_proc.prosrc, chr(13), ''))`. The staging catalog also contains a separately named `reject_customer_tab_v2`. The F07 command uses `commit_customer_tab_rejection`.

## Rehearsal and future cutover

- Generate the prerequisite offline with `node scripts/build-f07-rejection-prerequisite.mjs customer_tab > /tmp/f07-tab-prerequisite.sql`. Run the disposable database proof with `F07_PG_DEPS=/tmp/f07-local-pg node scripts/verify-f07-session-rejection-local.mjs --customer-tab`, using the PostgreSQL 17 package from the session proof.
- PostgreSQL 17.12 replayed an actual old command after the upgrade and returned the original event. The prerequisite generated one targeted function replacement. Local catalog comparison covered every public function's OID, source, owner, grants, search path and security-definer setting. Repeating the installation preserved those values.
- With the snapshot table unavailable, the normalized command closed the tab and cleared its incoming links. Its two 3-unit packs released six available units. Physical stock, sale lines, combo rows and the sibling tab's pre-existing continuation were preserved. A different tab could claim the free source using the verified production open/link functions. A stale open against the original ID returned its existing ID, and a stale link to the rejected tab failed. The database retained the rejected state.
- The older open/link commands use their own replay rules. The old link producer checks the target tab and source game. It does not enforce global exclusivity across simultaneous claims on different tabs. The rejection receipt lists sources detached from its target. Eligibility for another tab also depends on other existing consumers. A production-fingerprint quantity-edit RPC changed one pack to two and advanced the parent revision. A second operator using the prior revision received a conflict. The two-pack edit remained on the open tab and the stale command produced zero ledger, audit and event rows. The tests cover supported application writers.
- On an approved future release, recheck the target project `rrdwbxvuwrbxefarxnse` and fingerprints. Apply the tab-specific prerequisite, verify the legacy tab definition and its grants, and compare the unaffected producers. Install the normalized SQL with the feature disabled, then qualify both browser profiles and drain or reconcile paused queues. Use the queue-aware feature-off build for rollback and keep both RPCs and the mutation ledger available for retries. Shared-staging acceptance and explicit production approval precede cutover.

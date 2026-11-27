# F07-01 staging acceptance · 27 November 2026

## Scope and results

Base c0e0d21, branch codex/f07-slowness. The additive SQL is installed on staging. Two isolated Chrome contexts loaded the candidate assets against the actual staging authentication, database, RPC and realtime services. The shared staging Worker continued serving its previous assets. Production was read-only.

| Trial | Server hop | User-visible result | Reconciliation |
|---|---:|---|---|
| Normal hop, fixture 1795763080938 | 81.253 ms | Manager continuation 787 ms, observer station available 1,292 ms from click. HTTP headers at 336 ms. Exact replay returned the original event. | Station reused. Two sessions billed on one receipt. |
| Lost response, fixture 1795763339336 | 48.178 ms | Stale revision rejected, same-ID retry and observer reconnect succeeded. The automated continuation click timed out. | Recovered through the continuation banner and billed both sessions on one receipt. Fixed the modal and retry paths before retesting. |
| Paused session, fixture 1795763537208, final candidate | 41.848 ms | Browser withheld the committed reply. Manager retried from checkout and received the same event. A disconnected receptionist recovered the station 3,698 ms after the original click. Stale revision and different-actor reuse were rejected. | One pause closed. Released station reused and both sessions billed on one receipt. |
| Simultaneous checkout and hop, fixture 1795763607086 | Hop rejected | Held both operators' real requests until both were ready, then released them. Checkout returned 200 and hop returned 400 with a business conflict. | One session, one bill. |

The first connected-observer result used an intermediate candidate. The final candidate observer timing includes intentional disconnection and reconnection. The old staging observer sample was 8,347 ms. Samples differ in scenario, history and connectivity and do not establish a percentile or a production latency guarantee. The 5,830 ms old server measurement used an expanded history fixture.

Final database readback found zero open sessions and tabs. All four named fixtures were billed. Both QA roles were deactivated and their local credentials file removed. The legacy document stayed at version 761 with content MD5 d3abad0eb170270d070d72ba8f135b0b. A rollback-only attempt to reopen the originally billed normalized hop hit the terminal-state guard. F03 remains separate.

## Reproduction and rollout

Use the project role-account staging utility for a unique run. Build the candidate for the staging project with normalized bootstrap, live reads, realtime, operational RPC writes, financial v2 and VITE_BACKEND_NORMALIZED_GAME_HOP enabled. From the checkout containing the staging E2E environment and temporary role file, run the candidate's scripts/verify-f07-hop-staging.cjs with E2E_RUN_ID and F07_DIST pointing at those assets. The default exercises the paused, interrupted hop. Set F07_SCENARIO=checkout-race for concurrency. Reconcile each logged synthetic customer and deactivate the roles after testing. After any interruption recover the existing customer from the continuation banner before repeating.

Independent review covered concurrency, overwrite protection, queue recovery, billing and the observer. Two regression tests cover a missed event and event ordering across a rejoin. Final build and 570 unit tests passed.

Before enabling production, establish a supported-client cutoff for old cached/offline builds and snapshot writers, rehearse normalized recovery, and run repeated same-size connected-observer comparisons on the final shared staging build. Keep the command flag disabled until the compatible frontend, SQL and terminal guard are verified together. The whole-document restore/backfill cannot safely roll back normalized hops. Production promotion requires the owner's explicit approval.

The subsequent [shared staging rehearsal](shared-staging-rehearsal.md) completed the shared frontend deployment, repeated timings and client upgrade trials. The production device and writer cutoff remains open.

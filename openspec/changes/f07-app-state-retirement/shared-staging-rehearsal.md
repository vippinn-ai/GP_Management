# F07 shared staging rollout rehearsal

27 November 2026. Application commit `534629e`. At 13:34:57 IST Cloudflare activated version `ebf3e5a3-90e8-4a25-b2e9-de8c9fd06d1c` on `gp-management-staging-pages`, replacing `7cec0348-d46d-448f-9f7a-dcb364476204`. Deployment `3fc07cc4-fcd7-465a-9e25-0de3e713343e` received 100% of staging traffic. The public HTML and entry JavaScript matched the tested candidate byte-for-byte. Entry changed from `index-DLA4hvSl.js` to `index-CpePr0To.js`, SHA-256 `78c30b503fe0b7576aa39294064870700e939371c34019be9d9fb5478c7df79d`. Both versions use the staging Supabase project. Production kept its existing deployment.

## Connected measurements

A Manager and Receptionist signed in independently on the shared site. Each trial used an available Playstation station, a fresh synthetic customer, group play and a continuation on the released station. Each paired row set closed on one bill via checkout v2. Browser requests went to the real shared Worker and staging backend. Times are milliseconds. Server is the RPC's recorded processing duration. The other three times are from the confirmation click to HTTP response headers or first visible UI as detected by Playwright. All six ordinary hops returned HTTP 200.

| Shared build and trial | Fixture suffix | Server | HTTP headers | Manager continuation | Receptionist sees Available |
|---|---|---:|---:|---:|---:|
| Baseline 1 | 1795766453623 | 497.0 | 910.1 | 1294.1 | 9353.0 |
| Baseline 2 | 1795766498788 | 556.2 | 861.2 | 1285.3 | 6307.5 |
| Baseline 3 | 1795766635042 | 521.9 | 772.1 | 787.3 | 8349.1 |
| Candidate 1 | 1795766811322 | 203.7 | 488.2 | 1286.7 | 1790.9 |
| Candidate 2 | 1795766827857 | 197.3 | 548.5 | 1288.1 | 1791.2 |
| Candidate 3 | 1795766844284 | 88.4 | 320.4 | 784.2 | 1287.1 |

Median server processing fell from 521.9 to 197.3 ms, HTTP headers from 861.2 to 488.2 ms, and observer visibility from 8,349.1 to 1,790.9 ms. Manager continuation was 1,285.3 and 1,286.7 ms respectively. With three observations per build, nearest-rank p95 equals the largest sample. These are single-station sequential staging samples with growing QA history. Polling granularity is visible in the UI times. They do not estimate production tail latency.

## Client upgrade and recovery

- **Unsent legacy command.** A known failed network request left the old manager checkout offering Retry before deployment. After activation the still-open old tab retried the original mutation ID through `hop_session`. The station was reused, both sessions were billed on one receipt, and the same profile refreshed onto the new build. Fixture 1795766667120.
- **Lost legacy acknowledgement.** A tab opened before deployment committed a legacy hop after activation. The harness dropped the response. By the pre-refresh queue inspection the command was already absent. Readback found exactly one matching legacy event and audit. The new build recovered the customer through its continuation banner and issued one bill. Fixture 1795766674451. Mutation `op-db883092-f1cf-4dc2-9f8c-c96061666e33`, event `event-c278836f-7467-4084-bb85-f25a85b351df`.
- **Mixed versions.** The receptionist's existing old page was offline over activation. It reconnected, saw the new client's active customer and observed `commit_game_hop` release the station in 1,793 ms from the manager click. A reload served the new entry and preserved the released state. Continuation, reuse and billing passed. Fixture 1795766501257.
- **Compatibility document.** The mixed-version normalized hop and the three connected candidate trials left `app_state` at version 766 with identical SHA-256 of the REST JSON serialization, `ac7136f549c76d31a541e6a542e768452a584a4094d8a1ef9a54472d15e6d178`. No open sessions or tabs at either boundary.

### Cold upgrade with a committed legacy command still on disk

A separate staging fixture simulated a cached old client with the archived entry bundle and captured old shell. The archive matched its recorded asset digest. Authentication, writes, readback and the upgraded page came from live staging. The submitting client missed realtime and the successful HTTP reply. Before reload its persisted legacy hop was `failed`. After loading F07 on the same origin the queue showed `conflict`. One existing legacy event and audit identified the authoritative outcome. Using the recovered continuation on the new frontend, the operator reused the station and billed both sessions once, without resubmitting the hop or clearing storage. Fixture 1795766877744, mutation `op-6f20957d-4f23-4c38-80b0-45d76fb8d396`, event `event-d58f74e3-a9f9-4374-b872-5598606eb6c2`. This sixth legacy hop ran after the snapshot comparison. A conflict indicator alone cannot tell an operator whether a legacy hop committed.

## Production cutoff

Inventory active and offline operator terminals and browser profiles. For each returning legacy client, reconcile pending/failed commands against their original RPC, mutation ID, canonical session, event, audit and bill before refreshing. Verify the replacement asset and normalized hop route per supported terminal. A page staying open can continue issuing legacy commands. A direct request to the previous JS URL returned HTTP 404 after activation even though the deployment requested one day of asset retention. Recovery should load the current shell and avoid relying on the old URL. Preserve local pending queues and the normalized mutation ledger. If terminals or snapshot writers cannot be accounted for, enforce a server-side cutoff on every incompatible route, including direct snapshot writes where permitted, before promotion. Preserve same-ID normalized replay for already-issued commands. The session closure trigger covers reopening, not every legacy snapshot operation. Restoring an old snapshot would discard newer business state.

## Final readback

Ten distinct customers had twenty closed sessions and ten bills. For every customer, readback verified one hop event, one hop audit, the downstream session’s explicit continuation link and a shared bill ID on both sessions. The final staging floor had zero open sessions and zero open tabs. Snapshot version 767 includes the final intentionally legacy cold-upgrade trial. The earlier matched version-766 fingerprints bracket only the four normalized hops.

The staging account utility verified the Manager and Receptionist for run `f07-shared-20261127-b` were inactive and removed the temporary credential file. Independent review confirmed the cutoff guidance and the need to distinguish the live returning-tab tests from the simulated cached-client test.

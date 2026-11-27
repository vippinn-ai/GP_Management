# F07 session rejection staging measurements

## Legacy baseline on 27 November 2026

Three serial trials used the deployed staging Worker, its verified startup-release module and the staging Supabase project. A Manager started a unique synthetic session on Playstation while a separately authenticated Receptionist watched the same station. Both saw the occupied station before the Manager submitted a rejection. Each elapsed time starts immediately before the rejection click. The manager and receptionist measurements end when the station's Start control is visible. Browser and network time are included. Server duration is the legacy RPC’s own marker, which precedes event insertion and transaction commit.

| Trial | Request issued (ms) | HTTP 200 headers (ms) | Server (ms) | Manager (ms) | Receptionist (ms) | Snapshot version |
|---|---:|---:|---:|---:|---:|---|
| a1 | 52 | 776 | 538.902 | 811 | 9,384 | 767 → 768 |
| a2 | 53 | 921 | 641.234 | 1,301 | 8,352 | 768 → 769 |
| a3 | 55 | 730 | 496.207 | 815 | 5,874 | 769 → 770 |
| Median | 53 | 776 | 538.902 | 815 | 8,352 | |

Each trial issued one legacy RPC and left one closed, rejected session with the requested reason, one rejection event, one rejection audit and no linked bill. The observer still showed the station available after reload. The two temporary test accounts were deactivated and their credential file removed. These were active sessions with no billed items or incoming continuations. The three samples do not establish busy-window or mobile latency.

The browser data does not isolate database lock acquisition or the snapshot rewrite. The [rollback-only SQL probe](rejection-baseline-timing.sql) checks the installed legacy body and exact staging fixture provenance before timing the locking SELECT, patch construction and row UPDATE. The locking SELECT includes row lookup time. Its duration is an upper bound on time blocked behind another transaction. The probe executed successfully against disposable PostgreSQL 17 with source definitions and a synthetic fixture. Three serial shared-staging probe transactions returned the following milliseconds.

| Trial | Locking SELECT | Build patch | Rewrite row | Server total |
|---|---:|---:|---:|---:|
| 1 | 0.462 | 163.099 | 121.440 | 901.163 |
| 2 | 0.413 | 159.063 | 135.880 | 327.906 |
| 3 | 0.341 | 149.627 | 98.449 | 265.436 |

The median locking SELECT took 0.413 ms. Constructing the patch and rewriting the snapshot took median times of 159.063 and 121.440 ms respectively. Every sample rolled back. Snapshot version 770 and MD5 `e3a4ba70a6af85251b526f9f7c0f074b` matched before and after all three. Postflight found zero retained probe sessions and zero open sessions. The installed body used CRLF with raw MD5 `70e083b3bdabb55ac2d9fbef775c143a`. After CRLF conversion, the entire body matched the checked-in LF source byte-for-byte.

[Staging observations and postflight](rejection-staging-observations.json)

## SQL probe inputs and execution

Use a fresh TLS-verified connection to staging project `tkbdyzxwwbhkpztgjjxh` for each trial. A direct connection has hostname `db.tkbdyzxwwbhkpztgjjxh.supabase.co`. A Supabase pooler connection must have a `.pooler.supabase.com` hostname and user `postgres.tkbdyzxwwbhkpztgjjxh`. Supply the connection as an ignored local `STAGING_DATABASE_URL` or through the database administration console. The probe has no credential input in its SQL text.

Run the complete SQL file as one transaction. It needs a database administration session that can read function source and create temporary functions. The script verifies the first browser trial's exact closed QA row, its originating staging actor and LF-normalized legacy source-body MD5 `fe7f0231dfa0f6a9a4a8b2753732b3bb`. If any assertion fails, roll back the transaction and investigate the mismatch. The trial inserts an isolated synthetic normalized row with a fresh identifier and leaves the snapshot untouched before the first locking SELECT. A two-second lock timeout and 20-second statement timeout bound the operation. All writes and temporary definitions roll back. Compare the snapshot version and digest before and after the trials.

## Candidate and recovery on 27 November 2026

The staged frontend served `/assets/index-ChcDIbir.js`, SHA-256 `e989735e849c6600720f6ac014ee93f625dc40bee338c19f5b1e793f843ff30e`. The same station, Manager/Receptionist roles, browser setup and click-to-visible endpoints were used. Each row represents one fresh synthetic rejection that called `commit_session_rejection` once. Postflight verified one `reject_session_v2` event and one rejection audit per fixture, the exact reason, no linked bill, and an available station after an independent observer reload.

| Trial | Request issued (ms) | HTTP 200 headers (ms) | Server (ms) | Manager (ms) | Receptionist (ms) | Snapshot version |
|---|---:|---:|---:|---:|---:|---|
| c1 | 59 | 284 | 71.183 | 790 | 1,921 | 770 → 770 |
| c2 | 41 | 367 | 180.867 | 802 | 1,303 | 770 → 770 |
| c3 | 46 | 313 | 109.310 | 808 | 1,308 | 770 → 770 |
| Median | 46 | 313 | 109.310 | 802 | 1,308 | |

The independent Receptionist's median fell from 8.352 s to 1.308 s. The Manager's median was similar at 815 ms before and 802 ms after. The medians for click to HTTP response were 776 and 313 ms. The RPC-reported durations were 538.902 and 109.310 ms. The legacy and candidate markers both exclude final commit and network latency but occur at different points before event insertion. The sequential three-trial samples measure this staging workload.

The fourth, separate recovery trial dropped the Manager's HTTP response only after verifying the committed result. The Manager saw the native unconfirmed-action alert. With the independent Receptionist offline, the station remained occupied on that screen. After reconnect the Receptionist saw it available in 2.815 s. The Manager reloaded with the feature disabled in a build from the same candidate source, verified by SHA-256 `699c12c3566e4158eba4de34c52befdc6128a2ae875b66f6f1f6a195fc05d3d4`. Selecting Retry in Live actions sent the identical command to the new RPC and returned the original event ID with idempotent replay confirmed. Postflight found one rejected row, one event, one audit, no linked bill, and snapshot version 770. The flag-off asset was served to the test origin browser through Playwright. Other clients continued to receive the deployed candidate.

After the two checkout/rejection race tests, both temporary staging operators were disabled and their credential file was removed. A separate staging SQL postflight confirmed four of four measured/recovery sessions were closed as rejected with no linked bill and exactly one committed ledger entry, event and audit each. The venue had zero open sessions and zero open tabs. Snapshot version 770 and MD5 `e3a4ba70a6af85251b526f9f7c0f074b` still matched the pre-candidate baseline.

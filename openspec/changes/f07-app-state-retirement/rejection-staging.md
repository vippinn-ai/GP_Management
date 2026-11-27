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

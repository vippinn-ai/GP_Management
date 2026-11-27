# F07 Issue Bill staging acceptance

## Deployment

On 27 November 2026 at 14:42:54 IST, Cloudflare deployment `f7cbc11f-110b-4000-97e5-0ac0dcee46b8` assigned 100% of `gp-management-staging-pages` traffic to version `c56f35ff-97cf-4844-80db-a15da0307f93`. Previous staging version `880a7fe0-7320-4cfb-a0d3-05a8c5bcbc69` is the rollback reference. No database migration was deployed.

The clean rebuild of baseline commit `99cdc19` matched the served staging entry `index-wAEyv4j_.js` byte-for-byte (SHA-256 `950298d4baa7b5a01465f2c1dedcf7a94b05228195dbeef6b92a146e379df336`). Rebuilding reviewed commit `efc3995` with the same stage environment and enabled flags produced `index-DyeRDhdW.js`, SHA-256 `c175638f65ec016759bf4fcf9448894aedae9b8df21169224f8d72d76578f8ce`. Each acceptance run checked the live entry hash, the staging Supabase reference and the browser-loaded script. An earlier clean build of `3b099ad` exposed a missing required timestamp in a test fixture. That revision was never deployed.

## Ordinary checkout on the live staging URL

Four synthetic game-only Playstation sessions. A Manager issued the immediate bills and an Admin issued the timed UPI bills. An independently authenticated Receptionist watched the occupied station until its Start control reappeared. Each figure is milliseconds. HTTP is click to successful response headers. Server is duration in the canonical response. Receipt is time to a populated receipt popup, PDF is the browser download event. The remaining UI numbers use Playwright visibility checks and include their polling latency.

| Build and case | Bill suffix | Click to request | HTTP | Server | Receipt | PDF | Origin Start | Receptionist Start | Catalog requests across both terminals |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline immediate, ₹0 | 019 | 40 | 448 | 246 | 895 | 1537 | 1542 | 2302 | 4 |
| Candidate immediate, ₹0 | 021 | 41 | 503 | 291 | 907 | 1587 | 1591 | 1794 | 0 |
| Baseline UPI, ₹36 | 020 | 54 | 2890 | 2078 | 3744 | 4300 | 3884 | 5814 | 4 |
| Candidate UPI, ₹36 | 022 | 50 | 405 | 194 | 814 | 1453 | 1458 | 2468 | 0 |

The previous frontend fetched inventory_items and sale_variants once per terminal after each bill. The candidate fetched neither. The frontend financial_rpc timer (which includes the awaited refresh of affected records) was 795 → 807 ms for immediate checkout and 3653 → 708 ms for UPI. The large difference in UPI server duration occurred with identical server code. One observation per version and fixture supports the request-count result but cannot establish a typical checkout speedup. The synced fixtures did not measure operator time spent waiting before Issue Bill was available.

For each click, browser traffic showed one successful commit_checkout_bill_v2 POST and no app_state requests during the measured window. Independent authenticated REST probes bracketing checkout returned the same snapshot version (767) and JSON digest (`173911a1446cfe2065c16b9f1bf58d0bcccf8730a958d3868b529081f8f6d808`). Readback verified one closed session linked to one bill, the matching financial event, and a receipt and downloaded PDF named for that bill. Each ₹36 bill had one ₹36 UPI payment. The two zero-total bills had no payment rows. This proof covers the observed clients and persisted state. It does not measure internal SQL reads or lock wait.

## Setup and recovery

An initial payment-matrix attempt failed before a browser page opened because Playwright's video helper was missing. Readback found no synthetic financial command or open fixture. The separate paid timing setup then hit the Manager's start-time editing restriction before Issue Bill. An Admin read back the one exact open, unbilled session, corrected its start time and completed it once (bill 020). The corresponding candidate fixture was edited and billed using the Admin from the outset.

## Previous dues and final postflight

The guarded payment-matrix test on the deployed candidate created a ₹30 deferred bill and a second ₹30 bill. The second checkout settled the previous bill with ₹10 cash and ₹20 UPI, collected ₹20 UPI on the current bill and left the expected ₹10 outstanding. Both sessions closed, each mutation was acknowledged once, and the refreshed bill register showed both bills. The financial postflight verified payments, lines, audit, events, mutation outcomes, and snapshot parity. These bill-register checks used two isolated browser contexts signed in as the same Admin. The independent Receptionist measurements above cover live station release.

The first run, `f07-issue-dues-1127c`, reconciled bills 023 and 024 successfully but exited with a local video recorder error after all browser business assertions. The downloaded helper was only partially extracted. After verifying a complete helper, a new run `f07-issue-dues-1127d` exited successfully (one Playwright test passed in 46.2 seconds). Bills 025 and 026 reconciled with zero integrity or completion failures, zero open sessions and zero open tabs. The two synthetic ₹10 outstanding balances across these independent fixtures are expected staging records. The staging account manager deactivated both temporary roles and removed their credential file.

[Per-session timing, request counts and readback](issue-bill-staging-observations.json). The retained reconciliation for run 1127d is `test-artifacts/reconciliation/checkout-payment-matrix-reconciliation-partial_previous_dues-f07-issue-dues-1127d.json`. The final browser evidence SHA-256 is `d7afcab76d191593d6231204f3b15035b774418ae9d18ab9d80680276d28e737`.

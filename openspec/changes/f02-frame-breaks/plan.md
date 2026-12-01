# F02 frame breaks and player settlement slips

Owner approved implementation on 1 December 2026 after discovery against main `5473468`: exact minutes at the locked hourly rate, cancel retains pending frame and pause, Group only. The reviewed implementation adds informational allocations; the normal venue bill remains authoritative. No production writes were requested or performed.

## Contract

- Enable **Snooker/pool frame breaks** explicitly on timed stations in Settings. Group is required; staff confirm two or more players before tapping Frame break. Names are labels, not customer accounts.
- The tap captures the break time and immediately freezes the displayed timer while confirmation is pending. Server atomically saves the real pause and unfinished frame. Cancel closes the editor, leaving the pending frame persisted and the game paused. Finish pending frame reopens it after reload.
- Enter losing name and duration in minutes, including fractional minutes. Amount is minutes × the session-start locked hourly rate / 60, rounded to paise. No whole-minute ceiling and no mid-session rate-band switch. This informational hourly-rate calculation does not allocate game-package value, discounts or taxes. Venue package and food calculations remain unchanged.
- Save stays paused. Resume after a saved break begins the next frame at the real resume time. Ordinary Pause/Resume retains the current frame boundary and excludes its pause. Edited durations never establish real timing boundaries.
- Correct/remove saved frames while paused and unbilled. Removal retains internal frame/audit evidence. Pending frame must be saved before Resume, checkout, hop or rejection. Frame-owned actual pause logs cannot be edited/deleted through old maintenance actions; change allocation duration instead.
- Print frames while paused with no pending frame, before issuance. One row per recorded, nonremoved frame: loser, duration, amount only. No logos, bill number, COPY heading, totals, food, QR or venue payment request. The players settle among themselves.

## Implementation boundaries

`frames.ts` models local fixture transitions; `sessions.frame_state` is the authoritative normalized parent field. `commit_session_frame` validates actor/tenant, expected revision and Group/station eligibility, locks session, saves actual pause and pending frame atomically and binds stable intent identity to payload/actor. Audit and event records preserve revisions. The lifecycle trigger prevents pending resume/closure and stale resume targeting an old pause. The guarded installed `edit_pause_log` amendment plus pause trigger closes legacy edit/delete paths without replacing the deployed function wholesale.

Frontend uses manual, nonoptimistic acknowledged commands and original-ID recovery in Live actions. Pending commands are scoped to original user/organization. `frameReceipt` checks receipt identity and changed IDs; coherent normalized reads and revision reconciliation preserve newer/closed/absent sessions. Frame values do not feed bills, receivables, payments, inventory or financial validators.

The helper advertises `frame-slip-v1`, accepts structured three-field rows on `/frame-slip`, builds escaped plain HTML and renders to the existing 576-dot raster/cut pipeline. Separate durable frame job IDs do not consume bill/customer/venue copy identities. Uncertain dispatch is never retried automatically. Browser markers contain only job ID, scoped by organization/user/session. Staff must inspect paper/OS queue and explicitly resolve uncertainty before choosing another print. Helper acceptance means OS handoff, not proof of paper output.

## Validation and independent review

- Local Chrome acceptance at desktop and 420-pixel widths: pending cancellation/reload, changed frame duration, two losers, real resume boundary, plain print payload, food addition, final ordinary bill. Example allocation ₹20.50 + ₹21; venue gaming ₹141 plus food ₹45 = ₹186, one bill/payment.
- F04 running/paused two-combo and extra-item checkout regressions passed. F01 ten previous-dues scenarios passed.
- Local PostgreSQL 17.12 independent tests cover migration reentry, grants, actor/tenant/revision/payload identity, exact measured minutes excluding pauses, correction/removal financial invariance, actual checkout, replay after closure, concurrent breaks/save/checkout, pending closure rollback, protected pause edits/deletion, stale Resume and valid ordinary pauses.
- Printer tests cover plain content/escaping/Unicode, real offline Chrome raster/cut, separate job replay, conflict/uncertain dispatch, unavailable device and existing receipt HTTP/security/batch behavior. No physical jobs sent.
- Independent code reviewer found pinned-command, uncertain-print resolution and pause-edit/rebase issues; fixed and re-reviewed GO. Independent architecture reviewer found missing actor/tenant queue scope and absent-session resurrection; fixed and re-reviewed GO. Independent database tester reproduced initial resumed-time edit and stale Resume gaps; fixed, regression-tested and approved.
- Full final unit/build totals and exact evidence are recorded in `test-artifacts/f02-local-acceptance/`. Source atlas is structural evidence only. Historical and intermediate failed attempts are retained in the task evidence rather than relabeled as passes.

## Release gates and rollback

This is local acceptance, not hosted acceptance. No staging deployment, hosted mutation or production write occurred. Before staging, inspect installed prerequisite signatures/grants and provider deployment configuration; use a unique, fail-closed campaign with zero automatic mutation retries and reconciled cleanup. Install SQL before the frontend because the new normalized reads select `frame_state`. Keep existing F04/F03 prerequisites intact. Refresh tills and upgrade their helper, including `frame-slip.mjs`, before enabling the station capability. Old helpers return a clear upgrade message for frame slips and continue normal receipts.

Qualify a real GPOS80 slip on the intended Windows till separately. Preserve normal receipts and confirm cutter, text wrapping and readability. Do not infer physical success from spooling or a raster test.

If rollout stops, disable new Frame break entry; retain the compatible UI/helper/SQL to finish pending frames and read existing allocations. Do not drop `frame_state`, delete audit data, or roll back to an old frontend that cannot resolve pending frames. Existing frame state must remain readable through checkout/hop closure. Production release always requires immediate explicit approval under deploymentrules.md.

## Staging preview update

On 1 December the owner requested a popup when a printer is unavailable and authorized hosted staging qualification. Print frames now opens the saved player slip in a dialog when the helper reports unavailable, unsupported or unsent. The dialog displays one row per saved frame. Closing the preview returns staff to the paused session. An uncertain dispatch still follows the existing paper-check recovery flow.

## Hosted staging acceptance on 1 December 2026

Staging Worker `727f1512-e655-42b7-a7b1-0cd2494075e3` served the reviewed build. Campaign `f02-20261201-hosted-02` opened an 8 Ball Pool Group session through the dashboard. Cancellation and reload preserved the pending frame and pause. Staff saved Player B at 10.25 minutes, resumed, then saved Player C at 7.5 minutes. With the printer endpoint unavailable, Print frames opened the popup before checkout. Its two rows showed ₹34.17 and ₹25.00. The screenshot and raw assertions are in the campaign evidence folder.

Checkout issued `BILL-20261201-003` with a ₹2.67 game line based on actual play and one ₹3 payment after ordinary bill rounding. The closed session retained both frames. The first campaign stopped during station setup when the generic Settings command timed out. Subsequent reconciliation confirmed zero committed edits. A guarded staging-only station flag enabled the fixture. Station setup through the Settings UI and physical GPOS80 output remain unqualified.

## Whole-rupee settlement implementation and acceptance

1. Allocate each frame from the change in the rounded running paise total, in saved order, excluding removed frames. Keep the stored frame price authoritative. Adding frames must preserve earlier allocations.
2. Use these allocations in the editor, slip popup and versioned thermal protocol. Keep a till-local, operator/session-scoped snapshot of each distinct prepared slip and make earlier versions viewable. Warn before changing subsequent allocations. Continue to guard uncertain dispatch.
3. In checkout reconcile the current bill with the matched session's frame allocations. Account for other bill components and round-off. Surface excess allocations and unavailable game attribution. Display net before round-off on venue receipts.
4. Run arithmetic, component, helper, browser, receipt and full application tests, production build, independent code and architecture review. This change is developed and qualified locally; hosted release is a separate action.

Local qualification passed with 779 application tests, a production build and one million three-frame arithmetic cases. Desktop and narrow Chrome tests cover append, correction, retained slip history, popup/helper output and ordinary checkout. Existing F01 and F04 browser suites also passed. PostgreSQL 17.12 verified the checkout command persisted the receipt disclosure version alongside the original venue charge. Eighteen helper tests covered v1 replay, v2 validation, real rasterization, the cut command and mock dispatch. Independent code and architecture reviews passed after clarifying receipt version compatibility, fail-soft reconciliation and display precision.

In the browser example B, C and D settle ₹10, ₹10 and ₹11 on ₹30.98 of saved frames. The venue meters ₹142 of game time and bills ₹45 food. The ₹187 bill equals the ₹31 player allocation and the ₹156 arithmetic balance. These figures are from a local fixture.

## Hosted rounding acceptance on 1 December 2026

Staging deployed reviewed commit `26bc5c3` with all eleven prior backend flags. Worker `b2938a4f-cd99-49de-af78-8f1f8bd010f6` served the verified asset. The authenticated browser campaign `f02-rounding-hosted-20261201-01` verified the distribution, pending cancellation/reload, resume, dual-amount popup and checkout reconciliation. Players B and C each had 3.147 adjusted minutes at ₹200/hour. The frame calculation of ₹20.98 settled at ₹10 + ₹11. The venue metered 0.8178 minutes and issued a ₹2.73 game charge with +₹0.27 round-off. BILL-20261201-004 closed at ₹3, paid in full with one payment. The arithmetic difference against player allocations was −₹18. The closed session retained both frames and the bill persisted receipt disclosure version 1. Restoring the station removed the temporary frame flag and reproduced the original settings hash. The thermal device was disconnected for this test.

## Production release on 1 December 2026

GitHub main reached reviewed commit `26bc5c3`. CI passed. After the venue reached zero active and paused sessions, the migration rechecked idle status under a lock and verified the six prerequisite function fingerprints. Migration `20261201143045` installed the reviewed functions, two enabled guards and restricted direct session writes. The first Supabase confirmation expired with no migration applied. A new confirmation completed successfully.

Worker `cb4d8996-7f53-413c-8bea-5aef4df2f99c` served the production bundle. All thirteen public files matched and authenticated login succeeded. 8 Ball Pool was enabled using a guarded update to its frame setting. The production Group-session popup showed 3.147 adjusted minutes, ₹10.49 calculated and ₹10 settlement. The first cleanup guard blocked a different RPC than expected. The existing legacy Reject Session request then timed out with no committed change. The installed, authenticated, revision-checked rejection command closed the QA session. Final database verification found zero QA bills, zero open pauses, and 8 Ball Pool as the sole enabled station. Financial checkout was tested on staging. Hardware print and cut remain unqualified.

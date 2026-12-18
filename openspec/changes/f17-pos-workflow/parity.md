# POS parity audit and implementation plan

13 December 2026 · Source review before corrections, F17 `41ef32d`. Compared the local remote-tracking reference `origin/main` at `0486ba8` and the separate F13 checkout at `e0f1dac`. All three have identical DashboardPanel and SalePanel source. This is a baseline for verification, not a record of executed tests.

## Workflow gaps and priorities

| Priority and path | Observed behavior | Required result |
|---|---|---|
| 1 · Open game → Manage → checkout | POS has Game hop and a separately positioned Review & issue bill. Manage only offers Proceed to Checkout. An unchecked checkbox is the only way back from hop mode inside checkout. Game rejection is buried in Manage. | Keep Game hop and Close bill visible together for an open game. Expose Reject with the existing confirmation. Make the two checkout modes explicit, keep the current order and frozen time when switching, and submit only the chosen action. A tab and an already hopped game cannot hop. |
| 1 · Frame break → resume or close | Pending breaks block Resume, Close, Hop and Reject with save-only alerts even though local discard exists. Edit, Remove and Print appear only when paused. | Show pending status and direct access to Finish or Discard. Keep pending preserves the pause. Resolve before any blocked action. Explain why paused controls are unavailable while running. Preserve the existing Group, station, player, slip and reconciliation rules. |
| 1 · Floor → start | Available stations already use the shared starter for packages, required choices, LTP, arcade packs and customer lookup. POS cards omit start time, pause duration, the ten-minute alert and due detail. The new tab form closes before validation. | Add the missing context, distinguish carried charges from prior dues, keep invalid drafts available and select the created or matched record. Preserve outstanding-bill confirmation and continuation. |
| 2 · Order → items | Carried games show one subtotal without item detail. Pack choice sits below the menu without size or price. Arcade shows timed billing fields. Combo repeat and prior-game item removal live inside Manage. | Show source lines and correct pack information, protect included components, retain existing quantity and stock policies, keep advanced actions reachable, and display mode-specific charges. |
| 2 · Manage → corrections | Shared Manage already provides customer correction, admin timing and pause corrections, previous games, combo repeat and item entry. | Retain shared handlers and permissions. Keep primary controls reachable when long content scrolls. Verify opening and dismissing nested editors preserves the selected session. |
| 2 · Issue → settlement | Shared checkout provides LTP results, linked and candidate games, billing adjustments, previous dues, cash, UPI, split, Pay Later, receipts and register settlement. Hop displays prior dues read-only. | Keep dues selection at issue only. Verify cancel, issue, partial and final settlement. Use the register for issued-bill corrections. Rejecting an open session or tab must never issue a bill. |

## Verification sequence

1. Exercise owner and view-only orders locally at 1366 × 768 and 1366 × 640. Compare the floor, order and modal layouts with the combined prototype. Check scrolling, touch targets, long names, keyboard dismissal and enabled actions.
2. Start a session, add products, pause, resume, begin a frame, keep it pending, then discard. Repeat with a saved frame and check correction, reconciliation and return to the same game. Try both checkout modes and cancel before confirming a hop. Continue to a game or tab and verify the original charges appear once.
3. Verify issue and rejection separately, then inspect Dashboard and register after reload. Use the detailed matrix in [specification.md](specification.md) for remaining role, payment and integration coverage. Record actual execution separately from this plan.

## Integration boundary

F13 changes App start validation, viewer checks, floor refresh, durable frame and rejection commands, and register action gating against verified queries. Its BillRegisterPanel loads summaries and verifies detail before actions. Reconcile these paths in a separate integration checkout before hosted use. F17 local ownership currently uses creation audit records. Local discard and local browser results do not establish hosted support.

Sources at the reviewed revisions include `src/panels/{DashboardPanel,PosPanel,SalePanel,BillRegisterPanel}.tsx`, `src/App.tsx` (openSessionCheckout, openOrCreateCustomerTab, toggleSessionPause, rejectSession and shared dialogs), `src/components/FramePanel.tsx` and `src/frames.ts`. See [requirements inventory](requirements-inventory.md) for the underlying contracts.

## Local execution · 13 December

Implemented the priority paths above on the isolated F17 branch. The floor shares Dashboard's pause clock. POS uses the existing start, manage, frame, checkout, rejection, combo and register operations. Session checkout keeps both modes in its header and the selected action in the footer. A pending frame routes blocked actions to resolution. The user chooses the intended action again after resolving it. Issued bills use the Bill Register for settlement and existing correction permissions.

The independent review identified two corrections. Solo wins now use the checkout waiver for carried estimates, including a game continued as a tab. View Bills closes the new-tab dialog and signing out clears the draft. Both cases passed regression checks.

Run the [local fixture](local-review.md) and then `node scripts/f17-local-smoke.mjs` in this checkout. Fourteen isolated Chrome scenarios passed. They exercised frame discard, save, correction and removal, admin timing, restart after a pause, session and tab rejection, Hop ↔ Close, continuation to a game and a food tab, cash with and without previous dues, arcade UPI, split, partial Pay Later, settlement, linked Dashboard state, combo entry, solo win, owner access and cashier changes. The 1366 × 640 and 1366 × 768 checks cover initial order action visibility. The production build and 779 automated tests passed.

Physical printing, Windows scaling, remote operation and concurrency remain outside this local run. The browser suite does not exhaust all package choices, tax/discount combinations, register corrections or printer failures. Hosted qualification requires the integration work described above.

## Local qualification · 13 December 2026

After the 989cccb audit, all 66 Chrome scenarios passed at each of 1366 × 768 and 1366 × 640 with touch enabled. The production build and 779 Vitest tests in 89 files passed. The list below supersedes the earlier coverage limits for the scenarios exercised.

Only the initiating cashier can change a local session across POS, Dashboard and sales. Missing or conflicting ownership leaves the session read-only. Register settlement and adjustment permissions remain separate. The fixes also preserve unselected linked games, apply solo win waivers consistently, reserve inventory through hops and guard local writes against stale tabs. A stale tab requires a reload. Failed persistence must precede any printing and permit a single successful retry.

For a ₹700 order, choosing neither, ₹120, ₹80 or both prior balances collected ₹700, ₹820, ₹780 or ₹900 respectively. The last-unit hop test ends with zero stock. The storage and printer failures are simulated. Concurrent tabs share one browser profile. Hosted enforcement, separate terminals, Windows scaling and touch hardware, and physical printer output remain unverified. GST settings here are drafts. Floor content changes are deferred.

Start [local review](local-review.md) in this checkout. Run the following in a second terminal with Chrome installed.

```sh
for height in 768 640; do
  for suite in local-smoke access inventory sessions financial recovery; do
    F17_HEIGHT=$height node "scripts/f17-$suite.mjs" || exit 1
  done
done
NODE_OPTIONS=--no-experimental-webstorage npm test -- --run
npm run build
```

### [f17-local-smoke.mjs](../../../scripts/f17-local-smoke.mjs) · 14 passed at each size

- discard, save, correct, resume and pay excluding dues
- hop, continue and collect previous dues
- start, pause, resume and reject
- food, combo, reject and view other cashier's tab
- arcade start and UPI issue
- hop to food tab
- admin timing and saved frame removal
- solo win waives play and carries food
- previous dues detour and cashier switch
- food tab split
- food tab deferred
- shared dashboard and POS session
- register settlement
- cashier edits own tab

### [f17-access.mjs](../../../scripts/f17-access.mjs) · 9 passed at each size

- receptionist cannot operate another game
- manager cannot operate another game
- admin cannot change another tab
- manager cannot change another tab
- incorrect creation record type fails closed
- missing initiator fails closed
- conflicting initiators fail closed
- manager edits own game without timing rights
- filters, focus and long orders

### [f17-inventory.mjs](../../../scripts/f17-inventory.mjs) · 8 passed at each size

- legacy excess lines block checkout until corrected
- hop retains the last unit until issue
- barcode, variant, quantity, pack and single stock settlement
- reusable reservation, release and checkout
- matching tab and saved customer edits
- disabled station, package choice, repeat and stock guards
- arcade shortage, quantity, UPI and stock deduction
- active and paused food choices, stock and parent pricing

### [f17-sessions.mjs](../../../scripts/f17-sessions.mjs) · 11 passed at each size

- overdue pause warning on both views
- uncertain print, deliberate release and corrected reprint
- unselected linked game remains recoverable after issue
- two consecutive hops carry each source item once
- edit and delete a pause, freeze, release and correct billing times
- missing LTP blocks checkout and hop, then charge loss
- missing LTP blocks checkout and hop, then carry win into food bill
- pending reload, multiple frames, failed printer preview, history and reconciliation
- Bill & Done preserves the hop time across cancel
- Change Customer leaves the old game unbilled
- reselect linked game and confirm a possible match

### [f17-financial.mjs](../../../scripts/f17-financial.mjs) · 17 passed at each size

- Grouped write off and audit
- Saved draft GST rates leave checkout tax off and both copies frozen
- ₹700 with prior selection both
- ₹700 with prior selection neither
- ₹700 with prior selection ₹120
- ₹700 with prior selection ₹80
- Prior split tender and overpayment guard
- Cashier may settle but cannot adjust bills
- Discounts, receipt and rounding true
- Discounts, receipt and rounding false
- Deferred with no upfront, partial then complete
- Grouped split settlement
- replace
- void
- refund
- Write off one unpaid bill
- Zero subtotal blocks issue

### [f17-recovery.mjs](../../../scripts/f17-recovery.mjs) · 7 passed at each size

- simultaneous last-unit adds preserve one reservation
- lost printer acknowledgement prevents replay
- partial receipt dispatch retries only missing copy
- overlapping local checkouts preserve one bill and payment
- stale settlement preserves the first payment
- stale last item cannot overwrite the reservation
- storage failure keeps checkout and retry issues once

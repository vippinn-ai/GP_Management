# F04 food combos in running games

Approved by Vipin on 1 December 2026. Baseline 6f8cd96.

## Agreed outcome and review gate

Staff open **Manage** for an existing game, select **Add food/drink combo**, choose an existing active consumables package and any required item choices, then confirm. The package belongs to that session and its eventual bill. Preserve station, start time, pricing snapshot, play mode and pauses. Vipin confirmed in this chat on 1 December that multiple packages, repeated purchases of the same package and further individual items are supported, on both running and paused games. A paused game stays paused.

This is additive ordering, not conversion to a game package or a new customer tab. Existing game packages and consumables-tab ordering remain supported. Proposed display: one package charge plus included item details, alongside the unchanged game charge. Cancellation before confirmation changes nothing. Existing combo components remain non-editable individually; package removal/refund redesign, tax policy, F02 frame settlement, F05 permissions redesign and F17 POS redesign are outside this change. Existing permissions still apply.

## Validation matrix — required, not yet executed for a candidate

| Area | Acceptance oracle |
| --- | --- |
| Operator | Normal PlayStation and snooker fixtures; running and paused; fixed-only and required-choice packages; cancel/no selection writes nothing; narrow layout and keyboard/touch. |
| Additive behavior | Two different packages, same package twice, standalone item before/after, and same inventory item inside/outside a package; every intended purchase has distinct identity and correct charge. |
| Timing | Compare same frozen end-time before/after application: unchanged station/start/pricing/play mode/pause logs, billed minutes and game charge. Paused stays paused; resume continues normally. |
| Choices/stock | Missing/excess/invalid choices, archived definition/item/variant, stale recipe or price, duplicated selection across fixed and choice groups, variant/fractional quantities, last unit and reusable stock. Entire request rejected with no partial rows on failure. |
| Retry/concurrency | Double click; same ID/same payload replay; same ID/different payload or actor rejected; lost response then reload/recovery; second browser; combo versus checkout/hop/reject and two buyers competing for last stock. One application/reservation/audit per successful intent. |
| Billing | One package charge per application, zero-price component detail, unchanged ordinary game charge, no fictitious game allowance; two combos plus standalone items; exact server snapshot validation and tamper rejection. |
| Persistence | Reload and observer browser agree; session-to-session hop and hop-to-tab carry source identities and food price once; subsequent definition changes do not rewrite purchased snapshots. |
| Downstream | Confirmed bill/register/receipt/reprint agree; food/drink section totals sum to package amount after discount/tax rounding; paid/deferred/partial payment; stock deducted once at checkout and reservations released. Existing void/refund/replacement invariants remain valid. |
| Regression | Start-game combo, game Repeat after food application, consumables-tab combo, F03 LTP outcomes, F01 none/all/subset previous dues, game-only and no-combo checkout. |

Use helper/component tests for choice and charge invariants; operational/RPC/normalized-read tests for identity and hydration; real local PostgreSQL transactional tests for stock contention, rollback and fingerprint validation; Playwright for the full operator path through canonical hosted checkout and reload. Extend assertions rather than relying on test names: the current inventory-tab test covers a consumables-tab combo plus variant/pack stock, not a food combo on a game. Review section pricing/tax/exporter tests because receipts now allocate package charges. Run build/type checks and appropriate full regressions once focused checks pass. Physical printer qualification remains separate from rendered/outbox correctness.


## Local acceptance, 1 December 2026

The full suite passed 735 tests and the build passed. Local Chrome verified running PlayStation and paused snooker sessions, two intentional orders, a standalone item, reload, unchanged time charges, stock deduction and both rendered receipt copies. Ten F01 Chrome flows passed. Local PostgreSQL 17.12 verified role and tenant scope, snapshot validation, insufficient stock, revision conflicts, exact replay before and after checkout and concurrent last-unit demand. The paid test bill comprised ₹10 game time and one ₹25 package with zero-priced detail. Independent code and architecture reviewers approved staging qualification following fixes to financial-v2 admission, canonical session recovery and deferred recipe-trigger prerequisites.

Deploy SQL first. Refresh all tills to the compatible frontend before the first package purchase. Older tills cannot check out sessions with food packages. If a release must be stopped, stop new purchases and retain the compatible checkout and SQL for open, paused and hopped sources. Historical game-only sessions retain the original billing contract. Physical printing and hosted browser acceptance require separate evidence.

## Release closeout, 1 December 2026

Hosted staging passed checkout on a running game. The confirmed bill contained one package charge, zero-priced included items and a separate game line. Stock and payment reconciled, and both receipt copies persisted after reload. The first run reloaded too early to verify the receipt copies. A fresh session passed after the harness waited for receipt confirmation.

Production deployed application commit `824e1bb` at 11:38 IST. The Worker served 100% of traffic. All 13 published files matched the prepared build, the installed command matched staging, and authenticated dashboard login passed. Production verification was read-only. Refresh each till before its first F04 purchase. Physical printer operation was outside this release test.

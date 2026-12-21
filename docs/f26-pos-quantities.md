# F26 POS item quantities

Based on F25 at `3c7a5892`. Verified on staging on 21 December 2026.

## Cashier behavior

The right-hand POS summary combines equivalent lines within each running game or open food tab. The menu and plus add one sale unit. Minus removes one unit and asks for confirmation at one. Cancel leaves the order untouched. Carried games stay read-only. Included combo components have no independent controls. When the original price or pack is no longer offered, plus directs the cashier back to the menu.

A display row retains its first record's ID and targets the last matching record for a decrease. Game additions retain individual reservation records. A multi-unit record can release one sale unit atomically. Open food tabs use their existing reservation calculation. Checkout applies the physical sale once. Receipt grouping uses saved amounts on the customer and venue copies. The underlying bill lines remain available for discounts, replacement and audit.

## Independent code and architecture reviews

- Guard menu merges with the expected food line ID and quantity. A recent audit slice alone cannot prove a retry succeeded. A replayed RPC reads the current order to pick up intervening till edits.
- Derive session releases from the locked row, including when an older till sends an outdated movement. Conflicting movement or audit IDs cause rollback. A partial release omits the legacy full-removal field so an older function cannot delete the entire record.
- Permit reductions of an over-reserved food line. Check stock against the latest saved local state on rapid taps, including unbilled games that still hold stock.
- Retain the originating session ID on new game inventory bill lines. Separate variants, conversions, prices, combos, discounts and different receipt sections. Older bills may lack source IDs.

## Local verification

- `npm run build` passed. `NODE_OPTIONS=--no-experimental-webstorage npm test -- --run` passed 833 tests across 99 files on Node 26. The flag lets jsdom provide test storage. The lint baseline and the revised tree both report four errors and eight warnings.
- Start `node scripts/f17-local-review.mjs` for the isolated loopback fixture. Run the scripts below with Node. All 59 browser scenarios passed.

| Script under scripts/ | Passed |
| --- | ---: |
| verify-f26-local.mjs | 4 |
| f17-inventory.mjs | 8 |
| f17-access.mjs | 10 |
| f17-local-smoke.mjs | 14 |
| f17-recovery.mjs | 7 |
| verify-f22-local.mjs | 3 |
| verify-f23-local.mjs | 6 |
| verify-f24-local.mjs | 7 |

The F26 tests exercise menu and button additions, rapid taps, stock exhaustion, a failed storage write, refresh, cancellation and confirmed removal, multi-pack decreases, held stock, settlement and both receipt HTML copies through a simulated printer. The recovery suite also races two browser tabs for the final unit.

- `F26_DEPS=/path/to/disposable/deps node scripts/verify-f26-db.mjs` uses a separate installation of `@electric-sql/pglite@0.6.1`. The PostgreSQL checks passed for ownership, pack conversions, conflicting snapshots, rollback, repeat submissions, an older till, ledger totals, prices and stale food changes. PGlite serializes requests. Native PostgreSQL initialization hit the Mac's shared-memory limit.

## Hosted staging verification, 21 December 2026

The staging project was `tkbdyzxwwbhkpztgjjxh`. The five deployed item functions matched F25 after newline normalization. Migration `f26_pos_item_quantities` checked each previous body before replacing it. Postflight body hashes matched the reviewed files. Existing authenticated execution and anonymous denial were preserved, and the four parent and item ownership guards remain enabled. The Supabase security advisor still flags authenticated execution of security-definer functions, including these five. No new grants were added.

[Staging POS](https://gp-management-staging-pages.breakperfectgaminglounge.workers.dev/) was on F25 version `223aad2e-8f89-43fc-bb50-9a2b6488bb62`. The initial F26 version `fb779c5a-0d7e-4620-966a-699fa2d9a170` exposed a stale snapshot during simultaneous game and tab additions. The second tab tap was rejected locally before dispatch. The corrected client keeps the scoped command pending for server validation and refreshes the affected order with a revision check before allowing the next edit. This adds a hosted read on each item acknowledgement. The original QA reservations were removed through the POS and the sequence restarted with new operation IDs.

The corrected build passed all 833 tests. Cloudflare reports 100% staging traffic on `6c12eda5-f409-484f-8fb0-1b375874805b`. The hosted asset `index-T3gKnz1F.js` matched SHA-256 `7ab80e7842ecbe08dd5d8d307e748660d4ef3f1459d5e2a17d0d3a31778fe552` after propagation.

### Hosted results

The harness in `scripts/verify-f26-staging.mjs` used independent Chrome contexts signed in as the same staging cashier. The session was `session-00640d55-a547-40c0-9add-d965b4850d27` and the food tab was `customer-tab-5d0eef23-52fe-4b83-8875-8de246684dc5`. Both were created through the hosted POS with the synthetic prefix `QA F2621120840`.

- Both orders completed 1 → 2 → 3 → 2 in parallel. Each displayed quantity matched the persisted sum.
- For the last-unit race, both orders reserved one of three units of the same QA product. Two simultaneous increases returned one success and one insufficient-stock rejection. The UI reverted the rejected edit. The first harness counted the conflict notice as an outstanding write. The corrected run verified and cleared that notice. Confirming removal restored all three units. Across both runs the game recorded four reservations and four releases.
- Two tills submitting 2 → 3 on the same food line produced one success and one stale-edit rejection. Both saw 3 and then 2 after a decrease. None of the three rejected race operations produced an event.
- Each reconnect test suppressed a successful HTTP response and disconnected the first till. The second till observed 3 and reduced it to 2. Reconnecting automatically resubmitted the same operation. The first harness waited for a Retry button which had already disappeared. The final automatic replay checks verified two submissions and one event per ID, with both tills and the database at 2. The food operation was `op-25867276-3571-4ced-a733-4436c415f997` and the game operation was `op-054560ae-a9ae-4302-81b0-ce578b438adb`.
- The staging item named Maggie had physical stock 19 before checkout and 15 afterward. Six game reservations and four releases each had a corresponding audit and movement. The net game reservation was two. The tab held two more. Sale movements totaled minus four across both bills. Both orders closed and neither product retained open reservations.

| Staging bill | Saved lines | Round-off | Paid once in cash | Due |
| --- | --- | ---: | ---: | ---: |
| BILL-20261221-001 | ₹26.57 play and two ₹200 items | ₹0.43 | ₹427 | ₹0 |
| BILL-20261221-002 | Two ₹200 items | ₹0 | ₹400 | ₹0 |

The two QA bills and their stock and audit history remain in staging. Both customer and venue previews on both bills rendered one Maggie row with quantity 2, rate ₹200 and amount ₹400. A sandboxed iframe warning reproduced with Playwright service-worker blocking enabled and disappeared on a separate read-only preview pass with the default browser setting. No physical printer was used.

### Release boundary

These tests left production untouched. Before deploying, compare the target item functions with their baseline before applying the reviewed changes, then refresh the tills. Physical printing remains unverified. F27 remains separate.

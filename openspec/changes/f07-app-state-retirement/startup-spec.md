# F07 · Launch to usable floor

## Scope and acceptance

The operator must be signed in, online and synced, able to act on the correct station. Measure three journeys independently on the shared staging site: fresh Sign In to floor, cold navigation with restored credentials, and a warm reload. Use a second signed-in operator to exercise a missed station change during disconnection. Verify the state after reconnect and reload, including current station controls, outstanding dues and access to history on the relevant screens.

## Baseline and choice of change

The old normalized bootstrap already read only id, version and updated_at from app_state. It constructed a complete in-memory operator snapshot before publishing the floor. Three baseline trials per journey measured median times of 3,863 ms (Sign In), 3,628 ms (cold restore) and 2,938 ms (warm reload). In the first cold restore, 1,528 customer records arrived over four sequential requests, finishing at 3,833 ms. The floor was usable at 4,121 ms. The customer directory was also required by identity matching and duplicate checks. Pending bills and payment activity feed floor balances and checkout. Those consumers currently require complete data.

Candidate 45babd6 makes four changes.

1. Read up to 1,000 customers per page and check the visible organization's exact count. Advance by the number actually returned so servers with smaller row caps still deliver the complete directory. Preserve legacy field fallbacks, ordering, the existing 20,000-row safety boundary and the original stage at which the directory is requested.
2. After loading venue configuration, overlap its catalog, combo and live reads. Publish the floor only after all required reads have succeeded. A failed read still enters the existing recovery path.
3. Use a financial activity reader during bootstrap. Retain bills discovered by issue, payment, session and customer-tab activity along with bill lines, discounts and payments. Fetch expenses and visit-date attribution for the full report on its own path. Startup still loads the separate expense administration records that other workflows use. Project only ID and issue timestamp during initial bill discovery.
4. Compute the local inventory report when the Inventory panel needs it. The floor and login screens no longer build it as a by-product of rendering.

The authenticated restore, pending-command rebase, first-subscription catch-up, reconnect recovery, financial commands and compatibility metadata contract are preserved. Loading a partial directory or treating unloaded history as empty would require explicit consumer readiness and server-side exact identity lookup. That larger change remains a separate design decision. Multi-page reads do not provide a single database snapshot during concurrent edits.

## Review and verification

An architect traced ownership and reviewed the implementation. A separate code reviewer approved staging after checking directory completion, financial parity, authorization scope and failure handling. All 579 unit tests passed and TypeScript/Vite built successfully. Regression cases include reduced server page limits, exact count handling, activity across multiple financial pages, old bills discovered through later activity, and a required catalog failure while independent reads are in flight. Verify actual deployed bytes, staging timing, cross-terminal behavior, completeness and postflight before closing the goal.

## Follow-up before removing the complete directory

Measure the residual directory and financial-history costs on lounge-class hardware. If directory reads remain material, move exact customer matching, duplicate detection and collision handling behind organization-scoped server operations. Verify legacy name/phone/date fallback behavior, two operators creating or renaming the same customer, and open sessions linked to customers from earlier days. Only then replace the full directory on the floor with a scoped cache and fetch customer history on entry to Customer Profiles. The remaining app_state metadata version has active legacy writers and requires a separate cutover.

## Failed directory read on the deployed candidate

On shared staging, a new signed-in Admin browser restored its session with the second directory GET intercepted and answered locally with HTTP 403. The application displayed “Remote restore blocked” and exposed zero station controls. After releasing the interception and clicking Retry, the floor showed Synced, all nine station controls were usable, and startup telemetry contained 1,529 customers. There were zero business writes in this test. The browser verified the served candidate entry SHA-256 96b555bc089c1765f80ef278a4f6171379815843defb4a74739b40ac50fc9000.

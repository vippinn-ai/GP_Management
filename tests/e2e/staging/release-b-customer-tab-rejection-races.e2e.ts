import { prepareCustomerTab } from "../../../scripts/staging-customer-tab-rejection.cjs";
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  assertAuthoritativeOrganizationIdentity,
  attachJson,
  captureAuthenticatedRestRequests,
  capturePageErrors,
  createObserver,
  credentials,
  interceptSingleRpcCommand,
  readRestRows,
  readPendingOperationalMutations,
  rpcRejectionCode,
  signIn,
  waitForSynced,
  type CapturedRpcRequest
} from "./support/app";
import {
  assertStagingBaseUrl,
  STAGING_MUTATION_CONFIRMATION,
  STAGING_PROJECT_REF,
  PRODUCTION_PROJECT_REF
} from "../../../scripts/playwright-staging-env.mjs";

const itemName = "Codex Save Test 20260511102817 Edited";
const itemId = "inventory-5f6d8326-d071-420f-95b1-fbdd2d50a002";
const org = "org-primary";
const runId = process.env.E2E_RUN_ID ?? "";
const base = assertStagingBaseUrl(process.env.E2E_BASE_URL);
const rpcBase = `https://${STAGING_PROJECT_REF}.supabase.co/rest/v1/rpc/`;

test.describe.serial("F07 customer-tab checkout versus rejection", () => {
  test.skip(process.env.E2E_F07_TAB_REJECTION_RACES !== "true", "Opt in for this staging qualification.");
  for (const checkoutWins of [true, false]) {
    const ordering = checkoutWins ? "checkout-first" : "reject-first";
    test(ordering, async ({ page, browser }, testInfo) => {
      expect(runId).toMatch(/^[a-zA-Z0-9_-]{6,48}$/);
      expect(process.env.E2E_CONFIRM_STAGING_MUTATIONS).toBe(STAGING_MUTATION_CONFIRMATION);
      const html = await (await page.request.get(base, { maxRedirects: 0 })).text();
      const entry = html.match(/<script[^>]+src=["'](\/assets\/index-[^"']+\.js)["']/)?.[1];
      expect(entry).toBeTruthy();
      const bundle = await (await page.request.get(new URL(entry!, base).href, { maxRedirects: 0 })).body();
      expect(bundle.includes(STAGING_PROJECT_REF)).toBe(true);
      expect(bundle.includes(PRODUCTION_PROJECT_REF)).toBe(false);
      const sha = createHash("sha256").update(bundle).digest("hex");
      expect(sha).toBe(process.env.F07_EXPECTED_ASSET_SHA256);

      const observer = await createObserver(browser);
      const name = `F07 Tab Race ${runId} ${ordering}`;
      const reason = `Staging correction ${runId} ${ordering}`;
      const activity: Record<string, unknown> = { runId, ordering, name, sha, entry, itemId };
      const checkpoint = (stage: string) => {
        activity.stage = stage;
        writeFileSync(testInfo.outputPath("fixture-checkpoint.json"), JSON.stringify(activity, null, 2));
      };
      const managerRequests: CapturedRpcRequest[] = [],
        receptionistRequests: CapturedRpcRequest[] = [];
      captureAuthenticatedRestRequests(page, managerRequests);
      captureAuthenticatedRestRequests(observer.page, receptionistRequests);
      const managerErrors = capturePageErrors(page),
        receptionistErrors = capturePageErrors(observer.page);
      const checkoutRpc = rpcBase + "commit_checkout_bill_v2";
      const rejectRpc = rpcBase + "commit_customer_tab_rejection";
      let checkoutHold: Awaited<ReturnType<typeof interceptSingleRpcCommand>> | undefined;
      let rejectHold: typeof checkoutHold;
      try {
        for (const terminal of [page, observer.page]) {
          await terminal.route("**/rest/v1/rpc/reject_customer_tab", (route) => route.abort());
          await terminal.route("**/rest/v1/rpc/reject_customer_tab_v2", (route) => route.abort());
        }
        await Promise.all([signIn(page, credentials("A")), signIn(observer.page, credentials("B"))]);
        const [manager, receptionist] = await Promise.all([
          assertAuthoritativeOrganizationIdentity(page, managerRequests, "manager"),
          assertAuthoritativeOrganizationIdentity(observer.page, receptionistRequests, "receptionist")
        ]);
        expect(manager.actorId).not.toBe(receptionist.actorId);
        expect(manager.restBase + "/rpc/").toBe(rpcBase);
        expect(receptionist.restBase + "/rpc/").toBe(rpcBase);
        const read = (table: string, filters: Record<string, string>, select: string) =>
          readRestRows<Record<string, unknown>>(page, manager.restBase, manager.headers, table, {
            organization_id: "eq." + org,
            ...filters,
            select
          });
        const state = () =>
          readRestRows(page, manager.restBase, manager.headers, "app_state", {
            id: "eq.primary",
            select: "version,updated_at,updated_by"
          });
        const stock = () =>
          read("inventory_items", { id: "eq." + itemId }, "id,name,price,stock_qty,active,is_reusable,sell_base_item");
        const byName = () =>
          read(
            "customer_tabs",
            { customer_name: "eq." + name },
            "id,status,closed_bill_id,close_disposition,close_reason,updated_at"
          );
        const [initialItem, preexisting] = await Promise.all([stock(), byName()]);
        expect(initialItem).toEqual([
          expect.objectContaining({ name: itemName, active: true, is_reusable: false, sell_base_item: true })
        ]);
        const price = Number(initialItem[0].price),
          physical = Number(initialItem[0].stock_qty);
        expect(price).toBeGreaterThan(0);
        expect(physical).toBeGreaterThanOrEqual(1);
        expect(preexisting).toEqual([]);
        const chip = (p: typeof page) =>
          p.locator(".sale-tab-list-section button.tab-chip").filter({ has: p.getByText(name, { exact: true }) });
        const target = await prepareCustomerTab({
          a: page,
          b: observer.page,
          db: new URL(rpcBase).origin,
          fixture: name,
          item: { id: itemId, name: itemName },
          report: activity,
          rows: byName,
          read: (table: string, params: Record<string, string>) =>
            readRestRows(page, manager.restBase, manager.headers, table, params),
          record: checkpoint
        });
        const tabId = target.id as string;
        expect(tabId).toMatch(/^customer-tab-/);
        await chip(observer.page).evaluate((el) => (el as HTMLButtonElement).click());
        await expect(chip(observer.page)).toHaveClass(/is-active/);
        const ownedLines = () =>
          read(
            "customer_tab_items",
            { customer_tab_id: "eq." + tabId },
            "id,inventory_item_id,quantity,unit_price,stock_units_per_sale,sold_as_pack_of"
          );
        const linesBefore = await ownedLines();
        expect(linesBefore).toEqual([
          expect.objectContaining({ inventory_item_id: itemId, quantity: 1, unit_price: price })
        ]);
        expect(Number(linesBefore[0].stock_units_per_sale ?? linesBefore[0].sold_as_pack_of ?? 1)).toBe(1);
        await expect(
          observer.page.locator(".sale-current-tab-section .line-item-row").filter({ hasText: itemName })
        ).toHaveCount(1);
        const tabBefore = (await byName())[0];
        const before = await state();
        expect(before).toHaveLength(1);
        const movementCount = async () => {
          const response = await page.request.head(manager.restBase + "/stock_movements", {
            headers: { ...manager.headers, Prefer: "count=exact", Range: "0-0" },
            params: { organization_id: "eq." + org, item_id: "eq." + itemId, select: "id" }
          });
          expect(response.ok()).toBe(true);
          const count = response.headers()["content-range"]?.match(/\/(\d+)$/);
          expect(count).toBeTruthy();
          return Number(count![1]);
        };
        const priorMovements = await movementCount();
        expect((await stock())[0].stock_qty).toBe(physical);

        checkoutHold = await interceptSingleRpcCommand(page, checkoutRpc);
        rejectHold = await interceptSingleRpcCommand(observer.page, rejectRpc);
        await page.getByRole("button", { name: "Proceed to Checkout", exact: true }).click();
        const checkoutDialog = page.getByRole("dialog", { name: "Finalize Customer Tab Bill", exact: true });
        await checkoutDialog.getByRole("button", { name: "Issue Bill", exact: true }).click();
        const capturedCheckout = await checkoutHold.captured;
        let rejectionConflictSeen = false;
        observer.page.on("dialog", async (dialog) => {
          if (dialog.type() === "prompt" && /reason for rejecting this consumables tab/i.test(dialog.message())) {
            await dialog.accept(reason);
            return;
          }
          if (dialog.type() === "alert" && /server reported a conflict/i.test(dialog.message()))
            rejectionConflictSeen = true;
          await dialog.dismiss();
        });
        await observer.page.getByRole("button", { name: "Reject Tab", exact: true }).click();
        const capturedReject = await rejectHold.captured;
        const checkout = structuredClone(capturedCheckout.body) as {
          payload: {
            organization_id: string;
            entity_id: string;
            mutation_id: string;
            payload: {
              source_customer_tab_ids: string[];
              source_session_ids: string[];
              primary_bill: { id: string; billNumber: string; total: number; lines: unknown[] };
              bill_updates: { id: string; billNumber: string }[];
              audit_logs: { id: string }[];
              payments: unknown[];
              stock_movements: unknown[];
            };
          };
        };
        const rejection = capturedReject.body as {
          payload: { mutation_id: string; payload: { audit_log_id: string } };
        };
        expect(checkout.payload).toMatchObject({
          organization_id: org,
          entity_type: "customer_tab",
          entity_id: tabId,
          mutation_kind: "commitCheckoutBill",
          payload: {
            mode: "customer_tab",
            source_customer_tab_ids: [tabId],
            source_session_ids: [],
            primary_bill: { total: price, customerName: name }
          }
        });
        expect(rejection.payload).toMatchObject({
          organization_id: org,
          entity_type: "customer_tab",
          entity_id: tabId,
          mutation_kind: "rejectCustomerTab",
          payload: { reason, expected_revision: tabBefore.updated_at }
        });
        const patch = checkout.payload.payload,
          bill = patch.primary_bill;
        expect(bill.lines).toEqual([expect.objectContaining({ inventoryItemId: itemId, quantity: 1, total: price })]);
        expect(patch.payments).toEqual([expect.objectContaining({ billId: bill.id, amount: price })]);
        expect(patch.stock_movements).toEqual([
          expect.objectContaining({ relatedBillId: bill.id, itemId, quantity: -1 })
        ]);
        expect(patch.bill_updates).toHaveLength(1);
        expect(patch.bill_updates[0].id).toBe(bill.id);
        bill.billNumber = patch.bill_updates[0].billNumber = `BILL-QA-TAB-REJECT-${runId}-${checkoutWins ? "C" : "R"}`;
        Object.assign(activity, {
          billId: bill.id,
          checkoutMutationId: checkout.payload.mutation_id,
          rejectMutationId: rejection.payload.mutation_id
        });
        checkpoint("submitting first command");
        const first = checkoutWins ? await checkoutHold.submit(checkout) : await rejectHold.submit(rejection);
        checkpoint("first response received; submitting second command");
        const second = checkoutWins ? await rejectHold.submit(rejection) : await checkoutHold.submit(checkout);
        const winner = await first.json(),
          loserCode = rpcRejectionCode(await second.json());
        expect([first.status(), second.status()]).toEqual([200, 400]);
        expect(loserCode).toBe(checkoutWins ? "customer_tab_not_open" : "customer_tab_not_billable");
        if (!checkoutWins) await expect(checkoutDialog.getByRole("alert")).toContainText(/no longer billable/i);
        expect(winner.mutation_id).toBe(checkoutWins ? checkout.payload.mutation_id : rejection.payload.mutation_id);
        expect(winner.event_id).toEqual(expect.stringMatching(/.+/));
        checkpoint("replaying confirmed winning command");
        const winnerActor = checkoutWins ? manager : receptionist;
        const replay = await page.request.post(checkoutWins ? checkoutRpc : rejectRpc, {
          headers: winnerActor.headers,
          data: checkoutWins ? checkout : rejection
        });
        expect(replay.status()).toBe(200);
        const replayBody = await replay.json();
        expect(replayBody.event_id).toBe(winner.event_id);
        expect(replayBody.mutation_id).toBe(winner.mutation_id);
        if (!checkoutWins) expect(replayBody.idempotent).toBe(true);
        const checkoutAuditIds = patch.audit_logs.map((a) => a.id);
        const [
          endTabs,
          bills,
          payments,
          checkoutEvents,
          rejectEvents,
          checkoutAudits,
          rejectAudits,
          endItem,
          endMovements,
          additions,
          after,
          endLines
        ] = await Promise.all([
          byName(),
          read(
            "bills",
            { id: "eq." + bill.id },
            "id,bill_number,status,total,amount_paid,amount_due,issued_by_user_id"
          ),
          read("payments", { bill_id: "eq." + bill.id }, "id,amount,received_by_user_id"),
          read(
            "operational_events",
            { "metadata->>mutation_id": "eq." + checkout.payload.mutation_id },
            "id,created_by"
          ),
          read(
            "operational_events",
            { "metadata->>mutation_id": "eq." + rejection.payload.mutation_id },
            "id,created_by"
          ),
          read("audit_logs", { id: `in.(${checkoutAuditIds.join(",")})` }, "id,user_id"),
          read("audit_logs", { id: "eq." + rejection.payload.payload.audit_log_id }, "id,action,user_id"),
          stock(),
          movementCount(),
          read(
            "stock_movements",
            { item_id: "eq." + itemId, related_bill_id: "eq." + bill.id },
            "id,type,quantity,user_id,related_bill_id"
          ),
          state(),
          ownedLines()
        ]);
        expect(endTabs).toEqual([
          expect.objectContaining({
            id: tabId,
            status: "closed",
            closed_bill_id: checkoutWins ? bill.id : null,
            close_disposition: checkoutWins ? "billed" : "rejected",
            close_reason: checkoutWins ? null : reason
          })
        ]);
        expect(endMovements).toBe(priorMovements + Number(checkoutWins));
        expect(additions).toEqual(
          checkoutWins
            ? [
                expect.objectContaining({
                  type: "sale",
                  quantity: -1,
                  user_id: manager.actorId,
                  related_bill_id: bill.id
                })
              ]
            : []
        );
        expect(endItem[0].stock_qty).toBe(physical - Number(checkoutWins));
        expect(endLines).toEqual(linesBefore);
        expect(bills).toEqual(
          checkoutWins
            ? [
                expect.objectContaining({
                  bill_number: winner.bill_number,
                  status: "issued",
                  amount_due: 0,
                  total: price,
                  amount_paid: price,
                  issued_by_user_id: manager.actorId
                })
              ]
            : []
        );
        expect(payments).toEqual(
          checkoutWins ? [expect.objectContaining({ amount: price, received_by_user_id: manager.actorId })] : []
        );
        expect(checkoutEvents).toEqual(checkoutWins ? [{ id: winner.event_id, created_by: manager.actorId }] : []);
        expect(rejectEvents).toEqual(checkoutWins ? [] : [{ id: winner.event_id, created_by: receptionist.actorId }]);
        expect(checkoutAudits).toHaveLength(checkoutWins ? checkoutAuditIds.length : 0);
        expect(checkoutAudits.every((a) => a.user_id === manager.actorId)).toBe(true);
        expect(rejectAudits).toEqual(
          checkoutWins
            ? []
            : [
                {
                  id: rejection.payload.payload.audit_log_id,
                  action: "customer_tab_rejected",
                  user_id: receptionist.actorId
                }
              ]
        );
        expect(after).toEqual(before);
        expect([checkoutHold.captureCount(), rejectHold.captureCount()]).toEqual([1, 1]);
        checkpoint("database effects reconciled; waiting for both client outcomes");
        if (checkoutWins) {
          await expect.poll(() => rejectionConflictSeen).toBe(true);
          await expect(observer.page.getByText("1 conflict", { exact: true })).toBeVisible();
          await expect
            .poll(() => readPendingOperationalMutations(observer.page))
            .toEqual([expect.objectContaining({ id: rejection.payload.mutation_id, status: "conflict" })]);
        } else {
          await waitForSynced(observer.page);
        }
        await Promise.all(
          [page, observer.page].map(async (p) => {
            await p.reload();
            await p.getByRole("button", { name: "Consumables Tab", exact: true }).click();
            await expect(chip(p)).toHaveCount(0);
            if (p === observer.page && checkoutWins) {
              await expect(p.getByText("1 conflict", { exact: true })).toBeVisible();
              await p.getByRole("button", { name: "Clear", exact: true }).click();
            }
            await waitForSynced(p);
          })
        );
        expect([...managerErrors.pageErrors, ...receptionistErrors.pageErrors]).toEqual([]);
        Object.assign(activity, {
          passed: true,
          firstStatus: first.status(),
          secondStatus: second.status(),
          loserCode,
          replayEventId: winner.event_id,
          replayMatched: true,
          winnerRole: winnerActor.role,
          actorAttributionVerified: true,
          price,
          linesRetained: endLines.length,
          physicalBefore: physical,
          physicalAfter: endItem[0].stock_qty,
          movementsBefore: priorMovements,
          movementsAfter: endMovements,
          bills: bills.length,
          payments: payments.length,
          checkoutEvents: checkoutEvents.length,
          rejectionEvents: rejectEvents.length,
          checkoutAudits: checkoutAudits.length,
          rejectionAudits: rejectAudits.length,
          snapshotBefore: before[0],
          snapshotAfter: after[0],
          bothClientsReloaded: true
        });
        checkpoint("reconciled");
      } finally {
        checkoutHold?.cancel();
        rejectHold?.cancel();
        await attachJson(testInfo, "f07-tab-race-" + ordering, activity);
        await observer.context.close();
      }
    });
  }
});

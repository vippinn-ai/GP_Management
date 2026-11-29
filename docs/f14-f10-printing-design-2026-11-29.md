# F14/F10 — GPOS80 printing and settlement design

Status: proposed for Vipin's review, 29 November 2026. No billing behavior changed, no deployment, and no production writes. Independent researcher/reviewer `independent_print_review` separately inspected code and primary documentation, agreed with the flow, and contributed the reporting, owner-enforcement and uncertain-print qualifications below. Physical printing is not yet verified.

## Updated operator decisions · 29 November

Vipin prefers presenting a bill before collecting payment at the bar. Provide an admin setting for the initial print trigger. Default to **Present bill first** and offer **Print on payment**. Apply setting changes to newly opened tabs. A guest who is still ordering can receive a dated itemized running check. Later orders stay on the open tab and the updated check shows its revision. Final billing follows the approved fiscal trigger. Handing over paper alone leaves the guest seated and the tab available for further orders.

In bill-first mode the guest receives an unpaid check or bill with the balance and payment QR. Each confirmed collection automatically produces a payment receipt for that amount, including any remaining dues. In payment-first mode the first paper for an immediately paid sale can combine the bill and payment receipt into one labelled pair. Support a guest requesting the check early in either mode. Avoid issuing another invoice at payment. For QR before any paper is printed, show the payment request on the terminal. Count each confirmed partial collection on its payment date. Admin may approve customer credit when the opening receptionist is absent. Broader takeover or collection rights still need a separate decision.

Two copies are required for payment receipts as well as bills. Recommended sequence is Customer Copy, cut, Venue Copy, cut, in one uninterrupted pair per document without an extra tap. Route back to the designated counter even if confirmation arrives elsewhere. If the second copy fails, resume that copy. An uncertain delivery calls for paper inspection and an explicitly marked reprint.

Use the Windows printer driver and a small local print helper for a USB-attached printer. Wired Ethernet is an alternative for a shared printer. Persistent jobs survive app or terminal restart. A dedicated server is unnecessary just to print from one machine. Shared financial state during a three-terminal WAN outage remains a separate requirement. Qualify physical cutter, two-copy sequence, QR scanning, queue restart and paper-out on the delivered unit.

Print an amount-specific merchant UPI QR for the current balance. Provider selection and fees are open. Locally rendering an approved payment payload needs no paid QR image service. Validate merchant account, amount and transaction reference before auto-settlement. Until integrated, verify in the merchant bank/app and record the reference. After partial collections, issue a fresh QR for the balance and close the older request where supported. Preserve bills, revisions, payment receipts, allocations, reversals and print history as searchable, backed-up and exportable business records. Have the accountant specify applicable retention periods and holds. [Fixed-amount QR](https://hdfcbank-collectnow-docs.razorpay.com/payments/qr-codes/create/), [payment verification](https://developers.google.com/pay/india/api/web/handle-response), [GST records and retention](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-01082021.pdf).

## Baseline and evidence

The new worktree initially had detached HEAD at 9796d7f. Checked out `codex/f14-gpos80-printing`, fast-forwarded to F03 a47712f, then to newly merged `origin/main` 393b86c0eead3e0e7809e96c05cb30a34e5a8fdc. The latter has identical file contents to a47712f. Verified ancestry includes F07 e1a7e12 and F03 f749166/a47712f. This is the implementation design baseline, not a fresh verification of deployed configuration or installed SQL.

Canonical project wiki is outside this isolated worktree. Reviewed its overview, index, questions, log, schema, code atlas guidance, feature backlog, hospitality expansion and GPOS80 hardware evidence. Canonical source status reported no drift against 905eb6cc; canonical code:check passed. The canonical atlas describes its own checkout, so current-branch conclusions below come from direct source inspection.

## What the code does today

- `src/billing.ts:71` buildCheckoutPaymentResult: Cash/UPI/Split record the full total paid; Pay Later accepts zero or partial payment. Positive balance yields `pending`; fully paid yields `issued`. Thus the owner's observation describes the default cash flow, not all supported flows. “Issued” currently doubles as a payment-state label.
- `src/App.tsx:6039` builds the payment result; around 6105 creates the bill and payment records; around 6237 closes the session/tab whether paid or pending. Ending a gaming session is already possible with money outstanding. This does not prove restaurant seating occupancy is modeled.
- Around `src/App.tsx:6355`, financial-v2 requires the canonical server bill before receipt generation. Around 6408, it opens an HTML receipt window AND downloads a PDF. F14 should replace these automatic output actions with one durable two-copy print request after confirmation.
- `src/App.tsx:6440` settles existing pending bills and appends payments against their existing bill IDs. Checkout can separately allocate money to selected older dues. `relatedCheckoutBillId` links old-dues collection to the current visit; `src/exporters.ts:377` renders Previous Dues Paid. Old dues must never become new taxable sale lines.
- `src/exporters.ts:354` builds a shared receipt model, but does not clearly expose amount paid, amount due or unpaid/partial/settled labels. A payment-mode label alone is inadequate. BillLine/Bill in `src/types.ts:275` lack structured GST/VAT classification and component snapshots.
- `src/App.tsx:7984` derives Gross Revenue from dated payments; normalized analytics uses `supabase/phase7-analytics-summary-rpc.sql:270` and sums positive payments by payment business date. This already counts a partial payment before full settlement.
- Important limitation: `src/utils.ts:1014` and SQL exclude payments on currently voided/refunded/replaced bills. This is not a complete cash-movement ledger showing receipt and refund on their respective dates. Client filtering also differs from SQL's positive-value checks; no live discrepancy is established. Do not silently relabel the current metric as audited net cash collections.
- `supabase/phase10-financial-v2-rpcs.sql:563` serializes mutation keys, retains canonical results, locks affected records and checks bill identities. `src/dataGateway/financialRpcClient.ts:459` looks up a mutation after an ambiguous response. Preserve this foundation; do not assume it supplies durable multi-terminal offline authority or a print queue. A committed replay returns canonical results before the later payload-hash mismatch check, so do not describe this as strict rejection of every changed committed payload.
- Initiating-receptionist-only closure is a confirmed requirement from expansion research, not proven current enforcement. Reviewed checkout/settlement paths use role/capability checks; backend owner authorization needs explicit implementation review.

## Recommended operator flow

Keep four independent facts: service/table state; bill document state; payment balance; print delivery state. A bill may be issued and unpaid. A paid bill may have a failed print. A released gaming table may have a bill still awaiting collection.

At checkout show two clear actions: **Collect & print** (explicit received amount and method confirmation), and **Print bill — payment pending** (no payment recorded). Pay Later additionally identifies the customer and promised date. A print-only button never implies money received. Prevent duplicate submission while a command is unresolved.

| Scenario | Cashier action and records | Printed output |
| --- | --- | --- |
| Immediate payment, Rs 1,000 | Confirm cash received or merchant-confirmed UPI; commit one bill and payment; balance zero | One Customer Copy and one Venue Copy, PAID, paid 1,000/due 0 |
| Present bill, collect at table | Commit one unpaid bill, stop play/release gaming station; retain collection task under owner | Two copies, UNPAID, due 1,000; QR only for requested pending-payment flow. Later record payment on same bill and offer payment receipt/updated copy |
| Pay tomorrow | Confirm identified credit customer, due date and authorized credit decision; keep same bill outstanding after releasing station | Two copies, UNPAID / CREDIT, agreed due date; tomorrow's collection creates payment receipt linked to original bill |
| Pay Rs 400 of Rs 1,000 | Record 400 only; remaining due 600; optionally specify agreed date | Two copies, PART PAID, total 1,000/paid 400/due 600; subsequent 600 creates another payment record, not another sale |
| Customer copy printed, venue copy fails | Financial records unchanged; inspect queue and printer; retry only known unprinted copy | Venue copy only; if physical outcome uncertain, explicit REPRINT with same bill number, actor/time/reason |

On later payment, recommend two short payment-receipt copies (customer/venue), with an optional full bill reprint. Never create a new invoice merely to show PAID. Retain original issue snapshot and separately dated payment events. Distinguish an exact original reprint from a current balance statement; do not silently rewrite the historical paper's payment state.

Stop charging at recorded end-of-play time. Mark gaming station available independently of collecting money. For dining, **bill presented** is not **table vacant**: release seating only on explicit service/occupancy completion. A restart on a released station belongs to a new session; later settlement must not modify that new session or its lights.

Owner remains the initiating receptionist across devices. Other receptionists can view but cannot acquire closure rights just by opening the bill or changing terminal. Retain created/issued/collected/printed actor and terminal history. Owner-absence handling and who may collect an already-issued bill require a business decision; no implicit supervisor override. Credit history must show open balances, due dates, original documents, allocations, refunds/adjustments and collection actor. No automatic write-off.

## F12 and QR confirmation

The earlier F12 draft-before-payment/final-after-payment wording remains a proposal. Recommended default: one issued unpaid bill, then payment receipt/paid rendering of the same invoice. This meets release-and-collect-later without making invoice identity depend on payment.

If the owner wants an amendable pre-payment check, support a separately identified, versioned **PRO FORMA — NOT A TAX INVOICE**. Finalize exactly once at the accountant-approved invoice trigger. Print revisions remain traceable. Do not leave completed credit sales in draft indefinitely merely because they are unpaid. Fiscal finalization and “customer paid” are separate facts.

QR printing alone proves no receipt of money. Initial option: cashier verifies the merchant's bank/provider transaction, records amount and unique reference, then confirms collection. A customer's screenshot or QR scan is not confirmation. Automatic option: supported provider integration with authenticated callback/status verification, merchant/currency/amount/bill matching, unique provider transaction ID and idempotent allocation. Razorpay's documented qr_code.credited/payment.captured events are an example, not a provider selection.

Manual confirmation and delayed webhook must converge onto one payment using that provider reference. Unmatched, duplicate or excess payment goes to reconciliation, not a second bill or silent over-allocation. After partial payment refresh the requested amount; an older printed QR may still be used, so reconcile actual receipts rather than trusting its label. During internet loss, payment confirmation unavailable to the venue stays unverified even if local ordering/printing works. Bank settlement into the merchant account is also distinct from confirming customer payment.

## Printing alternatives and recommendation

| Option | Fit and limitations |
| --- | --- |
| Browser HTML print | No PDF required, easy fallback; ordinary window.print opens a dialog. Weak unattended routing, cutter control and queue visibility; not preferred daily workflow |
| QZ Tray with Windows driver or verified raw commands | Best bounded hardware prototype: HTML/image or raw printing without PDF. Silent printing needs trusted signing setup; local availability of signer/assets is necessary for outage operation. Keep private keys outside browser code |
| Shared local venue print service | Recommended target alongside shared LAN transaction authority. Central routing, durable per-copy jobs and recovery for three terminals. Requires service installation, permissions, update/backup/health ownership and hardware qualification |
| Vendor browser/network SDK | Only if GPOS80 vendor documents support. Port 9100 and ESC/POS-like marketing are not proof of a supported browser SDK; Epson ePOS applies to its supported devices |

Use a narrow transport adapter so QZ/Windows spooler can be replaced without changing billing. Hardware notes show Ethernet/USB, 80 mm paper and 72 mm printable width (about 576 dots), auto-cut and CP437. Start with a 72 mm monochrome receipt. Test long names, discount and tax columns, rupee/Hindi rendering, QR scanning, cutting and page length. Driver rendering/raster text is an alternative if raw command or character support is absent. Do not assume ESC/POS compatibility or install drivers before obtaining/verifying the supplied package.

Print from a committed immutable document snapshot, not current editable cart/customer data. Create one customer-copy job and one venue-copy job keyed by document ID/version, copy kind and initial-print generation. Same financial command replay must return those jobs, not enqueue another pair. Label copy types visibly; customer-facing copies omit unnecessary internal notes.

Queue states: queued, dispatching, sent, known failed, uncertain; record device/spooler ID and acknowledgments when supported. QZ explicitly says resolved print means sent, not necessarily completed. A process crash after transmission can leave physical delivery uncertain. Promise no exactly-once paper guarantee: automatically recover only work known not dispatched; otherwise ask cashier to inspect and explicitly reprint. Reprint is a separate audited print event, never a financial command. No drawer pulse on reprint.

## Three-terminal offline and retry design

Existing cloud checkout plus a local printer bridge does not satisfy all-terminal offline billing. Recommend one shared LAN transaction authority, durable storage and backup/UPS, with all three clients using it both online and WAN-offline. Cloud synchronization is an idempotent replication path, not a second concurrent bill issuer. This is architecture proposed in hospitality research, not implemented by F14.

Allocate fiscal numbers from that single authority; agree series/financial-year format with accountant (existing BILL-YYYYMMDD-001 exceeds the usual 16-character Rule 46 limit). Persist command ID and frozen payload before submission; resolve uncertain responses by command ID. Atomically commit bill/session transition/payment allocations plus print intent. Use entity revision/ownership checks to reject simultaneous conflicting edits. Record each real payment once; guard outstanding balance atomically. Persist individual print-copy outcomes separately from financial commitment.

On recovery, reconcile canonical bill/payment IDs and provider transactions before retries; do not regenerate commands, merge browser snapshots using last-write-wins, or renumber/re-date issued bills. Cloud must not independently close locally-owned tabs. Owner authentication and authorization must work at cold start without internet. If local LAN/server fails, three isolated browsers cannot safely act as the same unconstrained authority: stop authoritative writes unless a separately designed, approved partition mode exists. WAN outage and LAN/power outage are different acceptance scopes.

## Sales, collections and accounting

Recommend three visible measures: **Billed sales** by invoice/service basis approved by accountant; **Collections received** by actual payment event date, with refunds separately shown; **Outstanding receivables** as of a cutoff across all unpaid bills, with ageing. Current range-filtered outstanding is not automatically all-customer outstanding. Separate operational gross bill value from net-of-tax accounting revenue.

Example with no tax/discount complication: issue Rs 1,000 today, collect Rs 400 today and Rs 600 tomorrow. Today: billed value 1,000, collections 400, remaining due 600. Tomorrow: no new billed sale, collections 600, due zero. If tomorrow also sells Rs 500, do not rebill yesterday's 600: show current sale 500 and old-dues collection 600 separately. Allocation to old invoices must reconcile to the payment total.

Vipin wants revenue shown on settlement. Confirm whether this means money actually collected (recommended prominent Collections card, partials included immediately), or recognizing the whole bill only when fully paid. The latter would hide today's Rs 400 and is not a cash collection measure. Do not silently impose either meaning or formal accounting policy.

The independent reviewer highlighted that current report exclusions for void/refund/replacement can change historical totals, so a true collections ledger requires dated receipt/refund events, not just renaming Gross Revenue. Maintain existing report behavior until scoped changes and reconciliation are approved. Paper venue copies support bookkeeping but are not the accounting ledger.

GST invoice timing must not be driven solely by full payment. Section 31 and Rule 47 govern issuance for taxable supplies; the general services rule prescribes a period from supply. Accountant must confirm applicable gaming/food/alcohol classifications and tax regimes, invoice trigger, inclusive/exclusive prices, mixed-tax discounts/combos, required invoice fields/series, returns/credit notes, registration scheme, e-invoice applicability and Delhi alcohol VAT/excise/licence treatment. Do not guess rates or declare the existing receipt a compliant tax invoice. One guest payment may need more than one fiscal document depending on the approved mixed-supply treatment.

## Earlier decision list · see updated operator decisions above

1. Accept one bill with independent unpaid/partial/paid status and payment receipts, or retain an explicitly nonfiscal pro-forma stage pending the accountant's invoice trigger?
2. For the owner's headline, does “revenue on settlement” mean every amount actually received (including partials), or only fully paid bills? Recommend the first, clearly labelled Collections.
3. Who may collect an issued bill if its initiating receptionist is absent, and is an explicit audited ownership transfer permitted? Until decided, retain initiator-only finalization; do not silently add override rights.
4. Who may approve pay-tomorrow credit and what minimum customer/due-date record is required? Which current UPI provider supplies merchant confirmation/API access?
5. Should later settlement automatically print two short payment receipts (recommended), or print those only on request?
6. Confirm printer count/placement and local-server/LAN support responsibility for the already-required three-terminal internet-outage operation. Physical driver/command tests can follow; no need to delay this design review.

Accountant input is a separate fiscal decision pack, not a request for Vipin to choose tax rates. The third terminal role and cross-floor order-entry rules remain open from existing research and are not silently resolved here.

## Delivery and acceptance

First bounded implementation after design approval: direct GPOS80 adapter, two labelled copies from one canonical bill, clear existing unpaid/paid balances, per-copy recovery and print history. It must not be advertised as the full offline/hospitality/fiscal redesign. Separate approval/acceptance scopes for changed operator workflow, tax documents and shared offline authority.

Acceptance: all five cashier scenarios; partial/old-dues arithmetic; one canonical bill across double-click and lost acknowledgement; manual plus webhook duplicate; two terminals racing same bill; one owner using another terminal; unauthorized closure; successful copy plus failed copy; unplug/restart around print transmission; no cash-drawer action on reprint; three simultaneous jobs; cold start with WAN unplugged; restored WAN without duplicate bills/payments/prints; invoice/refund/collections/ageing reconciliation; fiscal examples reviewed by accountant. Physical device/driver compatibility, local offline architecture and live SQL configuration remain unverified.

## Sources

Current source paths and symbols above were read at the stated baseline; no application tests run for this documentation-only task. Canonical wiki: `wiki/syntheses/feature-backlog.md`, `wiki/syntheses/hospitality-expansion-research-2026-11-29.md`, `wiki/sources/pos-hardware-2026-11-29.md` in the original BP Game folder.

- QZ [raw printing](https://qz.io/docs/raw), [signing](https://qz.io/docs/signing), [print API completion semantics](https://qz.io/api/qz).
- MDN [window.print](https://developer.mozilla.org/en-US/docs/Web/API/Window/print).
- Razorpay upstream [QR webhook documentation](https://github.com/razorpay/markdown-docs/blob/master/webhooks/qr-codes.md).
- CBIC [Section 31](https://taxinformation.cbic.gov.in/content-page/explore-act/1000300/1000001/invoice/ACTS) (indexed text available; direct fetch timed out), [published CGST Rules](https://cbic-gst.gov.in/pdf/10112020_CGST-Rules-2017_Part-A_Rules.pdf). These support the timing/numbering concern, not a completed current Delhi tax opinion.
- Supabase [changelog](https://supabase.com/changelog.md) consulted for applicable skill; no SDK/database/provider changes made.

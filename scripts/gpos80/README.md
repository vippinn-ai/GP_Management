# GPOS80 pilot on each Windows till

These fixtures exercise physical printing without connecting to BP Game, a payment provider or a financial database. Each simulated bill totals INR 850. The sample receipt records INR 400 received and INR 450 remaining.

1. Install the vendor-approved GPOS80 Windows driver for that unit. Connect by USB. Select 80 mm paper, single copy and automatic cut at end of document. Set adequate page length and check the Windows test page. Record till, printer name, driver version, firmware and cutter settings.
2. Copy this folder to the till. Open pilot.html for a browser preview. For driver/queue qualification use the commands below in PowerShell with an approved local Python 3.8+ runtime. The native pilot uses the Windows print driver. No signing key or paid QR service is needed for this pilot. Keep the same database file on local disk through restarts.
3. Change the queue name and till number for each Windows station. Run each line once. Re-submitting the same job with the same parameters does not print another pair.

~~~powershell
Get-Printer | Select-Object Name, DriverName, PortName
$printer = 'GPOS80'
$db = Join-Path $env:LOCALAPPDATA 'bp-gpos80-qualification.sqlite'
py -3 pilot_queue.py --database $db submit pilot-a 1 $printer bill
py -3 pilot_queue.py --database $db submit pilot-b 1 $printer receipt
py -3 pilot_queue.py --database $db dispatch $printer
py -3 pilot_queue.py --database $db status
~~~

Read the history alongside the physical paper. A spooled event means Windows accepted the job. Inspect both cuts and the decoded customer QR. On the receipt confirm the balance and the absence of a payment QR. Test simultaneous submissions at the three tills. To test paper-out, interrupt after the first copy. Restore paper and check whether Windows resumes the queued copy before issuing a reprint.

If a process or till restarts with a dispatch in progress, inspect the Windows queue and paper and record the decision. Use observed when the copy is accounted for, or reprint after confirming the original will not emerge later. Then run dispatch again. If Windows accepted both jobs but the venue copy went missing, use missing-copy and dispatch. Use an actual operator and reason in either command.

~~~powershell
py -3 pilot_queue.py --database $db resolve pilot-a venue reprint "Operator initials; spooler cleared and missing venue slip confirmed"
py -3 pilot_queue.py --database $db missing-copy pilot-b venue "Operator initials; inspected printer and missing venue copy"
~~~

Use the command appropriate to the observed state. Both recovery paths mark the replacement slip REPRINT. Record visual and scan results, Windows restart, recovery and independent operator sign-off for each physical till. This pilot uses a synthetic document and one local worker. The venue financial transaction and its print intent still need integration before handling actual bills.

## Witnessing a shared staging checkout on macOS

On the tested G-POS 80mm USB device the full-width paper remained attached with GS V 0 and GS V B 0. The operator observed full separation with six line feeds, ESC i and one trailing line feed. Qualify each delivered unit individually.

The one-shot witness uses the logo-free sample receipt template, rasterized to 576 dots. Run from the repository root on a Mac with Chrome, the locked JS dependencies and the stage-only test account configuration. Set BP_GPOS_USB_URI to the exact verified device returned by lpinfo -v. Supply a private directory for the local print attempts. Use a fresh test label in the following format.

~~~sh
node scripts/gpos80/staging-bill-witness.mjs "/path/to/staging/config" "F14 AUTO UNIQUE-01" "/private/tmp/bp-gpos-witness"
~~~

Wait for ARMED in the terminal, then issue one simple, undiscounted bill and exactly that test customer in the shared staging checkout. The witness reads the committed bill and its lines and submits a customer copy and, when fully paid, a venue copy. Each copy uses the qualified cut command. Inspect the output on paper. An interrupted dispatch requires inspection before any further print. Each labelled run exits after its eligible copies or after 12 minutes. This rehearsal utility is separate from the enrolled venue worker used for ongoing operation.

For the unpaid-to-paid rehearsal, append `--through-settlement`. The witness waits for the named unpaid bill, verifies zero linked payments, then prints its customer copy. Keep the witness running and settle the same bill in Chrome in one payment. The witness checks the original bill identity, original total, zero remaining balance and the exact linked payment before sending the venue copy. It uses the same no-logo template, per-copy journal and cutter command for both steps. Each phase has a twelve-minute observation window.

## Installing the hosted checkout receipt helper

Install one helper per Mac or Windows till. It renders the single-copy HTML received from the hosted checkout, prints a 576-dot raster to the enrolled G-POS USB device, and sends six line feeds, a full cut (ESC i), and a trailing line feed. It keeps the original HTML and the transmission disposition in a private SQLite file. It needs the local Chrome installation and Node.js 24.12 or newer with built-in SQLite support. From the reviewed repository checkout, install the locked dependencies with `npm ci --include=dev`. Keep the installed release at a stable path for the till account.

1. Create a till-specific configuration JSON outside the repository in a private folder owned by the till account. Supply only the exact approved HTTPS application origins. Use a local disk for the database. Protect and back up the directory, including the SQLite WAL files, following the venue’s business-record policy. Keep the same database when updating the software or replacing the printer.
2. On macOS run `/usr/sbin/lpinfo --include-schemes usb -v` with the printer attached and copy its serial-specific G-POS URI. Unplug and reconnect it to check the identity. A sample staging configuration follows.

~~~json
{
  "origins": ["https://gp-management-staging-pages.breakperfectgaminglounge.workers.dev"],
  "database": "/Users/till/Library/Application Support/BP Game/receipt-helper.sqlite",
  "usbUri": "usb://G-POS%20INDIA/80mm%20Series?serial=REPLACE_WITH_VERIFIED_SERIAL"
}
~~~

3. On Windows install the vendor driver, connect the G-POS USB printer and note the physical queue name and USB port. Identify its present USBPRINT device instance and check that its registry PortName equals the queue’s USB port. These read-only commands can be run in PowerShell. The helper reports unavailable if Windows cannot establish the binding.

~~~powershell
Get-CimInstance Win32_Printer | Select-Object Name,PortName,WorkOffline,PrinterStatus
Get-PnpDevice -PresentOnly | Where-Object InstanceId -Like 'USBPRINT\*' | Select-Object FriendlyName,InstanceId,Status
$id = Read-Host 'Paste the G-POS USBPRINT instance ID'
Get-ItemProperty -LiteralPath "Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Enum\$id\Device Parameters" -Name PortName
~~~

The Windows configuration uses these fields. Replace sample values with the actual names from the till.

~~~json
{
  "origins": ["https://gp-management-staging-pages.breakperfectgaminglounge.workers.dev"],
  "database": "C:\\Users\\till\\AppData\\Local\\BP Game\\receipt-helper.sqlite",
  "printer": "G-POS 80mm",
  "deviceId": "USBPRINT\\REPLACE_WITH_DETECTED_DEVICE\\REPLACE_WITH_INSTANCE"
}
~~~

4. Start the helper under the till account with `node scripts/gpos80/receipt-helper.mjs "/absolute/path/to/config.json"`. The terminal shows the loopback address once Chrome starts and the initial hardware check completes. For unattended startup, add this same absolute Node, script and config command to a macOS user LaunchAgent (RunAtLoad and KeepAlive) or Windows Task Scheduler (at till-account logon, restart on failure, one running instance). Set the working directory to the installed release. On Windows use the approved script-signing policy for the bundled PowerShell file. Stop the staging-only rehearsal relay before starting the installed helper because they use the same loopback port.
5. Open the enrolled hosted app in Chrome and allow its local-device access when prompted. A physical USB/spooler check determines readiness. Disconnect the printer, reconnect it, restart Chrome and restart the OS during till qualification. Inspect actual output, consecutive cuts, cuts after long receipts, paper-out, same-bill retries and the saved on-screen receipt when the printer is unavailable at each till. A successful submission means the USB backend or Windows spooler accepted the packet. Paper delivery and automatic separation require physical inspection. Windows RAW ESC/POS output and the vendor's USB port reporting require acceptance with each delivered hardware/driver combination.

Each batch stays together on that helper. Independent tills have separate journals. Ordinary retries on the originating till use the immutable bill ID and copy label. A changed document for an already claimed copy raises a conflict; an interrupted spool operation requires inspection before issuing a replacement. After checking the tray and OS spooler, inspect the local history with `node scripts/gpos80/receipt-helper.mjs "/absolute/path/to/config.json" --inspect BILL-20261129-021`. An accepted timestamp records successful handoff. A row still marked `dispatching` means delivery is uncertain. Preserve the journal and record the actor, reason and physical observation in the venue’s recovery record. Use the supervised reprint workflow if the copy is missing. Changing a bill ID or deleting the journal to retry can print a duplicate.

The loopback API accepts requests from the exact enrolled origin. `GET /status` returns readiness and a per-origin in-memory token to the enrolled app when ready. `POST /receipts` receives an ordered array in `copies`; each entry carries `billId`, `billNumber`, `copy` and its complete `html`. Use the token in the Authorization Bearer header and application/json. The response’s `acceptedCount` is the already-accepted prefix. For the next copy, `unsent` and `unavailable` mean transmission did not start. `uncertain` and `conflict` require inspection. Later copies in a failed batch have not been processed. The helper uses no financial-database credentials.

Run the helper’s regression suite with `node --test scripts/gpos80/verify-receipt-helper.mjs` from the repository root. It exercises local HTTP, offline Chrome receipt rendering and an in-memory printer. It sends no hardware jobs.

## F21 unpaid customer checks

POS and Live Dashboard use the same receipt endpoint for a customer check. Each deliberate print gets a new `CHECK-` identifier followed by 16 uppercase hexadecimal characters. The helper accepts only a customer copy with that matching ID, the unpaid heading and the check number. Use `--inspect` with the check number to review its local journal entry. Preserve the journal and enrolled configuration when updating the helper. Older helpers reject this document and cashiers can continue by showing the screen.

A cashier must confirm the paper or show the on-screen copy. If delivery is uncertain, inspect the queue before reprinting. A changed order requires a new check. Only settlement generates a venue original for that bill. The issue audit record stores the cashier-reported check ID and confirmation method in `customerCheck`. Hosted V2 generates its own message. If a confirmed payment was recovered after a lost response, check the queue first. Bill Register offers a marked venue reprint for a settled bill. Each reprint has a separate job ID and keeps the original bill number on paper. The separate LAN cashier retains its existing modes.

Run `node scripts/verify-f21-local.mjs` for local Chrome verification using synthetic orders, intercepted requests and a simulated spooler.

## F02 plain frame slips

Install the updated `receipt-helper.mjs` together with `frame-slip.mjs`. `/status` advertises both `frame-slip-v1` and `frame-slip-v2`; `/frame-slip` uses the same enrolled-origin/token protection but a separate durable job table. The current client requires v2 and sends `{ id, version: 2, rows: [{ loser, minutes, amount, settleRupees }] }`. `amount` is the calculated two-decimal frame amount; `settleRupees` is the whole-rupee player settlement allocation. The plain slip labels Player, Duration, Calculated and Settle. Its Combined footer derives summed duration, integer-paise calculated total and whole-rupee settlement total from the same immutable rows; no extra totals are accepted over the wire. Before dispatch, v2 validates every settlement against cumulative integer-paise rounding, rejecting inconsistent per-frame allocations even when their combined total looks correct. It creates no bill or receipt copy. A v1-only helper receives no POST from the new client; the application opens its popup fallback and asks for the helper upgrade. Ordinary bill receipts remain compatible.

The updated helper still accepts legacy v1 jobs (missing version, or explicit version 1), retaining their original three-column renderer and content digests so existing journal replays do not print again. V2 receives an explicit `{ accepted: true, version: 2 }` acknowledgement. Unknown protocols are rejected before spooling; a missing or mismatched acknowledgement after POST is uncertain, never an automatic popup/reprint. Keep both module files and the journal together during upgrades.

If delivery is uncertain, inspect the paper and OS queue. Use **I checked the printer — allow another slip** only after that inspection, then explicitly choose Print frames if another copy is needed. No automatic retry follows an uncertain handoff. A repeated request with the same job identity and content cannot dispatch twice. Keep the journal during upgrades. Run `node --test scripts/gpos80/verify-receipt-helper.mjs scripts/gpos80/verify-frame-slip.mjs` for local mock-spool and real raster regression, including v1 replay, v2 dual amounts, protocol negotiation and unchanged receipt security. Run `npx vitest run src/framePrinter.test.ts` for the browser-client capability/fallback and uncertain-delivery checks. These tests do not qualify physical printing.

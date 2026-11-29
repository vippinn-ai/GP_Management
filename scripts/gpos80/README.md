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

# Venue till print worker

The enrolled worker polls the venue server and submits each immutable customer or venue copy to the chosen local Windows driver. It also handles single-copy reprints. The service controls ordering and pairs. The worker journal records an attempt identifier, digest and delivery status without retaining the guest or receipt payload.

Use a Windows account with access to the installed USB printer, Python 3.9+ and Windows PowerShell. Configure the driver for 80 mm roll paper, 72 mm printable width, one copy and cut at **end of document**. Each copy is a separate Windows print job. Restrict the designated queue to the till account to prevent other applications interleaving unrelated jobs. Approve the PowerShell script under local application policy. Enroll a unique print-only credential for each till on the venue server. The cashier session and device credential have different permissions.

Install the pinned QR package from requirements.txt before deploying offline. Supply BP_VENUE_PRINT_TOKEN to the worker account through the site's protected secret configuration. Start the following command as that account at boot with an absolute path to a persistent journal directory on local disk. Use one worker and journal per till. The HTTP client verifies the venue HTTPS certificate; supply --ca for a private CA. Loopback HTTP is supported for local integration tests.

~~~powershell
py -3 -m pip install -r requirements.txt
py -3 worker.py --url https://venue.lan --printer GPOS80 --journal C:\VenuePOS\print-journal.sqlite --ca C:\VenuePOS\venue-ca.pem
~~~

A successful submission means the spooler accepted the copy. Inspect the Windows queue and paper to determine physical completion. After a power loss during dispatch, an uncertain result is recorded for the operator. An interrupted acknowledgement is retried using the same attempt ID without sending another print. If the desk still has an unresolved copy, use the venue's audited print-resolution action after inspecting the spooler. Retain the journal on service restarts.

For local software qualification, run python -B -m unittest discover -s scripts/gpos80/bridge from the repository root. The injected printer verifies the document and durable protocol. Physical cut, driver graphics, paper-out handling and printed QR scanning remain hardware qualification on each till.

Windows and macOS share the same text-only thermal layout. Each copy starts with its centered label, followed by a centered, larger bold BREAK PERFECT, Billiards and Bar, the Rohini trade centre address and website. Bill information and item quantities follow, with right-aligned rupee amounts. Dashed rules separate sections. Fiscal, allocation and recovery details come from the saved document. The footer follows any customer QR. Verify the Windows paper width and per-document cutter setting on each delivered till.

### macOS USB G-POS INDIA 80mm Series

The native renderer prints a 576-dot monochrome receipt with monospaced Unicode text and any current customer payment QR. Compile it once on the Mac or provision a build for the same CPU architecture.

~~~sh
swiftc -O scripts/gpos80/bridge/mac-raster.swift -o /private/tmp/mac-raster
/usr/sbin/lpinfo -v
python3 scripts/gpos80/bridge/worker.py --url https://venue.lan \
  --printer 'usb://G-POS%20INDIA/80mm%20Series?serial=ACTUAL_SERIAL' \
  --journal /secure/print-journal.sqlite --ca /secure/venue-ca.pem --renderer /private/tmp/mac-raster
~~~

For permanent provisioning install the compiled renderer in the worker's protected application directory. Set the worker credential as described above. The browser and worker must use the same venue service and till assignment. Run one worker per USB unit. The worker polls every quarter second while idle and journals each individual copy before dispatch.

This G-POS model on the tested Mac fully separated a standalone diagnostic using six line feeds, ESC i, then one line feed. The default `--cut esc-i` emits this sequence once at the end of each copy. GS V full and feed-and-partial both left the full paper width attached on the tested unit. Select alternate commands only when qualifying a different unit. USB acceptance and the logged render/transport durations show when the service submitted the copy. Inspect the paper before resolving any uncertain transmission.

Run `python3 -B -m unittest discover -s scripts/gpos80/bridge` with the requirements installed. The macOS tests compile the renderer, check raster bands, column alignment, Unicode, QR orientation, cut bytes, two independently journalled dispatches and ambiguous USB failure using an injected sink.

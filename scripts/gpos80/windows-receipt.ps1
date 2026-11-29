# Enroll an exact USBPRINT instance, queue and USB port. Submit one raw ESC/POS packet.
param(
    [Parameter(Mandatory=$true)][string]$Printer,
    [Parameter(Mandatory=$true)][string]$DeviceId,
    [switch]$Probe,
    [string]$FilePath,
    [string]$Title
)
$ErrorActionPreference = "Stop"
$nameFilter = $Printer.Replace("\", "\\").Replace("'", "\'")
$queue = @(Get-CimInstance Win32_Printer -Filter "Name='$nameFilter'" | Where-Object { $_.Name -eq $Printer })
$live = @(Get-PnpDevice -PresentOnly -InstanceId $DeviceId | Where-Object { $_.InstanceId -eq $DeviceId })
if ($queue.Count -ne 1 -or $live.Count -ne 1 -or $live[0].Status -ne 'OK' -or $DeviceId -notmatch '^USBPRINT\\') { throw 'USB printer disconnected' }
$q = $queue[0]
if ($q.WorkOffline -or $q.PortName -notmatch '^USB[0-9]+$' -or $q.PrinterStatus -in @(6,7) -or $q.DetectedErrorState -in @(4,6,7,8,9,10,11)) { throw 'Physical USB queue unavailable' }
$port = (Get-ItemProperty -LiteralPath "Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Enum\$DeviceId\Device Parameters" -Name PortName).PortName
if ($port -ne $q.PortName) { throw 'Present device and printer queue USB ports do not match' }
if ($Probe) { exit 0 }
if (-not $FilePath -or -not $Title) { throw 'Missing receipt packet' }
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public class ReceiptSpool {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DocInfo { public string name; public string output; public string type; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern int StartDocPrinter(IntPtr handle, int level, [In] DocInfo info);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool WritePrinter(IntPtr handle, byte[] data, int size, out int written);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv")] static extern bool AbortPrinter(IntPtr handle);
  [DllImport("winspool.drv")] static extern bool ClosePrinter(IntPtr handle);
  public static void Send(string printer, string title, byte[] packet) {
    IntPtr h; if (!OpenPrinter(printer,out h,IntPtr.Zero)) throw new Win32Exception();
    bool open = false;
    try {
      if (StartDocPrinter(h,1,new DocInfo{name=title,type="RAW"})==0) throw new Win32Exception();
      open = true;
      int sent;
      if (!WritePrinter(h,packet,packet.Length,out sent) || sent!=packet.Length) throw new Win32Exception();
      if (!EndDocPrinter(h)) throw new Win32Exception();
      open = false;
    } finally { if(open) AbortPrinter(h); ClosePrinter(h); }
  }
}
'@
[ReceiptSpool]::Send($Printer,$Title,[IO.File]::ReadAllBytes($FilePath))

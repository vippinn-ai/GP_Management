# Synthetic hardware qualification only. The caller owns durable dispatch state.
param(
    [Parameter(Mandatory=$true)][string]$Printer,
    [Parameter(Mandatory=$true)][ValidateSet("bill","receipt")][string]$Kind,
    [Parameter(Mandatory=$true)][ValidateSet("customer","venue")][string]$Copy,
    [Parameter(Mandatory=$true)][ValidateSet("1","2","3")][string]$Till,
    [Parameter(Mandatory=$true)][string]$Job,
    [switch]$Reprint
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
$doc = New-Object Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $Printer
if (-not $doc.PrinterSettings.IsValid -or $doc.PrinterSettings.PrintToFile) { throw "Select an installed physical printer queue." }
$doc.DocumentName = "GPOS80 pilot $Job $Copy"
$doc.PrintController = New-Object Drawing.Printing.StandardPrintController
$font = New-Object Drawing.Font("Arial",9)
$brush = [Drawing.Brushes]::Black
$img = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot "pilot-850.png"))
$doc.add_PrintPage({
    param($sender,$page)
    $g = $page.Graphics
    $y = 0
    $lines = @("$($Copy.ToUpper()) COPY","TEST ONLY | COUNTER $Till","Bill PILOT-850 | Job $Job")
    if ($Reprint) { $lines = @("REPRINT") + $lines }
    if ($Kind -eq "receipt") {
        $lines += @("PAYMENT RECEIPT | PART PAID","Bill total INR 850.00","Cash received INR 400.00","Remaining due INR 450.00")
    } else {
        $lines += @("BILL | UNPAID","Gaming session  INR 500.00","Two servings of vegetable cheese grilled sandwiches  INR 400.00","Discount  -INR 50.00","Total INR 850.00","Paid INR 0.00","Remaining due INR 850.00")
    }
    $width = [Math]::Min(275,$page.PageSettings.PrintableArea.Width)
    foreach ($line in $lines) {
        $height = [Math]::Ceiling($g.MeasureString($line,$font,[int]$width).Height) + 3
        $box = [Drawing.RectangleF]::new(0,$y,$width,$height)
        $g.DrawString($line,$font,$brush,$box)
        $y += $height
    }
    if ($Kind -eq "bill" -and $Copy -eq "customer") {
        $g.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
        $g.DrawImage($img,0,$y,134,134)
    }
    $page.HasMorePages = $false
})
try { $doc.Print() } finally { $img.Dispose(); $font.Dispose(); $doc.Dispose() }

# Print one immutable receipt copy through the Windows driver's text/graphics path.
param(
    [Parameter(Mandatory=$true)][string]$Printer,
    [Parameter(Mandatory=$true)][string]$LogoFile
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
$paper = [Console]::In.ReadToEnd() | ConvertFrom-Json
$doc = New-Object Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $Printer
if (-not $doc.PrinterSettings.IsValid -or $doc.PrinterSettings.PrintToFile) {
    throw "Select an installed physical printer"
}
$doc.PrinterSettings.Copies = 1
$doc.DocumentName = [string]$paper.name
$doc.PrintController = New-Object Drawing.Printing.StandardPrintController
$font = [Drawing.Font]::new("Arial",9)
$bold = [Drawing.Font]::new("Arial",9,[Drawing.FontStyle]::Bold)
$title = [Drawing.Font]::new("Arial",11,[Drawing.FontStyle]::Bold)
$brush = [Drawing.Brushes]::Black
$script:row = 0
$script:remainder = $null
$script:printedQr = $false
$script:printedLogo = $false
# Load before beginning the document so a missing deployment asset cannot produce an unbranded copy.
$logo = [Drawing.Image]::FromFile($LogoFile)
$format = [Drawing.StringFormat]::new()
$format.FormatFlags = [Drawing.StringFormatFlags]::LineLimit
$doc.add_PrintPage({
    param($sender,$page)
    $g = $page.Graphics
    $width = [single][Math]::Min(280,$page.PageSettings.PrintableArea.Width)
    $height = $page.PageSettings.PrintableArea.Height
    if ($width -lt 160 -or $height -lt 90) { throw "Driver paper size is too small" }
    $y = [single]0
    if (-not $script:printedLogo) {
        # Windows PrintDocument uses hundredths of an inch. The web bill uses a 34 mm logo.
        $logoWidth = [single][Math]::Min(134.0, $width - 26.0)
        $logoHeight = [single]($logoWidth * $logo.Height / $logo.Width)
        $panelWidth = [single]($logoWidth + 24)
        $panelHeight = [single]($logoHeight + 16)
        if ($panelHeight + 4 -gt $height) { throw "Receipt logo exceeds driver page height" }
        $panelX = [single](($width - $panelWidth) / 2)
        $g.FillRectangle($brush, $panelX, [single]0, $panelWidth, $panelHeight)
        $g.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $imageRect = [Drawing.RectangleF]::new(($width - $logoWidth) / 2, 8, $logoWidth, $logoHeight)
        $g.DrawImage($logo, $imageRect)
        $y = [single]($panelHeight + 4)
        $script:printedLogo = $true
    }
    while ($script:row -lt $paper.rows.Count) {
        $item = $paper.rows[$script:row]
        $useFont = switch ($item.style) { "heading" { $title } "emphasis" { $bold } default { $font } }
        $line = if ($null -eq $script:remainder) { [string]$item.text } else { $script:remainder }
        if ($line.Length -eq 0) { $script:row++; continue }
        $chars = 0
        $lines = 0
        $space = [Drawing.SizeF]::new($width,[Math]::Max(0,$height-$y))
        $size = $g.MeasureString($line,$useFont,$space,$format,[ref]$chars,[ref]$lines)
        if ($chars -eq 0) {
            if ($y -eq 0) { throw "Text does not fit driver page" }
            $page.HasMorePages = $true
            return
        }
        $box = [Drawing.RectangleF]::new(0,$y,$width,$space.Height)
        $g.DrawString($line.Substring(0,$chars),$useFont,$brush,$box,$format)
        $y += [Math]::Ceiling($size.Height) + 3
        if ($chars -lt $line.Length) {
            $script:remainder = $line.Substring($chars)
            $page.HasMorePages = $true
            return
        }
        $script:remainder = $null
        $script:row++
    }
    if (-not $script:printedQr -and $paper.qr.Count -gt 0) {
        # Whole device dots keep the QR sharp. The matrix includes its quiet zone.
        $n = $paper.qr.Count
        $dots = [Math]::Floor([Math]::Min(157,$width) * $g.DpiX / (100 * $n))
        if ($dots -lt 2) { throw "QR data exceeds configured print width" }
        $cell = [single](100 * $dots / $g.DpiX)
        $side = $n * $cell
        if ($side -gt $height) { throw "QR exceeds configured page length" }
        if ($y + $side -gt $height) { $page.HasMorePages = $true; return }
        for ($r=0; $r -lt $n; $r++) {
            for ($c=0; $c -lt $n; $c++) {
                if ($paper.qr[$r][$c] -eq '1') {
                    $g.FillRectangle($brush,[single]($c*$cell),[single]($y+$r*$cell),$cell,$cell)
                }
            }
        }
        $script:printedQr = $true
    }
    $page.HasMorePages = $false
})
try { $doc.Print() } finally { $logo.Dispose(); $format.Dispose(); $title.Dispose(); $bold.Dispose(); $font.Dispose(); $doc.Dispose() }

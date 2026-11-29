# Print one immutable receipt copy through the Windows driver's text/graphics path.
param([Parameter(Mandatory=$true)][string]$Printer)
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
$font = [Drawing.Font]::new("Consolas",8)
$bold = [Drawing.Font]::new("Consolas",8,[Drawing.FontStyle]::Bold)
$brand = [Drawing.Font]::new("Consolas",11,[Drawing.FontStyle]::Bold)
$brush = [Drawing.Brushes]::Black
$script:row = 0
$script:remainder = $null
$script:printedQr = $false
$script:printedFooter = $false
$dash = [Drawing.Pen]::new([Drawing.Color]::Black, 0.8)
$dash.DashStyle = [Drawing.Drawing2D.DashStyle]::Dash
$format = [Drawing.StringFormat]::new()
$format.FormatFlags = [Drawing.StringFormatFlags]::LineLimit
$doc.add_PrintPage({
    param($sender,$page)
    $g = $page.Graphics
    $width = [single][Math]::Min(280,$page.PageSettings.PrintableArea.Width)
    $height = $page.PageSettings.PrintableArea.Height
    if ($width -lt 160 -or $height -lt 90) { throw "Driver paper size is too small" }
    $y = [single]0
    while ($script:row -lt $paper.rows.Count) {
        $item = $paper.rows[$script:row]
        if ($item.style -in @("divider","space")) {
            if ($y + 6 -gt $height) { $page.HasMorePages = $true; return }
            if ($item.style -eq "divider") { $g.DrawLine($dash, [single]0, [single]($y + 3), $width, [single]($y + 3)) }
            $y += 6; $script:row++; continue
        }
        $useFont = switch ($item.style) { "brand" { $brand } "heading" { $bold } "emphasis" { $bold } default { $font } }
        $line = if ($null -eq $script:remainder) { [string]$item.text } else { $script:remainder }
        if ($line.Length -eq 0) { $script:row++; continue }
        $chars = 0
        $lines = 0
        $rightWidth = if ($null -ne $item.right) { [Math]::Ceiling($g.MeasureString([string]$item.right,$useFont).Width) } else { 0 }
        $leftWidth = if ($rightWidth) { $width - $rightWidth - 4 } else { $width }
        if ($item.style -eq "item") { $leftWidth = [Math]::Min($leftWidth,$width * 0.65) }
        if ($leftWidth -lt 10) { throw "Amount exceeds receipt width" }
        $format.Alignment = if ($item.style -in @("brand","contact","heading")) { [Drawing.StringAlignment]::Center } else { [Drawing.StringAlignment]::Near }
        $space = [Drawing.SizeF]::new($leftWidth,[Math]::Max(0,$height-$y))
        $size = $g.MeasureString($line,$useFont,$space,$format,[ref]$chars,[ref]$lines)
        if ($chars -eq 0) {
            if ($y -eq 0) { throw "Text does not fit driver page" }
            $page.HasMorePages = $true
            return
        }
        $box = [Drawing.RectangleF]::new(0,$y,$leftWidth,$space.Height)
        $g.DrawString($line.Substring(0,$chars),$useFont,$brush,$box,$format)
        if ($rightWidth -gt 0 -and $null -eq $script:remainder) {
            $format.Alignment = [Drawing.StringAlignment]::Far
            $valueBox = [Drawing.RectangleF]::new($width-$rightWidth,$y,$rightWidth,$space.Height)
            $g.DrawString([string]$item.right,$useFont,$brush,$valueBox,$format)
        }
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
        $y += $side + 3
    }
    if ($paper.footer -and -not $script:printedFooter) {
        $footerHeight = [Math]::Ceiling($g.MeasureString([string]$paper.footer,$font).Height)
        if ($y + $footerHeight -gt $height) { $page.HasMorePages = $true; return }
        $g.DrawString([string]$paper.footer,$font,$brush,[single]0,$y)
        $script:printedFooter = $true
    }
    $page.HasMorePages = $false
})
try { $doc.Print() } finally { $dash.Dispose(); $format.Dispose(); $brand.Dispose(); $bold.Dispose(); $font.Dispose(); $doc.Dispose() }

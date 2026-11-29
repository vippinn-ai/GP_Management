// Build once at provisioning. This process renders bytes only; the worker owns USB dispatch.
import CoreGraphics
import CoreText
import Foundation

struct Row: Decodable { let text: String; let style: String; let right: String? }
struct Paper: Decodable { let rows: [Row]; let qr: [String]; let footer: String? }
enum RenderError: Error { case arguments, graphics, invalidQR, emptyText }

let width = 576
let strideBytes = width / 8
let output = FileHandle.standardOutput

// Each raster band ends at the next vertical print position. ESC/POS uses MSB first, 1 = black.
func band(_ height: Int, draw: (CGContext) throws -> Void) throws {
    var gray = [UInt8](repeating: 255, count: width * height)
    try gray.withUnsafeMutableBytes { bytes in
        guard let ctx = CGContext(data: bytes.baseAddress, width: width, height: height,
                                  bitsPerComponent: 8, bytesPerRow: width,
                                  space: CGColorSpaceCreateDeviceGray(),
                                  bitmapInfo: CGImageAlphaInfo.none.rawValue) else { throw RenderError.graphics }
        ctx.setFillColor(gray: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        try draw(ctx)
        ctx.flush()
    }
    var payload = Data([0x1d, 0x76, 0x30, 0, UInt8(strideBytes), 0, UInt8(height & 255), UInt8(height >> 8)])
    // Fixed threshold keeps small text legible and QR modules uniform.
    for y in 0..<height {
        for x in stride(from: 0, to: width, by: 8) {
            var byte: UInt8 = 0
            for bit in 0..<8 where gray[y * width + x + bit] < 164 { byte |= 0x80 >> bit }
            payload.append(byte)
        }
    }
    output.write(payload)
}

func styled(_ text: String, bold: Bool, size: CGFloat = 20) -> NSAttributedString {
    let font = CTFontCreateWithName((bold ? "Menlo-Bold" : "Menlo-Regular") as CFString, size, nil)
    return NSAttributedString(string: text, attributes: [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)
    ])
}

func drawRow(_ row: Row) throws {
    if row.style == "divider" {
        try band(12) { ctx in
            ctx.setFillColor(gray: 0, alpha: 1)
            for x in stride(from: 8, to: width - 8, by: 12) {
                ctx.fill(CGRect(x: x, y: 5, width: 8, height: 2))
            }
        }
        return
    }
    if row.style == "space" { try band(12) { _ in }; return }
    guard !row.text.isEmpty else { return }
    let centered = ["brand", "contact", "heading"].contains(row.style)
    let bold = ["brand", "heading", "emphasis"].contains(row.style)
    let value = styled(row.text, bold: bold, size: row.style == "brand" ? 28 : 20)
    let layout = CTTypesetterCreateWithAttributedString(value)
    let amount = row.right.map { CTLineCreateWithAttributedString(styled($0, bold: bold)) }
    let amountWidth = amount.map { CTLineGetTypographicBounds($0, nil, nil, nil) } ?? 0
    let reserved = max(row.style == "item" ? Double(width) * 0.35 : 0, amount == nil ? 0 : amountWidth + 12)
    let lineLimit = Double(width - 16) - reserved
    guard lineLimit > 20 else { throw RenderError.emptyText }
    var offset = 0
    while offset < value.length {
        let count = CTTypesetterSuggestLineBreak(layout, offset, lineLimit)
        guard count > 0 else { throw RenderError.emptyText }
        let line = CTTypesetterCreateLine(layout, CFRange(location: offset, length: count))
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        let lineWidth = CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
        let height = Int(ceil(ascent + descent + max(leading, 0))) + 3
        try band(height) { ctx in
            let y = ceil(descent) + 1
            ctx.textPosition = CGPoint(x: centered ? max(8, (Double(width) - lineWidth) / 2) : 8, y: y)
            CTLineDraw(line, ctx)
            if offset == 0, let right = amount {
                ctx.textPosition = CGPoint(x: Double(width - 8) - amountWidth, y: y)
                CTLineDraw(right, ctx)
            }
        }
        offset += count
    }
}

func drawQR(_ rows: [String]) throws {
    guard !rows.isEmpty else { return }
    let n = rows.count
    guard n <= 185, rows.allSatisfy({ $0.utf8.count == n && $0.utf8.allSatisfy({ $0 == 48 || $0 == 49 }) }) else {
        throw RenderError.invalidQR
    }
    let cell = min(6, (width - 16) / n)
    guard cell >= 2 else { throw RenderError.invalidQR }
    try band(cell * n) { ctx in
        ctx.setShouldAntialias(false)
        ctx.setFillColor(gray: 0, alpha: 1)
        for (r, row) in rows.enumerated() {
            for (c, bit) in row.utf8.enumerated() where bit == 49 {
                ctx.fill(CGRect(x: (width - cell * n) / 2 + c * cell, y: (n - r - 1) * cell, width: cell, height: cell))
            }
        }
    }
}

do {
    guard CommandLine.arguments.count == 1 else { throw RenderError.arguments }
    let paper = try JSONDecoder().decode(Paper.self, from: FileHandle.standardInput.readDataToEndOfFile())
    for row in paper.rows { try drawRow(row) }
    try drawQR(paper.qr)
    if let footer = paper.footer { try drawRow(Row(text: footer, style: "normal", right: nil)) }
} catch {
    FileHandle.standardError.write(Data("Receipt rendering failed: \(error)\n".utf8))
    exit(1)
}

// Build once at provisioning. This process renders bytes only; the worker owns USB dispatch.
import CoreGraphics
import ImageIO
import CoreText
import Foundation

struct Row: Decodable { let text: String; let style: String }
struct Paper: Decodable { let rows: [Row]; let qr: [String] }
enum RenderError: Error { case arguments, logo, graphics, invalidQR, emptyText }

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

func drawLogo(_ file: URL) throws {
    guard let imageSource = CGImageSourceCreateWithURL(file as CFURL, nil),
          let logo = CGImageSourceCreateImageAtIndex(imageSource, 0, nil) else { throw RenderError.logo }
    let w = 272 // Published web receipt uses a 34mm logo on a dark panel.
    let h = Int((Double(w) * Double(logo.height) / Double(logo.width)).rounded())
    guard h > 0, h < 600 else { throw RenderError.logo }
    try band(h + 40) { ctx in
        let rect = CGRect(x: (width - w) / 2 - 24, y: 4, width: w + 48, height: h + 32)
        ctx.setFillColor(gray: 0, alpha: 1)
        ctx.addPath(CGPath(roundedRect: rect, cornerWidth: 34, cornerHeight: 34, transform: nil))
        ctx.fillPath()
        ctx.interpolationQuality = .high
        ctx.draw(logo, in: CGRect(x: (width - w) / 2, y: 20, width: w, height: h))
    }
}

func drawText(_ text: String, style: String) throws {
    guard !text.isEmpty else { return }
    let heading = style == "heading" || style == "brand"
    let size: CGFloat = style == "brand" ? 29 : (heading ? 24 : 21)
    let font = CTFontCreateWithName((style == "normal" ? "Helvetica" : "Helvetica-Bold") as CFString, size, nil)
    let value = NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font, NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)])
    let layout = CTTypesetterCreateWithAttributedString(value)
    var offset = 0
    while offset < value.length {
        let count = CTTypesetterSuggestLineBreak(layout, offset, Double(width - 16))
        guard count > 0 else { throw RenderError.emptyText }
        let line = CTTypesetterCreateLine(layout, CFRange(location: offset, length: count))
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        let lineWidth = CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
        let height = Int(ceil(ascent + descent + max(leading, 0))) + 5
        try band(height) { ctx in
            ctx.textPosition = CGPoint(x: heading ? max(8, (Double(width) - lineWidth) / 2) : 8, y: ceil(descent) + 2)
            CTLineDraw(line, ctx)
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
    guard CommandLine.arguments.count == 2 else { throw RenderError.arguments }
    let paper = try JSONDecoder().decode(Paper.self, from: FileHandle.standardInput.readDataToEndOfFile())
    try drawLogo(URL(fileURLWithPath: CommandLine.arguments[1]))
    try drawText("BREAK PERFECT", style: "brand")
    try drawText("Gaming Lounge", style: "heading")
    for row in paper.rows { try drawText(row.text, style: row.style) }
    try drawQR(paper.qr)
} catch {
    FileHandle.standardError.write(Data("Receipt rendering failed: \(error)\n".utf8))
    exit(1)
}

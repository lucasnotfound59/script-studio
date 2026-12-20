import AppKit

// A feather cut from a green square of book cloth, with a short gold ink line.
let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let icons = output.appendingPathComponent("Inkwell.iconset", isDirectory: true)
try FileManager.default.createDirectory(at: icons, withIntermediateDirectories: true)
func rgb(_ hex: Int) -> NSColor {
    NSColor(srgbRed: CGFloat(hex >> 16)/255, green: CGFloat((hex >> 8) & 255)/255, blue: CGFloat(hex & 255)/255, alpha: 1)
}

func render(_ url: URL, width: Int, height: Int, _ paint: (CGContext) -> Void) throws {
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8,
                                     samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                     bytesPerRow: 0, bitsPerPixel: 0),
          let gc = NSGraphicsContext(bitmapImageRep: rep) else { throw CocoaError(.coderInvalidValue) }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = gc
    paint(gc.cgContext)
    NSGraphicsContext.restoreGraphicsState()
    guard let bytes = rep.representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
    try bytes.write(to: url)
}

func emblem(_ context: CGContext, size: CGFloat) {
    context.saveGState()
    context.scaleBy(x: size/1024, y: size/1024)
    let tile = CGRect(x: 96, y: 96, width: 832, height: 832)
    let shape = CGPath(roundedRect: tile, cornerWidth: 188, cornerHeight: 188, transform: nil)
    context.saveGState()
    context.setShadow(offset: CGSize(width: 0, height: -14), blur: 28, color: rgb(0x162721).withAlphaComponent(0.33).cgColor)
    context.setFillColor(rgb(0x214e40).cgColor)
    context.addPath(shape)
    context.fillPath()
    context.restoreGState()
    context.addPath(shape)
    context.clip()
    let green = CGGradient(colorsSpace: nil, colors: [rgb(0x164034).cgColor, rgb(0x38725b).cgColor] as CFArray, locations: [0,1])!
    context.drawLinearGradient(green, start: CGPoint(x: 730, y: 80), end: CGPoint(x: 230, y: 958), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    context.setStrokeColor(NSColor.white.withAlphaComponent(0.15).cgColor)
    context.setLineWidth(6)
    context.addPath(shape)
    context.strokePath()
    // Original Inkwell mark, in the same 40-unit grid as the web favicon.
    context.translateBy(x: 194, y: 864)
    context.scaleBy(x: 17.3, y: -17.3)
    context.setFillColor(rgb(0xfff9e7).cgColor)
    context.move(to: CGPoint(x: 6, y: 29))
    context.addCurve(to: CGPoint(x: 36, y: 4), control1: CGPoint(x: 9,y:12), control2: CGPoint(x: 23,y:4))
    context.addCurve(to: CGPoint(x: 26,y:19), control1: CGPoint(x:34,y:11), control2: CGPoint(x:31,y:15))
    context.addLine(to: CGPoint(x:20,y:20))
    context.addLine(to: CGPoint(x:23,y:21))
    context.addCurve(to: CGPoint(x:9,y:30), control1: CGPoint(x:17,y:27), control2: CGPoint(x:13,y:28))
    context.addLine(to: CGPoint(x:5,y:36))
    context.addLine(to: CGPoint(x:2,y:36))
    context.addLine(to: CGPoint(x:10,y:24))
    context.addLine(to: CGPoint(x:25,y:11))
    context.addCurve(to: CGPoint(x:6,y:29), control1: CGPoint(x:16,y:17), control2: CGPoint(x:12,y:20))
    context.fillPath()
    context.setFillColor(rgb(0xeacf91).cgColor)
    context.move(to: CGPoint(x:12,y:34))
    context.addCurve(to: CGPoint(x:34,y:34), control1: CGPoint(x:20,y:33), control2: CGPoint(x:26,y:32))
    context.addLine(to: CGPoint(x:34,y:36))
    context.addLine(to: CGPoint(x:11,y:36))
    context.fillPath()
    context.restoreGState()
}

for points in [16,32,128,256,512] {
    for scale in [1,2] {
        let name = "icon_\(points)x\(points)" + (scale == 2 ? "@2x" : "") + ".png"
        let size = points * scale
        try render(icons.appendingPathComponent(name), width: size, height: size) { emblem($0,size: CGFloat(size)) }
    }
}

func label(_ text: String, y: CGFloat, size: CGFloat, weight: NSFont.Weight, color: NSColor) {
    let style = NSMutableParagraphStyle()
    style.alignment = .center
    let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color, .paragraphStyle: style]
    (text as NSString).draw(in: NSRect(x: 20, y: y, width: 620, height: size*1.7), withAttributes: attrs)
}
for scale in [1,2] {
    let suffix = scale == 2 ? "@2x" : ""
    try render(output.appendingPathComponent("Install" + suffix + ".png"), width: 660*scale, height: 400*scale) { c in
        c.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        c.setFillColor(rgb(0xf8f7f1).cgColor)
        c.fill(CGRect(x: 0,y: 0,width: 660,height: 400))
        label("安装 Inkwell",y: 314,size: 25, weight: .semibold, color: rgb(0x204b3b))
        label("把左侧的应用拖入右侧的「应用程序」文件夹",y: 289,size: 14,weight: .regular,color: rgb(0x4c594f))
        c.setLineWidth(2.5)
        c.setLineCap(.round)
        c.setLineJoin(.round)
        c.setStrokeColor(rgb(0x618876).cgColor)
        c.move(to: CGPoint(x: 291,y: 202))
        c.addLine(to: CGPoint(x: 369,y: 202))
        c.move(to: CGPoint(x: 355,y: 216))
        c.addLine(to: CGPoint(x: 369,y: 202))
        c.addLine(to: CGPoint(x: 355,y: 188))
        c.strokePath()
        label("拷贝完成后，从「应用程序」打开。无需安装开发工具。",y: 53,size: 13,weight: .regular,color: rgb(0x54645b))
        label("适用于 Apple M 系列芯片的 Mac · macOS 14 或更新版本",y: 30,size: 12,weight: .regular,color: rgb(0x54645b))
    }
}

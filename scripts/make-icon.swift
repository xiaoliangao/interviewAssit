import AppKit

// 应用图标：把 apps/macos/AppIcon.png 裁进 macOS 的图标网格。
//
//     swift scripts/make-icon.swift <输出.icns> [源图.png]
//
// **源图进 git，.icns 不进。** 这和之前的规矩变了半条，说清为什么：
// 以前图标是 60 行 Core Graphics 画出来的（一枚朱印、后来是 CV 笑脸），
// 那种情况下二进制产物完全是派生物，没有必要入库。现在源是一张位图 ——
// 它没法由代码重算，不入库就等于构建依赖一个谁也拿不到的文件。
// 所以 `AppIcon.png` 跟着走，`.icns` 仍然打包时现生成。
//
// 几何按 macOS Big Sur 之后的图标网格：1024 的画布里，圆角方形占 824×824 居中。
// 不留这圈边距的话，它在程序坞里会比旁边所有图标都大一圈。
// 源图是满幅的，所以要**缩进这个方框再按 squircle 裁**，四角会被切掉 ——
// 这是应用图标本来的样子，不是裁坏了。

let args = CommandLine.arguments
guard args.count > 1 else {
    FileHandle.standardError.write("用法: swift scripts/make-icon.swift <输出.icns> [源图.png]\n".data(using: .utf8)!)
    exit(2)
}
/// `--png <目录>` 是导出模式，那时 args[1] 不是输出路径。
/// 两种模式的源图都排在最后一个可选位上
let pngMode = args[1] == "--png"
let outIcns = URL(fileURLWithPath: args[1])

/// 源图。默认按仓库根的相对路径找 —— 打包脚本的工作目录就钉在那儿。
let srcArgIndex = pngMode ? 3 : 2
let srcPath = args.count > srcArgIndex ? args[srcArgIndex] : "apps/macos/AppIcon.png"
guard let source = NSImage(contentsOfFile: srcPath) else {
    // 说清楚缺的是哪一个文件。这一步失败会让打出来的 .app 没有图标，
    // 而那个症状（程序坞里一张白纸）看不出根因
    FileHandle.standardError.write("读不到图标源图：\(srcPath)\n".data(using: .utf8)!)
    exit(1)
}

/// 连续圆角（squircle）的近似：系统图标的圆角半径约是边长的 22.37%
func squircle(_ rect: NSRect) -> NSBezierPath {
    NSBezierPath(roundedRect: rect, xRadius: rect.width * 0.2237, yRadius: rect.height * 0.2237)
}

func drawIcon(size: CGFloat) -> NSImage {
    let image = NSImage(size: NSSize(width: size, height: size))
    image.lockFocus()
    defer { image.unlockFocus() }

    NSGraphicsContext.current?.imageInterpolation = .high
    let s = size / 1024.0                       // 1024 画布上的尺寸 → 当前尺寸
    let plate = NSRect(x: 100 * s, y: 100 * s, width: 824 * s, height: 824 * s)

    // 先按 squircle 裁，再把源图铺满这个方框
    NSGraphicsContext.saveGraphicsState()
    squircle(plate).setClip()
    source.draw(in: plate, from: .zero, operation: .sourceOver, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()

    // 极淡的白边。源图底色很深，没有它在深色桌面上就是一块没有边界的黑
    NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.10).setStroke()
    let edge = squircle(plate.insetBy(dx: 0.5 * s, dy: 0.5 * s))
    edge.lineWidth = max(1, 3 * s)
    edge.stroke()

    return image
}

func png(_ image: NSImage, _ pixels: Int) -> Data {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = NSSize(width: pixels, height: pixels)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    // 直接按目标像素数重画，而不是缩放 1024 的那张 ——
    // 16px 上的一条 1px 描边，缩出来的和画出来的不是一回事
    let drawn = drawIcon(size: CGFloat(pixels))
    drawn.draw(in: NSRect(x: 0, y: 0, width: pixels, height: pixels))
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

// `--png <目录>` 把每一档单独导出来看。
// 小尺寸只能靠眼睛验 —— 「代码看着对」和「16 点上认得出」是两回事
if pngMode, args.count > 2 {
    let dir = URL(fileURLWithPath: args[2])
    try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    for px in [16, 32, 64, 128, 256, 512] {
        try! png(NSImage(), px).write(to: dir.appendingPathComponent("icon-\(px).png"))
    }
    print("导出到 \(dir.path)")
    exit(0)
}

// iconutil 要一个 .iconset 目录，文件名是固定的那几个
let tmp = URL(fileURLWithPath: NSTemporaryDirectory())
    .appendingPathComponent("ChapterVerse-\(UUID().uuidString).iconset")
try! FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)

let sizes: [(String, Int)] = [
    ("icon_16x16", 16), ("icon_16x16@2x", 32),
    ("icon_32x32", 32), ("icon_32x32@2x", 64),
    ("icon_128x128", 128), ("icon_128x128@2x", 256),
    ("icon_256x256", 256), ("icon_256x256@2x", 512),
    ("icon_512x512", 512), ("icon_512x512@2x", 1024),
]
for (name, px) in sizes {
    try! png(NSImage(), px).write(to: tmp.appendingPathComponent("\(name).png"))
}

let p = Process()
p.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
p.arguments = ["-c", "icns", tmp.path, "-o", outIcns.path]
try! p.run()
p.waitUntilExit()
try? FileManager.default.removeItem(at: tmp)

guard p.terminationStatus == 0 else {
    FileHandle.standardError.write("iconutil 失败\n".data(using: .utf8)!)
    exit(1)
}
let bytes = (try? FileManager.default.attributesOfItem(atPath: outIcns.path))?[.size] as? Int
print("图标写好了：\(outIcns.path)  \(bytes ?? 0) 字节")

import AppKit
import PDFKit
import WebKit

/// 外壳提供给 sidecar 的能力（见 core 的 `HostProtocol`）。
///
/// 这张表就是「外壳可替换」的分界线：前六条当年 Electron 用 dialog + Chromium 的 printToPDF
/// 实现过，这里用 NSOpenPanel + WKWebView；后七条是内置浏览器（`host:web-*`，见 WebHost.swift），
/// 将来 Windows 用 WebView2 实现同样这些。sidecar 里的 handler 一行都不知道自己在谁下面跑。
public protocol HostCapabilities: Sendable {
    func perform(channel: String, args: [JSONValue]) async throws -> JSONValue
}

public struct HostError: LocalizedError {
    public let message: String
    public var errorDescription: String? { message }
    public init(_ m: String) { message = m }
}

public struct MacHost: HostCapabilities {
    public init() {}

    public func perform(channel: String, args: [JSONValue]) async throws -> JSONValue {
        switch channel {
        case "host:pdf":
            guard case .string(let html)? = args.first, args.count > 1,
                  case .string(let out) = args[1] else { throw HostError("host:pdf 参数不对") }
            let r = await WebPdf.render(html: html, to: URL(fileURLWithPath: out))
            return try JSONValue(r)

        case "host:pick-file":
            let opts = args.first ?? .null
            return try JSONValue(await MainActor.run { Panels.pickFile(opts) })

        case "host:pick-dir":
            let opts = args.first ?? .null
            return try JSONValue(await MainActor.run { Panels.pickDir(opts) })

        case "host:open-path":
            guard case .string(let p)? = args.first else { throw HostError("host:open-path 参数不对") }
            let ok = await MainActor.run { NSWorkspace.shared.open(URL(fileURLWithPath: p)) }
            // 空串表示成功 —— 照搬 shell.openPath 的约定，好让 sidecar 两边一套代码
            return .string(ok ? "" : "无法打开 \(p)")

        case "host:confirm":
            let opts = args.first ?? .null
            return .number(Double(await MainActor.run { Panels.confirm(opts) }))

        case "host:relaunch":
            await MainActor.run { Relaunch.now() }
            return .null

        // 内置浏览器（DESIGN §4.2 ⑤）。七条都只是转给 WebHost：开页、跑 core 给的那段字、点 core 算好的坐标、交回结果
        case "host:web-open":
            guard case .string(let url)? = args.first else { throw HostError("host:web-open 参数不对") }
            let o = args.count > 1 ? args[1] : .null
            var background = true, timeout: Int?
            if case .object(let m) = o {
                if case .bool(let b)? = m["background"] { background = b }
                if case .number(let t)? = m["timeoutMs"] { timeout = Int(t) }
            }
            let web = await MainActor.run { WebHost.shared }
            return try await web.open(url, background: background, timeoutMs: timeout)

        case "host:web-close":
            guard case .string(let id)? = args.first else { throw HostError("host:web-close 参数不对") }
            await MainActor.run { WebHost.shared.close(id) }
            return .null

        case "host:web-tabs":
            return await MainActor.run { WebHost.shared.tabList() }

        case "host:web-eval":
            guard case .string(let id)? = args.first, args.count > 1, case .string(let js) = args[1] else {
                throw HostError("host:web-eval 参数不对")
            }
            let web = await MainActor.run { WebHost.shared }
            return try await web.eval(id, js)

        case "host:web-upload":
            guard args.count > 3, case .string(let id) = args[0], case .string(let ref) = args[1],
                  case .string(let script) = args[3] else { throw HostError("host:web-upload 参数不对") }
            let web = await MainActor.run { WebHost.shared }
            return try await web.upload(id, ref: ref, file: args[2], script: script)

        case "host:web-capabilities":
            return await MainActor.run { WebHost.shared.capabilities() }

        case "host:web-click":
            guard args.count > 1, case .string(let id) = args[0], case .object(let pt) = args[1],
                  case .number(let x)? = pt["x"], case .number(let y)? = pt["y"], case .number(let vw)? = pt["vw"], vw > 0
            else { throw HostError("host:web-click 参数不对") }
            let web = await MainActor.run { WebHost.shared }
            return try await web.click(id, x: x, y: y, viewportWidth: vw)

        default:
            throw HostError("外壳没有实现 \(channel)")
        }
    }
}

// MARK: - 对话框

enum Panels {
    private static func str(_ v: JSONValue?, _ k: String) -> String? {
        guard case .object(let o)? = v, case .string(let s)? = o[k] else { return nil }
        return s
    }

    @MainActor static func pickFile(_ opts: JSONValue) -> String? {
        let p = NSOpenPanel()
        p.title = str(opts, "title") ?? "选择文件"
        p.canChooseFiles = true
        p.canChooseDirectories = false
        if case .object(let o) = opts, case .array(let exts)? = o["extensions"] {
            p.allowedFileTypes = exts.compactMap { if case .string(let e) = $0 { return e } else { return nil } }
        }
        return p.runModal() == .OK ? p.url?.path : nil
    }

    @MainActor static func pickDir(_ opts: JSONValue) -> String? {
        let p = NSOpenPanel()
        p.title = str(opts, "title") ?? "选择目录"
        p.canChooseFiles = false
        p.canChooseDirectories = true
        if case .object(let o) = opts, case .bool(true)? = o["createDirectory"] {
            p.canCreateDirectories = true
        }
        return p.runModal() == .OK ? p.url?.path : nil
    }

    /// 返回按下的是第几个按钮，0 永远是取消
    @MainActor static func confirm(_ opts: JSONValue) -> Int {
        let a = NSAlert()
        a.alertStyle = .warning
        a.messageText = str(opts, "message") ?? "确定要继续吗？"
        if let d = str(opts, "detail") { a.informativeText = d }
        a.addButton(withTitle: "取消")
        a.addButton(withTitle: str(opts, "confirmLabel") ?? "确定")
        return a.runModal() == .alertFirstButtonReturn ? 0 : 1
    }
}

enum Relaunch {
    @MainActor static func now() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: Bundle.main.executablePath ?? CommandLine.arguments[0])
        p.arguments = Array(CommandLine.arguments.dropFirst())
        try? p.run()
        NSApp.terminate(nil)
    }
}

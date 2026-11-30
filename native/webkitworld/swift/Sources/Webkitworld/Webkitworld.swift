import AppKit
import WebKit

enum WorldError: LocalizedError {
    case missingWebView, frameUnavailable, invalidJSON, scriptFailed
    case scriptDiagnostics(String)

    var errorDescription: String? {
        switch self {
        case .missingWebView: return "页面视图不可用"
        case .frameUnavailable: return "指定子页面已经关闭或导航"
        case .invalidJSON: return "脚本没有返回 JSON 值"
        case .scriptFailed: return "页面脚本执行失败"
        case .scriptDiagnostics(let message): return message
        }
    }
}

@MainActor
func makeWorld() throws -> any World { BrowserWorld() }

@MainActor
private final class BrowserWorld: NSObject, World, WKScriptMessageHandler {
    private let world = WKContentWorld.world(name: "cv.local.dom")
    private let handler = "cvLocalFrame"
    private weak var webView: WKWebView?
    private var previousViews: Set<ObjectIdentifier> = []
    private var childFrames: [String: WKFrameInfo] = [:]
    private var mainDocument = ""
    private var onActivity: (() -> Void)?
    private var lastActivity: TimeInterval = -.infinity
    private var lastPopupGesture: TimeInterval = -.infinity

    func attach(win: NativeWindow) throws {
        guard let view = win.contentView?.subviews.compactMap({ $0 as? WKWebView }).first else {
            throw WorldError.missingWebView
        }
        try install(in: view)
    }

    // 用创建前后的差集识别视图，避免依赖 MyGo 按特定顺序摆放子视图。
    func captureViews(win: NativeWindow) throws {
        guard let content = win.contentView else { throw WorldError.missingWebView }
        previousViews = Set(Self.webViews(in: content).map(ObjectIdentifier.init))
    }

    func attachNewView(win: NativeWindow, onActivity: @escaping () -> Void) throws {
        guard let content = win.contentView else { throw WorldError.missingWebView }
        let added = Self.webViews(in: content).filter { !previousViews.contains(ObjectIdentifier($0)) }
        previousViews.removeAll()
        guard added.count == 1, let view = added.first else { throw WorldError.missingWebView }
        self.onActivity = onActivity
        try install(in: view)
    }

    private static func webViews(in view: NSView) -> [WKWebView] {
        if let web = view as? WKWebView { return [web] }
        return view.subviews.flatMap { webViews(in: $0) }
    }

    private func install(in view: WKWebView) throws {
        guard webView == nil else { throw WorldError.missingWebView }
        webView = view
        let controller = view.configuration.userContentController
        controller.add(self, contentWorld: world, name: handler)
        // Chrome 和站点各有独立的控制器。脚本在子框架自己的隔离环境登记。
        let activity = onActivity == nil ? "" : """
            const active = event => {
                if (!event.isTrusted) return;
                if (event.type === "pointerup") {
                    post("popupGesture");
                } else {
                    post(event.type === "wheel" ? "activity" : "gesture");
                }
            };
            for (const type of ["pointerdown", "pointerup", "keydown", "wheel"]) {
                window.addEventListener(type, active, {capture: true, passive: true});
            }
            """
        controller.addUserScript(WKUserScript(source: """
            (() => {
                const bytes = new Uint32Array(4);
                crypto.getRandomValues(bytes);
                const token = Array.from(bytes, part => part.toString(16).padStart(8, "0")).join("");
                globalThis.__cvFrameToken = token;
                globalThis.__cvLastMutation = performance.now();
                new MutationObserver(() => { globalThis.__cvLastMutation = performance.now(); })
                    .observe(document, {subtree: true, childList: true, attributes: true, characterData: true});
                const post = kind => {
                    const bridge = window.webkit?.messageHandlers?.cvLocalFrame;
                    bridge?.postMessage({kind, token, origin: location.origin, url: location.href});
                };
                post("register");
                window.addEventListener("pagehide", () => post("leave"));
                window.addEventListener("pageshow", event => { if (event.persisted) post("register"); });
                \(activity)
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === webView,
              let payload = message.body as? [String: String],
              let token = payload["token"], let kind = payload["kind"] else { return }
        switch kind {
        case "register":
            if message.frameInfo.isMainFrame {
                if mainDocument != token {
                    childFrames.removeAll()
                    mainDocument = token
                }
            } else {
                childFrames[token] = message.frameInfo
            }
        case "leave":
            if !message.frameInfo.isMainFrame { childFrames.removeValue(forKey: token) }
        case "popupGesture":
            lastPopupGesture = ProcessInfo.processInfo.systemUptime
        case "activity", "gesture":
            let now = ProcessInfo.processInfo.systemUptime
            if kind == "gesture" { lastPopupGesture = now }
            guard now - lastActivity >= 0.2 else { return }
            lastActivity = now
            onActivity?()
        default:
            break
        }
    }

    // 应用的 JavaScript 执行 API 也有用户激活语义，弹窗另外核对真实事件。
    func consumePopupGesture() -> Bool {
        guard ProcessInfo.processInfo.systemUptime - lastPopupGesture < 1.0 else { return false }
        lastPopupGesture = -.infinity
        return true
    }

    func frames() async throws -> [Frame] {
        let body = "return [location.origin, location.href];"
        var result = [try await frame(ref: "", body: body)]
        // 已移除的 iframe 不一定收到 pagehide，列出前也核对文档身份。
        for ref in childFrames.keys.sorted() {
            do {
                result.append(try await frame(ref: ref, body: body))
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                childFrames.removeValue(forKey: ref)
            }
        }
        return result
    }

    private func frame(ref: String, body: String) async throws -> Frame {
        let json = try await eval(ref: ref, body: body, data: "null", diagnostics: false)
        let values = try JSONDecoder().decode([String].self, from: Data(json.utf8))
        guard values.count == 2 else { throw WorldError.invalidJSON }
        return Frame(ref: ref, origin: values[0], url: values[1])
    }

    func eval(ref: String, body: String, data: String, diagnostics: Bool) async throws -> String {
        try Task.checkCancellation()
        guard let webView else { throw WorldError.missingWebView }
        let target = childFrames[ref]
        if !ref.isEmpty && target == nil { throw WorldError.frameUnavailable }
        let value: Any?
        do {
            value = try await webView.callAsyncJavaScript("""
                if (token && globalThis.__cvFrameToken !== token) return null;
                return JSON.stringify(await (async data => {
                    const input = data;
                    {
                        \(body)
                    }
                })(JSON.parse(encoded)) ?? null);
                """, arguments: ["token": ref, "encoded": data], in: target, contentWorld: world)
        } catch {
            try Task.checkCancellation()
            if diagnostics {
                let failure = error as NSError
                let exception = failure.userInfo["WKJavaScriptExceptionMessage"] as? String
                let message = [failure.localizedDescription, exception].compactMap { $0 }.joined(separator: "：")
                throw WorldError.scriptDiagnostics(message)
            }
            throw WorldError.scriptFailed
        }
        try Task.checkCancellation()
        if !ref.isEmpty && (value == nil || value is NSNull) { throw WorldError.frameUnavailable }
        guard let json = value as? String else { throw WorldError.invalidJSON }
        return json
    }

    nonisolated func close() {
        MainActor.assumeIsolated {
            webView?.configuration.userContentController.removeScriptMessageHandler(forName: handler, contentWorld: world)
            childFrames.removeAll()
            previousViews.removeAll()
            onActivity = nil
            webView = nil
        }
    }
}

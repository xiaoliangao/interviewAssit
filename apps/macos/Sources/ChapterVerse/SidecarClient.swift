import Foundation

/// sidecar 的 Swift 客户端。
///
/// 和 Electron 侧的 `apps/desktop/src/main/rpc.ts` 讲的是同一套帧协议
/// （见 `packages/core/src/protocol/wire.ts`）：stdio 上一行一个 JSON。
/// 这正是「换外壳」这件事的落点 —— 领域进程一行没改，换掉的只有这一侧。
public actor SidecarClient {
    public struct Ready: Sendable {
        public let pid: Int
        public let dataDir: String
        public let dbPath: String
    }

    public enum Failure: LocalizedError {
        case notRunning
        case sidecar(String)
        case badFrame(String)
        public var errorDescription: String? {
            switch self {
            case .notRunning: return "sidecar 不在"
            case .sidecar(let m): return m
            case .badFrame(let m): return "帧解析失败：\(m)"
            }
        }
    }

    private let process = Process()
    private let toChild = Pipe()
    private let fromChild = Pipe()
    private var seq = 0
    private var pending: [Int: CheckedContinuation<JSONValue, Error>] = [:]
    private var readyCont: CheckedContinuation<Ready, Error>?
    private var started = false
    private var dead: String?
    /// 半行留在这里等下一块补齐。按字节切，不按字符 ——
    /// 一个多字节字符被管道切开时，先解码再找换行会解出替换字符
    private var buffer = Data()

    private let host: HostCapabilities
    private let log: @Sendable (String) -> Void

    public init(host: HostCapabilities, log: @escaping @Sendable (String) -> Void = { _ in }) {
        self.host = host
        self.log = log
    }

    // MARK: 启动

    public func start(node: URL, script: URL, dataDir: String?, cwd: URL? = nil,
                      extraEnv: [String: String] = [:]) async throws -> Ready {
        guard !started else { throw Failure.sidecar("已经起过了") }
        started = true

        process.executableURL = node
        process.arguments = [script.path]
        // 没显式指定数据目录时，core 找的是 `<cwd>/data`。让 sidecar 的工作目录
        // 固定在仓库根，是为了「从哪儿启动的」不改变你看到的是哪个库 ——
        // 命令行采了 200 个岗位、打开应用一个都没有，就是这么来的
        if let cwd { process.currentDirectoryURL = cwd }
        var env = ProcessInfo.processInfo.environment
        if let dataDir { env["ASSIT_DATA_DIR"] = dataDir }
        // 打包之后原生绑定和注册表都在 .app 里，位置只有外壳知道
        for (k, v) in extraEnv { env[k] = v }
        process.environment = env
        process.standardInput = toChild
        process.standardOutput = fromChild
        // stderr 是真异常（原生模块加载失败之类），它不成帧，单独引出来。
        // 不接的话崩溃现场什么都看不到
        let err = Pipe()
        process.standardError = err
        err.fileHandleForReading.readabilityHandler = { [log] h in
            let d = h.availableData
            if !d.isEmpty, let s = String(data: d, encoding: .utf8) {
                log("[sidecar:stderr] \(s.trimmingCharacters(in: .whitespacesAndNewlines))")
            }
        }

        // **块的顺序必须和管道里的顺序一样。** 以前这里每来一块就开一个 `Task { feed }`，
        // 而各自开的 Task 进 actor 的先后是不保证的：一条大回复被切成几块时，
        // 后一块偶尔先拼进缓冲区，拼出一行乱码 JSON，被当成坏帧丢掉 ——
        // 丢的是 reply，等它的 await 就永远不返回。启动卡在 boot() 里、
        // 窗口画出来了却点不动，真实数据上大约十几次一回（踩过）。
        // 现在读管道那一侧只管按到达顺序投进一条流，由唯一一个消费者按顺序喂
        var push: AsyncStream<Data>.Continuation!
        let chunks = AsyncStream<Data>(bufferingPolicy: .unbounded) { push = $0 }
        let sink = push!
        fromChild.fileHandleForReading.readabilityHandler = { h in
            let d = h.availableData
            if d.isEmpty {
                // 读到头了。不摘掉 handler 的话它会带着空数据一直被叫
                h.readabilityHandler = nil
                sink.finish()
            } else {
                sink.yield(d)
            }
        }
        Task { [weak self] in
            for await d in chunks { await self?.feed(d) }
        }
        process.terminationHandler = { [weak self] p in
            Task { await self?.died("sidecar 退出了（code=\(p.terminationStatus)）") }
        }

        try process.run()
        return try await withCheckedThrowingContinuation { c in
            readyCont = c
        }
    }

    public func stop() {
        // 先合上 stdin：sidecar 读到 end 会自己关库再退，比直接 kill 干净
        try? toChild.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
    }

    // MARK: 调用

    public func call<R: Decodable>(_ channel: String, _ args: [JSONValue]) async throws -> R {
        let raw = try await callRaw(channel, args)
        let data = try JSONEncoder().encode(raw)
        do {
            return try JSONDecoder().decode(R.self, from: data)
        } catch let e as DecodingError {
            // 「The data couldn't be read because it isn't in the correct format」
            // 这句报错等于什么也没说。协议漂移时要能一眼看出是哪个字段对不上，
            // 否则每次都得重新打一遍日志才能定位
            throw Failure.badFrame("\(channel) → \(R.self)：\(Self.explain(e))")
        }
    }

    private static func explain(_ e: DecodingError) -> String {
        func path(_ ctx: DecodingError.Context) -> String {
            let p = ctx.codingPath.map(\.stringValue).joined(separator: ".")
            return p.isEmpty ? "(根)" : p
        }
        switch e {
        case .keyNotFound(let k, let c): return "缺字段 \(path(c)).\(k.stringValue)"
        case .typeMismatch(let t, let c): return "\(path(c)) 类型不是 \(t)"
        case .valueNotFound(let t, let c): return "\(path(c)) 是 null，但需要 \(t)"
        case .dataCorrupted(let c): return "\(path(c)) 内容坏了：\(c.debugDescription)"
        @unknown default: return e.localizedDescription
        }
    }

    private func callRaw(_ channel: String, _ args: [JSONValue]) async throws -> JSONValue {
        if let dead { throw Failure.sidecar(dead) }
        seq += 1
        let id = seq
        return try await withCheckedThrowingContinuation { c in
            pending[id] = c
            do {
                try send(.init(t: "call", id: id, ch: channel, args: args))
            } catch {
                pending.removeValue(forKey: id)
                c.resume(throwing: error)
            }
        }
    }

    // MARK: 帧

    private struct Outgoing: Encodable {
        let t: String
        var id: Int?
        var ch: String?
        var args: [JSONValue]?
        var ok: Bool?
        var data: JSONValue?
        var error: String?
        init(t: String, id: Int? = nil, ch: String? = nil, args: [JSONValue]? = nil,
             ok: Bool? = nil, data: JSONValue? = nil, error: String? = nil) {
            self.t = t; self.id = id; self.ch = ch; self.args = args
            self.ok = ok; self.data = data; self.error = error
        }
    }

    private func send(_ f: Outgoing) throws {
        var d = try JSONEncoder().encode(f)
        d.append(0x0A)
        try toChild.fileHandleForWriting.write(contentsOf: d)
    }

    private func feed(_ chunk: Data) {
        buffer.append(chunk)
        while let nl = buffer.firstIndex(of: 0x0A) {
            let line = buffer[buffer.startIndex..<nl]
            buffer = buffer[buffer.index(after: nl)...]
            if !line.isEmpty { handle(Data(line)) }
        }
    }

    private func handle(_ line: Data) {
        guard let obj = try? JSONDecoder().decode(JSONValue.self, from: line),
              case .object(let f) = obj, case .string(let t)? = f["t"] else {
            // 不能悄悄丢：丢的要是一条 reply，等它的那个 await 就永远等不到，
            // 界面卡死而日志里一个字都没有（踩过，见 start() 里读管道那段）
            let head = String(decoding: line.prefix(120), as: UTF8.self)
            log("[sidecar] 丢了一帧（\(line.count) 字节，解析不了）：\(head)")
            return
        }
        switch t {
        case "ready":
            guard case .number(let pid)? = f["pid"],
                  case .string(let dir)? = f["dataDir"],
                  case .string(let db)? = f["dbPath"] else { return }
            readyCont?.resume(returning: Ready(pid: Int(pid), dataDir: dir, dbPath: db))
            readyCont = nil
        case "log":
            if case .string(let l)? = f["line"] { log("[sidecar] \(l)") }
        case "reply":
            guard case .number(let idv)? = f["id"], let c = pending.removeValue(forKey: Int(idv)) else { return }
            if case .bool(true)? = f["ok"] {
                c.resume(returning: f["data"] ?? .null)
            } else {
                let msg: String
                if case .string(let m)? = f["error"] { msg = m } else { msg = "未知错误" }
                c.resume(throwing: Failure.sidecar(msg))
            }
        case "host-call":
            guard case .number(let idv)? = f["id"], case .string(let ch)? = f["ch"] else { return }
            let args: [JSONValue]
            if case .array(let a)? = f["args"] { args = a } else { args = [] }
            Task { await self.serveHost(id: Int(idv), channel: ch, args: args) }
        default:
            break
        }
    }

    /// 反向调用：sidecar 要一项只有外壳能做的事
    private func serveHost(id: Int, channel: String, args: [JSONValue]) async {
        do {
            let r = try await host.perform(channel: channel, args: args)
            try send(.init(t: "host-reply", id: id, ok: true, data: r))
        } catch {
            try? send(.init(t: "host-reply", id: id, ok: false,
                            error: error.localizedDescription))
        }
    }

    private func died(_ reason: String) {
        dead = reason
        log(reason)
        readyCont?.resume(throwing: Failure.sidecar(reason))
        readyCont = nil
        for (_, c) in pending { c.resume(throwing: Failure.sidecar(reason)) }
        pending.removeAll()
    }
}

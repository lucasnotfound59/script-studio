import Foundation

/// Owns one child. Closing the pipe on a crash also shuts the server down.
@MainActor
final class LocalService {
    private var process: Process?
    private var output: Pipe?
    private var input: Pipe?
    private var buffer = Data()
    private var stopping = false
    private var reachedReady = false
    var onReady: ((URL, String) -> Void)?
    var onFolder: ((Int, String) -> Void)?
    var onError: ((String) -> Void)?
    var running: Bool { process?.isRunning == true }

    static var home: URL {
        #if INKWELL_PREVIEW
        let name = "Inkwell Preview"
        #else
        let name = "Inkwell"
        #endif
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(name, isDirectory: true)
    }

    static var portKey: String { "PrivateEditorPort" }

    private func environment() -> [String: String] {
        let userHome = FileManager.default.homeDirectoryForCurrentUser
        let roots = FileManager.default.urls(for: .applicationDirectory, in: [.userDomainMask, .localDomainMask])
        let commands = roots.flatMap { root in
            ["ChatGPT", "Codex"].map { name in
                root.appendingPathComponent("\(name).app/Contents/Resources/codex-cli/bin").path
            }
        }
        let userBins = [".local/bin", ".volta/bin", ".npm-global/bin", ".cargo/bin"].map {
            userHome.appendingPathComponent($0).path
        }
        let systemBins = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        var env = ["HOME": userHome.path, "USER": NSUserName(), "TMPDIR": NSTemporaryDirectory(),
                   "LANG": "en_US.UTF-8", "SHELL": "/bin/zsh",
                   "PATH": (userBins + commands + systemBins).joined(separator: ":")]
        if let profile = ProcessInfo.processInfo.environment["CODEX_HOME"], !profile.isEmpty {
            env["CODEX_HOME"] = profile
        }
        env["INKWELL_HOME"] = Self.home.path
        #if INKWELL_QA
        if let testHome = ProcessInfo.processInfo.environment["INKWELL_QA_HOME"] {
            env["INKWELL_HOME"] = testHome
        }
        if ProcessInfo.processInfo.environment["INKWELL_QA_OFFLINE"] == "1" {
            env["PATH"] = "/usr/bin:/bin"
        }
        #endif
        return env
    }

    func launch() {
        guard !running, let resources = Bundle.main.resourceURL else { return }
        let node = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/InkwellNode")
        let base = resources.appendingPathComponent("Support/inkwell", isDirectory: true)
        let client = Process()
        let read = Pipe()
        let write = Pipe()
        var port = UserDefaults.standard.integer(forKey: Self.portKey)
        #if INKWELL_QA
        if ProcessInfo.processInfo.environment["INKWELL_QA_STAGE"] == "first" { port = 0 }
        #endif
        client.executableURL = node
        client.arguments = ["--jitless", base.appendingPathComponent("server/main.mjs").path, "--desktop", String(port)]
        client.currentDirectoryURL = base
        client.environment = environment()
        client.standardOutput = read
        client.standardInput = write
        // Do not collect logs or relay the pipe carrying the window session.
        client.standardError = FileHandle.standardError
        process = client
        output = read
        input = write
        reachedReady = false
        stopping = false
        buffer.removeAll()
        read.fileHandleForReading.readabilityHandler = { [weak self, weak client] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async {
                guard let self, let client, self.process === client else { return }
                self.received(data)
            }
        }
        client.terminationHandler = { [weak self] old in
            DispatchQueue.main.async {
                guard let self, self.process === old else { return }
                self.output?.fileHandleForReading.readabilityHandler = nil
                self.process = nil
                if !self.stopping {
                    let text = self.reachedReady ? "本地服务意外停止。页面会保留，请重试连接后再保存。" :
                        "无法启动本地写作服务。请确认整个 Inkwell 应用已从安装盘拷贝到应用程序文件夹。"
                    self.onError?(text)
                }
            }
        }
        do {
            try client.run()
            DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self, weak client] in
                guard let self, let client, self.process === client, !self.reachedReady, !self.stopping else { return }
                self.stop()
                self.onError?("启动用时过长，请重新连接。")
            }
        } catch {
            read.fileHandleForReading.readabilityHandler = nil
            process = nil
            onError?("无法打开应用内的写作服务。请检查应用是否拷贝完整。")
        }
    }

    private func received(_ data: Data) {
        buffer.append(data)
        while let newline = buffer.firstIndex(of: 10) {
            let line = buffer.prefix(upTo: newline)
            buffer.removeSubrange(...newline)
            do {
                guard let message = try JSONSerialization.jsonObject(with: line) as? [String: Any],
                      let event = message["event"] as? String else { continue }
                switch event {
                case "ready":
                    guard let port = message["port"] as? Int, (1024...65535).contains(port),
                          let secret = message["secret"] as? String, secret.count == 64,
                          let url = URL(string: "http://127.0.0.1:\(port)/") else { continue }
                    UserDefaults.standard.set(port, forKey: Self.portKey)
                    reachedReady = true
                    onReady?(url, secret)
                case "folder":
                    if let id = message["id"] as? Int, let kind = message["kind"] as? String { onFolder?(id, kind) }
                case "error":
                    stopping = true
                    let collision = message["code"] as? String == "EADDRINUSE"
                    onError?(collision ? "本机通信端口正在使用。请先退出其他 Inkwell 应用窗口，再重试。" : "本地写作服务无法启动，请重试。")
                default: break
                }
            } catch {
                NSLog("Inkwell received an unreadable local message.")
            }
        }
    }

    func selected(_ path: String?, request: Int) {
        do {
            var bytes = try JSONSerialization.data(withJSONObject: ["id": request, "path": path as Any])
            bytes.append(10)
            try input?.fileHandleForWriting.write(contentsOf: bytes)
        } catch { onError?("没有收到文件夹选择结果，请重试。") }
    }

    func stop() {
        guard let old = process else { return }
        stopping = true
        output?.fileHandleForReading.readabilityHandler = nil
        input?.fileHandleForWriting.closeFile()
        input = nil
        if old.isRunning {
            DispatchQueue.global().asyncAfter(deadline: .now() + 3) {
                if old.isRunning { old.terminate() }
            }
        }
    }
}

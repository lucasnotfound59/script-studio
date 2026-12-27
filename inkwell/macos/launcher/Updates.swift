import AppKit
import SwiftUI

@MainActor
final class Updates: ObservableObject {
    enum Phase: Equatable { case idle, checking, checked, downloading, verifying, verified, opening }
    enum FailureKind: Equatable { case none, check, download }
    @Published private(set) var phase = Phase.idle
    @Published private(set) var latest: MacRelease?
    @Published private(set) var lastCheck: Date?
    @Published private(set) var failure = ""
    @Published private(set) var failureKind = FailureKind.none
    @Published private(set) var progress = 0.0
    @Published private(set) var receivedBytes: Int64 = 0
    @Published private(set) var expectedBytes: Int64 = 0
    @Published private(set) var file: URL?
    @Published private(set) var offline = true
    @Published private(set) var automatic: Bool
    let installed: String
    private let preferences: UserDefaults
    private let network: URLSession
    private let cache: URL
    private let showDisk: (URL) -> Bool
    private var panel: NSWindow?
    private var panelDelegate: PanelDelegate?
    private var preferredAppearance: NSAppearance?
    private var request: Task<Void, Never>?
    private var inBackground = false
    private var timer: Timer?
    private static let interval = TimeInterval(15 * 60)
    private var lastNotice: String?
    var onVersion: ((String) -> Void)?

    init(installed: String = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "",
         preferences: UserDefaults = .standard, network: URLSession = ReleaseFeed.session(), cache: URL? = nil,
         showDisk: @escaping (URL) -> Bool = { NSWorkspace.shared.open($0) }) {
        self.installed = installed
        self.preferences = preferences
        self.network = network
        self.cache = cache ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(Bundle.main.bundleIdentifier ?? "app.inkwell.writing")
            .appendingPathComponent("Updates")
        self.showDisk = showDisk
        automatic = preferences.object(forKey: "AutomaticallyCheckMacUpdates") as? Bool ?? true
        lastCheck = preferences.object(forKey: "MacUpdateSuccess") as? Date
    }

    var available: Bool {
        if let current = AppVersion(installed), let latest { return latest.version > current }
        return false
    }
    var busy: Bool { request != nil }

    private var cachedVersion: String? {
        guard let old = preferences.string(forKey: "MacAvailableVersion"),
              let version = AppVersion(old), let here = AppVersion(installed), version > here else { return nil }
        return old
    }

    private func notify(_ version: String) {
        guard lastNotice != version else { return }
        lastNotice = version
        onVersion?(version)
    }

    func start(offline: Bool) {
        // A reloaded web view needs its initial badge even if the release didn't change.
        lastNotice = nil
        if automatic, let cachedVersion { notify(cachedVersion) }
        setOffline(offline)
    }

    func stop() {
        setOffline(true)
        request?.cancel()
        network.invalidateAndCancel()
    }

    private func reconcileAutomaticChecks() {
        if automatic && !offline {
            checkIfDue()
            return
        }
        timer?.invalidate()
        timer = nil
        if inBackground {
            // An interrupted lookup must still be due as soon as checks resume.
            preferences.removeObject(forKey: "MacUpdateAttempt")
            cancel()
        }
    }

    func setOffline(_ value: Bool) {
        offline = value
        reconcileAutomaticChecks()
    }

    func setAutomatic(_ value: Bool) {
        preferences.set(value, forKey: "AutomaticallyCheckMacUpdates")
        automatic = value
        notify(value ? cachedVersion ?? "" : "")
        reconcileAutomaticChecks()
    }

    private func scheduleCheck(after delay: TimeInterval) {
        timer?.invalidate()
        let next = Timer(fire: Date().addingTimeInterval(delay), interval: Self.interval, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.checkIfDue() }
        }
        RunLoop.main.add(next, forMode: .common)
        timer = next
    }

    func checkIfDue(now: Date = Date()) {
        guard automatic, !offline else { return }
        if let last = preferences.object(forKey: "MacUpdateAttempt") as? Date,
           (0..<Self.interval).contains(now.timeIntervalSince(last)) {
            if timer == nil { scheduleCheck(after: Self.interval - now.timeIntervalSince(last)) }
            return
        }
        guard !busy else {
            if timer == nil { scheduleCheck(after: Self.interval) }
            return
        }
        check(background: true, now: now)
    }

    func setAppearance(_ appearance: NSAppearance?) {
        preferredAppearance = appearance
        panel?.appearance = appearance
    }

    func present(checkNow: Bool) {
        if panel == nil {
            let controller = NSHostingController(rootView: UpdateView(model: self))
            let box = NSWindow(contentViewController: controller)
            box.title = "软件更新"
            box.styleMask = [.titled, .closable, .miniaturizable]
            box.isReleasedWhenClosed = false
            box.appearance = preferredAppearance
            let delegate = PanelDelegate { [weak self] in
                guard let self else { return true }
                if self.phase == .downloading || self.phase == .verifying {
                    let alert = NSAlert()
                    alert.messageText = self.phase == .verifying ? "正在校验安装包" : "正在下载安装包"
                    alert.informativeText = "关闭窗口会停止当前任务。已下载的临时进度会保留，下次可继续下载。"
                    alert.addButton(withTitle: "继续等待")
                    alert.addButton(withTitle: "停止并关闭")
                    if alert.runModal() != .alertSecondButtonReturn { return false }
                    self.cancel()
                }
                return true
            }
            box.delegate = delegate
            panelDelegate = delegate
            box.center()
            panel = box
        }
        panel?.appearance = preferredAppearance
        panel?.makeKeyAndOrderFront(nil)
        if checkNow || (automatic && !offline && latest == nil && cachedVersion != nil) { check() }
    }

    func check(background: Bool = false, now: Date = Date()) {
        guard !busy else { return }
        guard AppVersion(installed) != nil else {
            failure = UpdateIssue.incompatible.localizedDescription
            failureKind = .check
            return
        }
        if background && (!automatic || offline) { return }
        inBackground = background
        preferences.set(now, forKey: "MacUpdateAttempt")
        if automatic && !offline { scheduleCheck(after: Self.interval) }
        failure = ""
        failureKind = .none
        phase = .checking
        request = Task {
            defer {
                request = nil
                inBackground = false
                // The user may already have gone back online while cancellation finished.
                if background && Task.isCancelled { checkIfDue() }
            }
            do {
                let candidate = try await ReleaseFeed.check(using: network)
                try Task.checkCancellation()
                // Edited release notes don't change the identity of the verified installer.
                if candidate?.version != latest?.version || candidate?.size != latest?.size ||
                    candidate?.sha256 != latest?.sha256 {
                    file = nil
                }
                latest = candidate
                let version = available ? candidate?.version.description ?? "" : ""
                preferences.set(version, forKey: "MacAvailableVersion")
                lastCheck = Date()
                preferences.set(lastCheck, forKey: "MacUpdateSuccess")
                notify(version)
                phase = file == nil ? .checked : .verified
            } catch {
                if !Task.isCancelled {
                    failure = description(of: error, download: false)
                    failureKind = .check
                }
                phase = file != nil ? .verified : latest == nil ? .idle : .checked
            }
        }
    }

    private func finishTransfer() {
        request = nil
        // Catch up after a transfer without immediately overwriting a download error.
        if failureKind != .download { checkIfDue() }
    }

    func download() {
        guard !busy, available, let release = latest, file == nil else { return }
        progress = 0
        receivedBytes = 0
        expectedBytes = release.size
        failure = ""
        failureKind = .none
        phase = .downloading
        request = Task { [self] in
            defer { finishTransfer() }
            do {
                let target = try await ReleaseFeed.download(
                    release,
                    using: network,
                    root: cache,
                    progress: { [weak self] received, expected in
                        Task { @MainActor in
                            guard let self, self.phase == .downloading else { return }
                            self.receivedBytes = max(self.receivedBytes, received)
                            self.expectedBytes = expected > 0 ? expected : self.expectedBytes
                            if expected > 0 {
                                self.progress = max(self.progress, min(Double(received) / Double(expected), 1))
                            }
                        }
                    },
                    onVerifying: { [weak self] in
                        Task { @MainActor in
                            guard let self, self.phase == .downloading else { return }
                            self.phase = .verifying
                        }
                    }
                )
                try Task.checkCancellation()
                file = target
                receivedBytes = release.size
                expectedBytes = release.size
                progress = 1
                phase = .verified
            } catch {
                if !Task.isCancelled {
                    failure = description(of: error, download: true)
                    failureKind = .download
                }
                phase = .checked
            }
        }
    }

    func openImage() {
        guard !busy, available, let release = latest, let target = file else { return }
        phase = .opening
        failure = ""
        failureKind = .none
        request = Task {
            defer { finishTransfer() }
            do {
                // Recheck after the user decides to open the disk. A cached download can change.
                try await ReleaseFeed.verify(target, release: release)
                try Task.checkCancellation()
                if !showDisk(target) {
                    failure = "无法打开安装盘。请在访达中查看文件。"
                    failureKind = .download
                }
                phase = .verified
            } catch {
                if !Task.isCancelled {
                    file = nil
                    failure = description(of: error, download: true)
                    failureKind = .download
                }
                phase = file != nil ? .verified : .checked
            }
        }
    }

    func cancel() { request?.cancel() }

    private func description(of error: Error, download: Bool) -> String {
        if let issue = error as? UpdateIssue { return issue.localizedDescription }
        if let url = error as? URLError {
            if url.code == .cancelled { return download ? "下载已停止。已保留临时进度，可稍后继续。" : "检查已取消。" }
            return (download ? UpdateIssue.downloadUnavailable : UpdateIssue.unavailable).localizedDescription
        }
        return "未能读取或保存更新。请检查可用空间和文件权限。"
    }
}

@MainActor
private final class PanelDelegate: NSObject, NSWindowDelegate {
    private let shouldClose: () -> Bool
    init(shouldClose: @escaping () -> Bool) {
        self.shouldClose = shouldClose
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        shouldClose()
    }
}

private struct UpdateView: View {
    @ObservedObject var model: Updates
    private let green = Color(nsColor: NSColor(name: nil) { appearance in
        let dark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return dark
            ? NSColor(srgbRed: 0x9a / 255.0, green: 0xc7 / 255.0, blue: 0xab / 255.0, alpha: 1)
            : NSColor(srgbRed: 0x35 / 255.0, green: 0x65 / 255.0, blue: 0x51 / 255.0, alpha: 1)
    })
    private let onGreen = Color(nsColor: NSColor(name: nil) { appearance in
        let dark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return dark
            ? NSColor(srgbRed: 0x1a / 255.0, green: 0x32 / 255.0, blue: 0x25 / 255.0, alpha: 1)
            : NSColor(srgbRed: 0xff / 255.0, green: 0xff / 255.0, blue: 0xf9 / 255.0, alpha: 1)
    })
    private let caution = Color(nsColor: NSColor(name: nil) { appearance in
        let dark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return dark
            ? NSColor(srgbRed: 0xea / 255.0, green: 0xc4 / 255.0, blue: 0x89 / 255.0, alpha: 1)
            : NSColor(srgbRed: 0x96 / 255.0, green: 0x5a / 255.0, blue: 0x22 / 255.0, alpha: 1)
    })
    private var heading: String {
        if model.phase == .checking { return "正在检查更新…" }
        if model.phase == .downloading { return "正在下载安装包…" }
        if model.phase == .verifying { return "正在校验安装包…" }
        if model.phase == .opening { return "正在复核安装包…" }
        if model.file != nil { return "安装包已校验" }
        if model.failureKind == .download && !model.failure.isEmpty { return "安装包下载未完成" }
        if let latest = model.latest, model.available { return "发现新版本 \(latest.version)" }
        if !model.failure.isEmpty { return "更新检查未完成" }
        if model.phase == .idle { return "检查 Inkwell 更新" }
        if let latest = model.latest {
            return latest.version.description == model.installed ? "已是最新版本" : "当前版本比公开版更新"
        }
        return "尚无已发布的 Inkwell 版本"
    }

    private var checkExplanation: String {
        if model.offline { return "纯本地写作期间暂停自动检查。点「立即检查」会访问 GitHub。" }
        if !model.automatic { return "点「立即检查」可查询 GitHub 上的公开版本。" }
        return "启动时和运行期间约每 15 分钟查询 GitHub 公开版本，发现新版会在应用内提醒。"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 14) {
                Image(nsImage: NSApplication.shared.applicationIconImage)
                    .resizable().frame(width: 62, height: 62)
                VStack(alignment: .leading, spacing: 5) {
                    Text(heading).font(.system(size: 19, weight: .semibold))
                    Text("Inkwell \(model.installed)  ·  Apple M 系列").foregroundStyle(.secondary)
                        .font(.system(size: 13))
                }
                Spacer()
                if model.phase == .checking || model.phase == .opening || model.phase == .verifying { ProgressView().controlSize(.small) }
            }
            if let release = model.latest, model.available {
                if model.file != nil {
                    Text("打开安装盘，确认作品已保存后退出 Inkwell。将新版拖到原应用所在文件夹，选择「替换」，再打开新版。")
                        .fixedSize(horizontal: false, vertical: true).lineSpacing(4)
                    HStack {
                        Button("显示原应用位置") { NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL]) }
                        if let file = model.file {
                            Button("显示安装包") { NSWorkspace.shared.activateFileViewerSelecting([file]) }
                        }
                    }
                } else if model.phase == .verifying {
                    ProgressView()
                    Text("正在核对文件大小、SHA-256 与安装盘完整性…")
                        .font(.callout).foregroundStyle(.secondary)
                } else if model.phase == .downloading {
                    if model.receivedBytes > 0 && model.expectedBytes > 0 {
                        ProgressView(value: model.progress)
                        Text("已下载 \(ByteCountFormatter.string(fromByteCount: model.receivedBytes, countStyle: .file)) / \(ByteCountFormatter.string(fromByteCount: model.expectedBytes, countStyle: .file))（\(Int(model.progress * 100))%）  ·  完成后核对 SHA-256")
                            .font(.callout).foregroundStyle(.secondary)
                    } else {
                        ProgressView()
                        Text("正在接收数据…  ·  完成后核对 SHA-256")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                } else {
                    if !release.notes.isEmpty {
                        ScrollView {
                            Text(verbatim: release.notes).font(.body).lineSpacing(4)
                                .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                        }.frame(height: 118)
                    }
                    Text("\(release.filename)  ·  \(ByteCountFormatter.string(fromByteCount: release.size, countStyle: .file))")
                        .font(.callout).foregroundStyle(.secondary)
                }
            } else if model.phase == .checked && model.latest == nil {
                Text("GitHub 上的剧本工作台与 Mac 应用单独发布。等应用版本发布后再检查即可。")
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !model.failure.isEmpty {
                Text(model.failure).foregroundStyle(caution).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            VStack(alignment: .leading, spacing: 7) {
                Toggle("自动检查更新", isOn: Binding(get: { model.automatic }, set: model.setAutomatic))
                    .toggleStyle(.checkbox)
                Text(checkExplanation + "不会发送作品或对话。下载和安装都需要你确认。")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button("GitHub · \(ReleaseFeed.repository) ↗") {
                        NSWorkspace.shared.open(model.latest?.page ?? ReleaseFeed.website)
                    }.buttonStyle(.link)
                    Spacer()
                    if let date = model.lastCheck {
                        Text("上次检查 " + date.formatted(.dateTime.month().day().hour().minute()))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            HStack {
                if model.phase == .checking || model.phase == .downloading || model.phase == .verifying {
                    Spacer()
                    Button(model.phase == .checking ? "取消检查" : "取消下载") { model.cancel() }.disabled(model.phase == .verifying)
                } else {
                    Button("立即检查") { model.check() }.disabled(model.busy)
                    Spacer()
                    if model.available {
                        if model.file == nil {
                            Button(model.failureKind == .download ? "继续下载 / 重试" : "下载并校验") { model.download() }
                                .buttonStyle(.borderedProminent).tint(green).foregroundStyle(onGreen).disabled(model.busy)
                        } else {
                            Button("打开安装盘") { model.openImage() }
                                .buttonStyle(.borderedProminent).tint(green).foregroundStyle(onGreen).disabled(model.busy)
                        }
                    }
                }
            }
        }
        .padding(24)
        .frame(width: 490)
    }
}

import AppKit
import SwiftUI

@MainActor
final class Updates: ObservableObject {
    enum Phase: Equatable { case idle, checking, checked, downloading, verified, opening }
    @Published private(set) var phase = Phase.idle
    @Published private(set) var latest: MacRelease?
    @Published private(set) var lastCheck: Date?
    @Published private(set) var failure = ""
    @Published private(set) var progress = 0.0
    @Published private(set) var file: URL?
    @Published private(set) var offline = true
    @Published private(set) var automatic: Bool
    let installed: String
    private let preferences: UserDefaults
    private let network: URLSession
    private let cache: URL
    private let showDisk: (URL) -> Bool
    private var panel: NSWindow?
    private var request: Task<Void, Never>?
    private var inBackground = false
    private var timer: Timer?
    private static let interval = TimeInterval(24 * 3600)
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
        automatic = preferences.bool(forKey: "AutomaticallyCheckMacUpdates")
        lastCheck = preferences.object(forKey: "MacUpdateSuccess") as? Date
    }

    var available: Bool {
        if let current = AppVersion(installed), let latest { return latest.version > current }
        return false
    }
    var busy: Bool { request != nil }

    func start(offline: Bool) {
        self.offline = offline
        if timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 3600, repeats: true) { [weak self] _ in
                Task { @MainActor in self?.checkIfDue() }
            }
        }
        if let old = preferences.string(forKey: "MacAvailableVersion"),
           let version = AppVersion(old), let here = AppVersion(installed), version > here {
            onVersion?(old)
        }
        checkIfDue()
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        request?.cancel()
        network.invalidateAndCancel()
    }

    func setOffline(_ value: Bool) {
        offline = value
        if offline && inBackground { cancel() }
        if !value { checkIfDue() }
    }

    func setAutomatic(_ value: Bool) {
        preferences.set(value, forKey: "AutomaticallyCheckMacUpdates")
        automatic = value
        if !value && inBackground { cancel() }
        if value { checkIfDue() }
    }

    func checkIfDue(now: Date = Date()) {
        guard automatic, !offline, !busy, file == nil else { return }
        if let last = preferences.object(forKey: "MacUpdateAttempt") as? Date,
           (0..<Self.interval).contains(now.timeIntervalSince(last)) { return }
        check(background: true)
    }

    func present(checkNow: Bool) {
        if panel == nil {
            let controller = NSHostingController(rootView: UpdateView(model: self))
            let box = NSWindow(contentViewController: controller)
            box.title = "软件更新"
            box.styleMask = [.titled, .closable, .miniaturizable]
            box.isReleasedWhenClosed = false
            box.center()
            panel = box
        }
        panel?.makeKeyAndOrderFront(nil)
        let remembered = preferences.string(forKey: "MacAvailableVersion").flatMap(AppVersion.init)
        let previouslyFound = AppVersion(installed).map { current in remembered.map { $0 > current } ?? false } ?? false
        if file == nil && (checkNow || (latest == nil && previouslyFound && !offline)) { check() }
    }

    func check(background: Bool = false) {
        guard !busy else { return }
        guard AppVersion(installed) != nil else { failure = UpdateIssue.incompatible.localizedDescription; return }
        if background && (!automatic || offline) { return }
        inBackground = background
        preferences.set(Date(), forKey: "MacUpdateAttempt")
        failure = ""
        phase = .checking
        request = Task {
            defer { request = nil; inBackground = false }
            do {
                let candidate = try await ReleaseFeed.check(using: network)
                try Task.checkCancellation()
                if candidate != latest { file = nil }
                latest = candidate
                let version = available ? candidate?.version.description ?? "" : ""
                preferences.set(version, forKey: "MacAvailableVersion")
                lastCheck = Date()
                preferences.set(lastCheck, forKey: "MacUpdateSuccess")
                onVersion?(version)
                phase = file == nil ? .checked : .verified
            } catch {
                if !Task.isCancelled {
                    failure = description(of: error)
                    if file == nil { latest = nil }
                }
                phase = file != nil ? .verified : latest == nil ? .idle : .checked
            }
        }
    }

    func download() {
        guard !busy, available, let release = latest, file == nil else { return }
        progress = 0
        failure = ""
        phase = .downloading
        request = Task { [self] in
            defer { request = nil }
            do {
                let target = try await ReleaseFeed.download(release, using: network, root: cache) { [weak self] value in
                    Task { @MainActor in
                        if let self, self.phase == .downloading { self.progress = max(self.progress, min(value, 1)) }
                    }
                }
                try Task.checkCancellation()
                file = target
                phase = .verified
            } catch {
                if !Task.isCancelled { failure = description(of: error) }
                phase = .checked
            }
        }
    }

    func openImage() {
        guard !busy, available, let release = latest, let target = file else { return }
        phase = .opening
        failure = ""
        request = Task {
            defer { request = nil }
            do {
                // Recheck after the user decides to open the disk. A cached download can change.
                try await ReleaseFeed.verify(target, release: release)
                try Task.checkCancellation()
                if !showDisk(target) { failure = "无法打开安装盘。请在访达中查看文件。" }
                phase = .verified
            } catch {
                if !Task.isCancelled {
                    file = nil
                    failure = description(of: error)
                }
                phase = file != nil ? .verified : .checked
            }
        }
    }

    func cancel() { request?.cancel() }

    private func description(of error: Error) -> String {
        if let issue = error as? UpdateIssue { return issue.localizedDescription }
        if let url = error as? URLError {
            if url.code == .cancelled { return "下载已停止。请检查安装包大小并重试。" }
            return UpdateIssue.unavailable.localizedDescription
        }
        return "未能读取或保存更新。请检查可用空间和文件权限。"
    }
}

private struct UpdateView: View {
    @ObservedObject var model: Updates
    private let green = Color(red: 0.20, green: 0.41, blue: 0.32)
    private var heading: String {
        if model.phase == .checking { return "正在检查更新…" }
        if model.phase == .downloading { return "正在下载安装包…" }
        if model.phase == .opening { return "正在复核安装包…" }
        if model.file != nil { return "安装包已校验" }
        if let latest = model.latest, model.available { return "发现新版本 \(latest.version)" }
        if !model.failure.isEmpty { return "更新检查未完成" }
        if model.phase == .idle { return "检查 Inkwell 更新" }
        if let latest = model.latest {
            return latest.version.description == model.installed ? "已是最新版本" : "当前版本比公开版更新"
        }
        return "尚无已发布的 Inkwell 版本"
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
                if model.phase == .checking || model.phase == .opening { ProgressView().controlSize(.small) }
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
                } else if model.phase == .downloading {
                    ProgressView(value: model.progress)
                    Text("已下载 \(Int(model.progress * 100))%  ·  完成后核对 SHA-256")
                        .font(.callout).foregroundStyle(.secondary)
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
                Text(model.failure).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            VStack(alignment: .leading, spacing: 7) {
                Toggle("每天自动检查更新", isOn: Binding(get: { model.automatic }, set: model.setAutomatic))
                    .toggleStyle(.checkbox)
                Text(model.offline ? "纯本地写作期间暂停自动检查。点「立即检查」会访问 GitHub。" :
                        "仅查询公开版本信息，不发送作品或对话。下载和安装都需要你确认。")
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
                if model.phase == .checking || model.phase == .downloading {
                    Spacer()
                    Button(model.phase == .checking ? "取消检查" : "取消下载") { model.cancel() }
                } else {
                    Button("立即检查") { model.check() }.disabled(model.busy)
                    Spacer()
                    if model.available {
                        if model.file == nil {
                            Button("下载并校验") { model.download() }.buttonStyle(.borderedProminent).tint(green).disabled(model.busy)
                        } else {
                            Button("打开安装盘") { model.openImage() }.buttonStyle(.borderedProminent).tint(green).disabled(model.busy)
                        }
                    }
                }
            }
        }
        .padding(24)
        .frame(width: 490)
    }
}

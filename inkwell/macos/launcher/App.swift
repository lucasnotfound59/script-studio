import AppKit
import WebKit
import UniformTypeIdentifiers

@main
@MainActor
final class InkwellApp: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    private var window: NSWindow!
    private var web: WKWebView!
    private var origin: URL?
    private var spinner: NSProgressIndicator!
    private var ready = false
    private var closing = false
    private var reporting = false
    private static let themeKey = "LastWebTheme"
    private let service = LocalService()
    private let updates = Updates()

    static func main() {
        let application = NSApplication.shared
        let app = InkwellApp()
        application.setActivationPolicy(.regular)
        application.delegate = app
        withExtendedLifetime(app) { application.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenu()
        updates.onVersion = { [weak self] version in
            guard let self, self.ready else { return }
            self.web.callAsyncJavaScript("window.inkwellWindow?.updateNotice(version)", arguments: ["version": version],
                                         in: nil, in: .page, completionHandler: nil)
        }
        let frame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let size = NSSize(width: min(1460, frame.width * 0.94), height: min(990, frame.height * 0.92))
        let rect = NSRect(origin: .zero, size: size)
        window = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.minSize = NSSize(width: 920, height: 610)
        window.title = "Inkwell"
        applyTheme(UserDefaults.standard.string(forKey: Self.themeKey) ?? "light", persist: false)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("WritingWindow")
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.userContentController.add(self, name: "inkwell")
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: rect, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = false
        web.autoresizingMask = [.width, .height]
        window.contentView = web
        spinner = NSProgressIndicator(frame: NSRect(x: rect.midX - 12, y: rect.midY - 12, width: 24, height: 24))
        spinner.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
        spinner.style = .spinning
        spinner.isDisplayedWhenStopped = false
        web.addSubview(spinner)
        spinner.startAnimation(nil)
        service.onReady = { [weak self] url, key in self?.connect(url, key: key) }
        service.onFolder = { [weak self] id, kind in self?.chooseFolder(id, kind: kind) }
        service.onError = { [weak self] text in self?.report(text) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        #if INKWELL_QA
        NSLog("QA started application")
        #endif
        service.launch()
    }

    private func connect(_ url: URL, key: String) {
        #if INKWELL_QA
        NSLog("QA loading window")
        #endif
        guard let host = url.host,
              let cookie = HTTPCookie(properties: [.domain: host, .path: "/", .name: "InkwellWindow",
              .value: key, .discard: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE",
              HTTPCookiePropertyKey("SameSite"): "Strict"]) else {
            report("无法初始化本机窗口，请重新启动应用。")
            return
        }
        origin = url
        web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
            guard let self else { return }
            if self.ready {
                self.command("reconnected")
            } else {
                self.web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
            }
        }
    }

    private func chooseFolder(_ id: Int, kind: String) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.resolvesAliases = true
        if kind == "open" {
            panel.message = "选择一部作品的文件夹。剧本请选择包含进度表的根目录。"
            panel.prompt = "打开作品"
        } else {
            panel.message = "选择保存位置。将在这里新建" + (kind == "novel" ? "小说" : "剧本") + "文件夹。"
            panel.prompt = "存放在这里"
        }
        panel.beginSheetModal(for: window) { [weak self] response in
            self?.service.selected(response == .OK ? panel.url?.path : nil, request: id)
        }
    }

    private func isLocal(_ url: URL?) -> Bool {
        guard let origin, let url else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port &&
            url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let location = navigationAction.request.url
        if navigationAction.shouldPerformDownload && isLocal(navigationAction.sourceFrame.request.url),
           let origin, location?.absoluteString.hasPrefix("blob:" + origin.absoluteString) == true {
            decisionHandler(.download)
            return
        }
        if navigationAction.targetFrame?.isMainFrame == false &&
           location?.absoluteString == "about:srcdoc" &&
           isLocal(navigationAction.sourceFrame.request.url) {
            decisionHandler(.allow)
            return
        }
        decisionHandler(isLocal(location) && navigationAction.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        #if INKWELL_QA
        let environment = ProcessInfo.processInfo.environment
        if environment["INKWELL_QA_OFFLINE"] == "1", let root = environment["INKWELL_QA_HOME"] {
            guard suggestedFilename.hasSuffix("-合稿.docx") else { completionHandler(nil); return }
            completionHandler(URL(fileURLWithPath: root).appendingPathComponent("qa-export.docx"))
            return
        }
        #endif
        let save = NSSavePanel()
        save.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        save.canCreateDirectories = true
        save.beginSheetModal(for: window) { response in completionHandler(response == .OK ? save.url : nil) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code != NSURLErrorCancelled { alert("没有导出文件", "请检查保存位置和写入权限，重试导出。") }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, isLocal(frame.request.url) else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            guard response == .OK else { completionHandler(nil); return }
            if !parameters.allowsDirectories {
                completionHandler(panel.urls)
                return
            }
            // WKWebView's directory input can otherwise hand the page only the
            // first file on macOS. Expand the selected folder here, before the
            // files enter the read-only import pipeline. The page still filters
            // extensions and hidden paths, and the source folder is never written.
            let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isHiddenKey]
            let excluded = Set([".inkwell", "node_modules", "_工具", "_备份", "导入原件"])
            var files: [URL] = []
            for root in panel.urls {
                guard let iterator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys,
                                                                      options: [.skipsPackageDescendants, .skipsHiddenFiles]) else { continue }
                for case let url as URL in iterator {
                    let parts = url.pathComponents
                    if parts.contains(where: { excluded.contains($0) }) {
                        if parts.count > root.pathComponents.count { iterator.skipDescendants() }
                        continue
                    }
                    let values = try? url.resourceValues(forKeys: Set(keys))
                    if values?.isDirectory == true { continue }
                    if values?.isRegularFile == true { files.append(url) }
                }
            }
            completionHandler(files)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { report("无法连接本地编辑器。请重试。") }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        if let origin, service.running { webView.load(URLRequest(url: origin)) }
        else { report("写作窗口意外关闭。重试后可以检查恢复草稿。") }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, isLocal(message.frameInfo.request.url),
              let item = message.body as? [String: String], let action = item["action"] else { return }
        #if INKWELL_QA
        let offline = item["value"] != "online" || ProcessInfo.processInfo.environment["INKWELL_QA_OFFLINE"] == "1"
        #else
        let offline = item["value"] != "online"
        #endif
        switch action {
        #if INKWELL_QA
        case "stage":
            NSLog("QA stage %@", item["value"] ?? "unnamed")
        #endif
        case "ready":
            ready = true
            spinner.stopAnimation(nil)
            updates.start(offline: offline)
            #if INKWELL_QA
            runNativeChecks(web)
            #endif
        case "title":
            if let title = item["value"] { window.title = String(title.prefix(160)) }
        case "theme":
            applyTheme(item["value"] == "dark" ? "dark" : "light", persist: true)
        case "networkMode":
            if ready { updates.setOffline(offline) }
        case "updates":
            updates.present(checkNow: false)
        case "codexHelp":
            if let url = URL(string: "https://developers.openai.com/codex/cli/") { NSWorkspace.shared.open(url) }
        default: break
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window?.makeKeyAndOrderFront(nil)
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil)
        return false
    }

    private func applyTheme(_ value: String, persist: Bool) {
        let isDark = value == "dark"
        if persist {
            UserDefaults.standard.set(isDark ? "dark" : "light", forKey: Self.themeKey)
        }
        let appearance = NSAppearance(named: isDark ? .darkAqua : .aqua)
        window?.appearance = appearance
        window?.backgroundColor = isDark
            ? NSColor(srgbRed: 0x22 / 255.0, green: 0x25 / 255.0, blue: 0x23 / 255.0, alpha: 1)
            : NSColor(srgbRed: 0xfc / 255.0, green: 0xfb / 255.0, blue: 0xf7 / 255.0, alpha: 1)
        updates.setAppearance(appearance)
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if closing { return .terminateLater }
        guard ready, web != nil else { return .terminateNow }
        closing = true
        var settled = false
        let timeout = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self, !settled else { return }
                settled = true
                let allow = self.confirmExit("无法确认保存状态", "编辑窗口在 5 秒内未响应，直接退出可能丢失未保存的输入。", "仍要退出")
                self.closing = false
                sender.reply(toApplicationShouldTerminate: allow)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: timeout)
        // Start the WebKit request before returning to AppKit's termination
        // run loop. A main-actor task queued from a menu callback can stall
        // until the modal loop has already received a reply.
        web.callAsyncJavaScript("return await window.inkwellWindow.prepareClose()", in: nil, in: .page) { [weak self] result in
            timeout.cancel()
            guard !settled else { return }
            settled = true
            guard let self else { sender.reply(toApplicationShouldTerminate: false); return }
            let allow: Bool
            switch result {
            case .success(let status):
                switch status as? String {
                case "saved": allow = true
                case "busy":
                    allow = self.confirmExit("仍在生成回复", "退出会停止本应用正在进行的请求，已保存的文字会保留。", "停止并退出")
                case "composition":
                    self.alert("输入尚未完成", "请先确认输入法候选词，再退出。")
                    allow = false
                case "working":
                    self.alert("操作尚未完成", "请等待当前项目操作结束后再退出。")
                    allow = false
                default:
                    allow = self.confirmExit("部分内容没有保存", "建议先返回编辑器处理冲突或导出文稿，直接退出可能丢失未保存的输入。", "仍要退出")
                }
            case .failure:
                allow = self.confirmExit("无法确认保存状态", "请检查文稿是否已保存。", "仍要退出")
            }
            self.closing = false
            sender.reply(toApplicationShouldTerminate: allow)
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        updates.stop()
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "inkwell")
        service.stop()
    }

    private func report(_ text: String) {
        #if INKWELL_QA
        NSLog("QA connection issue %@", text)
        #endif
        guard !reporting, !closing else { return }
        reporting = true
        spinner.stopAnimation(nil)
        let box = NSAlert()
        box.messageText = "Inkwell 暂时无法连接"
        box.informativeText = text
        box.addButton(withTitle: "重试")
        box.addButton(withTitle: ready ? "保留窗口" : "退出")
        let first = box.runModal() == .alertFirstButtonReturn
        reporting = false
        if first {
            if service.running, let origin { web.load(URLRequest(url: origin)) }
            else { service.launch() }
        } else if !ready { NSApp.terminate(nil) }
    }

    private func confirmExit(_ title: String, _ text: String, _ action: String) -> Bool {
        let box = NSAlert()
        box.messageText = title
        box.informativeText = text
        box.addButton(withTitle: "返回编辑器")
        box.addButton(withTitle: action)
        return box.runModal() == .alertSecondButtonReturn
    }
    private func alert(_ title: String, _ text: String) {
        let box = NSAlert()
        box.messageText = title
        box.informativeText = text
        box.runModal()
    }

    private func command(_ name: String) {
        guard ready else { return }
        Task {
            do {
                _ = try await web.callAsyncJavaScript("window.inkwellWindow.command(name)", arguments: ["name": name], in: nil, contentWorld: .page)
            } catch {
                alert("暂时无法执行这个操作", "请确认工作台已加载，再重试。")
            }
        }
    }
    @objc private func fromMenu(_ sender: NSMenuItem) {
        if let command = sender.representedObject as? String { self.command(command) }
    }
    @objc private func notices() {
        if let url = Bundle.main.url(forResource: "Notices", withExtension: "txt") { NSWorkspace.shared.open(url) }
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if ready { updates.checkIfDue() }
    }

    @objc private func checkForUpdates() {
        updates.present(checkNow: true)
    }

    private func installMenu() {
        let root = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = root.addItem(withTitle: title, action: nil, keyEquivalent: "")
            let sub = NSMenu(title: title)
            item.submenu = sub
            return sub
        }
        func item(_ menu: NSMenu, _ title: String, _ code: String, _ key: String = "", _ flags: NSEvent.ModifierFlags = [.command]) {
            let item = menu.addItem(withTitle: title, action: #selector(fromMenu(_:)), keyEquivalent: key)
            item.keyEquivalentModifierMask = flags
            item.representedObject = code
            item.target = self
        }
        let app = menu("Inkwell")
        app.addItem(withTitle: "关于 Inkwell", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(withTitle: "检查更新…", action: #selector(checkForUpdates), keyEquivalent: "").target = self
        app.addItem(.separator())
        item(app, "设置…", "settings", ",")
        item(app, "写作设置…", "rules")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 Inkwell", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "隐藏其他应用", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h").keyEquivalentModifierMask = [.option, .command]
        app.addItem(withTitle: "全部显示", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "退出 Inkwell", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let file = menu("文件")
        item(file, "新建小说…", "novel", "n", [.command, .shift])
        item(file, "新建剧本…", "studio")
        item(file, "智能导入…", "bring")
        item(file, "新建文稿…", "create", "n")
        item(file, "打开作品文件夹…", "folder", "o")
        file.addItem(.separator())
        item(file, "保存", "save", "s")
        item(file, "导入 DOCX…", "docx")
        item(file, "参考资料库…", "library")
        item(file, "导出当前文稿…", "export", "e", [.command, .shift])
        item(file, "合稿导出…", "exportBook")
        item(file, "迁移项目对话…", "transfer")
        file.addItem(.separator())
        file.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu("编辑")
        item(edit, "撤销", "undo", "z")
        item(edit, "重做", "redo", "z", [.command, .shift])
        edit.addItem(.separator())
        for (label, selector, key) in [("剪切","cut:","x"), ("拷贝","copy:","c"), ("粘贴","paste:","v"), ("全选","selectAll:","a")] {
            edit.addItem(withTitle: label, action: Selector(selector), keyEquivalent: key)
        }
        edit.addItem(.separator())
        item(edit, "查找和替换", "find", "f")
        item(edit, "全书查找…", "searchBook", "f", [.command, .option])
        item(edit, "添加书签或批注…", "addMark", "m", [.command, .shift])
        item(edit, "书签与批注…", "marks")
        item(edit, "版本历史…", "history")
        item(edit, "审阅修改…", "review")
        let view = menu("显示")
        item(view, "正文排版…", "type")
        item(view, "专注模式", "focus", "f", [.command, .shift])
        item(view, "切换深色模式", "theme", "d", [.command, .shift])
        view.addItem(withTitle: "切换全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
        let windows = menu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows
        let help = menu("帮助")
        item(help, "欢迎使用 Inkwell", "welcome")
        item(help, "新手教程…", "tutorial")
        item(help, "写作入门", "guide", "?")
        help.addItem(withTitle: "开源组件许可", action: #selector(notices), keyEquivalent: "").target = self
        NSApp.helpMenu = help
        NSApp.mainMenu = root
    }
}

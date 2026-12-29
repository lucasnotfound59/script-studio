// Compiled only into an isolated QA bundle. The public app has no test interface.
import AppKit
import WebKit

@MainActor
func runNativeChecks(_ web: WKWebView) {
    let env = ProcessInfo.processInfo.environment
    guard let root = env["INKWELL_QA_HOME"], env["INKWELL_QA_OFFLINE"] == "1" else { return }
    let output = URL(fileURLWithPath: root).appendingPathComponent("window-check.json")
    let stage = env["INKWELL_QA_STAGE"] ?? "first"
    Task {
        let checks = #"""
        const until = async (read, label) => {
          window.webkit.messageHandlers.inkwell.postMessage({action:"stage",value:label})
          for (let i = 0; i < 200; i++) {
            if (read()) return
            if ([1,5,20].includes(i))window.webkit.messageHandlers.inkwell.postMessage({action:"stage",value:label+" · "+document.visibilityState+" · "+(document.querySelector(".kb-state")?.textContent||"no indicator")+" · "+(document.querySelector(".save")?.textContent||"no save state")})
            await new Promise(done => setTimeout(done, 40))
          }
          throw Error("Missing " + label)
        }
        const require = (condition, label) => { if (!condition) throw Error(label) }
        const button = name => Array.from(document.querySelectorAll('button')).find(b =>
          b.getAttribute("aria-label") === name || b.innerText.trim() === name)
        const beat = () => new Promise(done => setTimeout(done, 80))
        await until(() => document.querySelector('.book small')?.innerText === '示例', "isolated sample")
        const first = document.querySelector('.welcome')
        require(!!first === (stage === "first"), "first run visibility")
        if (first) {
          require(!!button("跳过教程"), "guided first run")
          button('试读示例').click()
          await until(() => button("下一步"), "tutorial")
          button("下一步").click()
          await until(() => document.querySelector(".tour-services"), "connection settings")
          document.querySelector(".tour-services button:last-child").click()
          await until(() => document.querySelector('.tour-services button:last-child[aria-pressed="true"]'), "stay offline")
          button("下一步").click()
          await until(() => button("接受建议"), "rehearsal")
          const versions = document.querySelectorAll(".rehearsal .variant-picker button")
          require(versions.length === 3, "three local practice versions")
          versions[1].click()
          await until(() => document.querySelector(".practice-sentence ins")?.innerText.includes("短哨"), "compare alternatives")
          button("接受建议").click()
          await until(() => button("撤销练习"), "practice undo")
          require(document.querySelector(".practice-sentence").innerText.includes("短哨"), "accept only selected alternative")
          button("撤销练习").click()
          await until(() => button("接受建议"), "practice restored")
          button("开始写作").click()
          await until(() => !document.querySelector('.tour'), "welcome dismissed")
        }
        await until(() => document.querySelector('.cm-content'), "editor")
        await until(() => !document.querySelector('.composer textarea').disabled, "chat ready")
        const count = document.querySelector('.composer select[aria-label="方案数量"]')
        require(count?.value === (first ? "3" : "5"), "per-chat choice count")
        if (first) {
          count.value = "5"
          count.dispatchEvent(new Event("change", {bubbles:true}))
          await beat()
          window.inkwellWindow.updateNotice('0.9.1')
          await until(() => button("有新版本 0.9.1"), "sidebar update link")
          require(!button("查看更新"), "no automatic toast in pure local mode")
          window.inkwellWindow.updateNotice('')
          await until(() => !button("有新版本 0.9.1"), "clear update link")
        }
        const checks = { isWebKit: /AppleWebKit/.test(navigator.userAgent), privateCookie: !document.cookie.includes("InkwellWindow"), firstRun: !!first,
          origin: location.origin, fit: document.documentElement.scrollWidth <= innerWidth }
        require(checks.privateCookie && checks.fit && checks.isWebKit, "private window")
        require(!document.querySelector('.connection.online'), "offline editing expected")
        if (stage === "again") {
          require(!first, "onboarding should only appear once")
          await until(() => document.querySelector('.composer textarea').value === '窗口草稿测试', 'persisted conversation draft')
          require(document.querySelector('.cm-content').innerText.includes('纸页和潮声。'), 'persisted content')
          return {...checks, restored: true}
        }
        if (button("查看必读")) {
          if (!document.querySelector(".reader-layout")) button("查看必读").click()
          await until(() => document.querySelector(".reader-layout"), "reading guide")
          for (let i = 0; i < 10 && button("阅读下一份"); i++) { button("阅读下一份").click(); await beat() }
          button("我已核读，开始写作").click()
          await until(() => !document.querySelector("dialog"), "reading confirmation")
        }
        const draft = document.querySelector(".cm-content")
        require(draft.isContentEditable, "editable")
        await until(() => button("共写一场"), "novel co-writing available")
        button("共写一场").click()
        await until(() => document.querySelector(".scene-instruction") && button("试写一场"), "scene panel")
        require(button("试写一场").disabled && button("只审读").disabled, "no offline scene requests")
        button("对话").click()
        await until(() => document.querySelector(".composer textarea"), "return to chat")
        require(draft === document.querySelector(".cm-content"), "same editor after co-writing")
        draft.focus()
        const line = draft.querySelectorAll(".cm-line")[2]
        const selection = getSelection()
        selection.collapse(line.firstChild, line.firstChild.length)
        await beat()
        document.execCommand("insertText", false, "纸页和潮声。")
        await until(() => draft.innerText.includes("纸页和潮声。"), "input")
        window.inkwellWindow.command("save")
        await until(() => document.querySelector(".save").innerText.includes("已保存"), "save")
        await until(() => document.querySelector(".kb-state")?.innerText.includes("已同步"), "memory index")
        button("作品记忆").click()
        const recent = () => Array.from(document.querySelectorAll(".memory-directory button")).find(el => el.querySelector("span")?.innerText === "近期修改")
        await until(recent, "memory navigation")
        recent().click()
        await until(() => document.querySelector("dialog .memory-entry")?.innerText.includes("纸页和潮声"), "current revision in memory")
        button("关闭").click()
        await beat()
        document.querySelector(".context-link").click()
        await until(() => document.querySelector("dialog .context-list")?.textContent.includes("纸页和潮声"), "private local context")
        button("关闭").click()
        await beat()
        button("设置").click()
        await until(() => button("作品记忆设置"), "local settings")
        button("作品记忆设置").click()
        await until(() => button("本地模型"), "model tab")
        button("本地模型").click()
        await until(() => button("下载模型"), "model not bundled")
        button("完成").click()
        await beat()
        window.inkwellWindow.command("review")
        await until(() => document.querySelector("dialog .delta.added"), "review diff")
        button("关闭").click()
        await beat()
        window.inkwellWindow.command("focus")
        await until(() => document.querySelector(".focused"), "focus mode")
        window.inkwellWindow.command("focus")
        await beat()
        const chat = document.querySelector(".composer textarea")
        chat.focus()
        document.execCommand("insertText", false, "窗口草稿测试")
        await until(() => chat.value === "窗口草稿测试", "draft")
        require(await window.inkwellWindow.prepareClose() === "saved", "shutdown handshake")
        return {...checks, saved: true, memory: true}
        """#
        var record: [String: Any]
        do {
            let result = try await web.callAsyncJavaScript(checks, arguments: ["stage": stage], in: nil, contentWorld: .page)
            record = result as? [String: Any] ?? ["failure": "no result"]
        } catch {
            let nsError = error as NSError
            record = ["failure": nsError.userInfo["WKJavaScriptExceptionMessage"] as? String ?? nsError.localizedDescription]
        }
        do {
            let bytes = try JSONSerialization.data(withJSONObject: record, options: [.sortedKeys])
            try bytes.write(to: output, options: [.atomic])
        } catch {
            NSLog("QA report failed")
            exit(1)
        }
        if record["failure"] != nil { exit(1) }
        NSApp.terminate(nil)
    }
}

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
          window.inkwellWindow.updateNotice('0.10.1')
          await until(() => button("有新版本 0.10.1"), "sidebar update link")
          require(!button("查看更新"), "no automatic toast in pure local mode")
          window.inkwellWindow.updateNotice('')
          await until(() => !button("有新版本 0.10.1"), "clear update link")
        }
        const checks = { isWebKit: /AppleWebKit/.test(navigator.userAgent), privateCookie: !document.cookie.includes("InkwellWindow"), firstRun: !!first,
          origin: location.origin, fit: document.documentElement.scrollWidth <= innerWidth }
        require(checks.privateCookie && checks.fit && checks.isWebKit, "private window")
        require(!document.querySelector('.connection.online'), "offline editing expected")
        if (stage === "again") {
          require(!first, "onboarding should only appear once")
          await until(() => document.querySelector(".ink-mark")?.title.includes("这个批注不进正文"), "mark restored")
          await until(() => document.querySelector('.composer textarea').value === '窗口草稿测试', 'persisted conversation draft')
          require(document.querySelector('.cm-content').innerText.includes('纸页和潮声。'), 'persisted content')
          await until(() => button("共写一场"), "co-writing after relaunch")
          button("共写一场").click()
          await until(() => document.querySelector(".scene-history:not(.round-resume) button"), "archived scene")
          document.querySelector(".scene-history:not(.round-resume) button").click()
          await until(() => document.querySelector('[aria-label="场景试读稿"]')?.value === "邮局的挂钟快了两分钟。", "exact restored prose")
          require(!!button("接着写下一场") && !document.querySelector('.cm-content').innerText.includes("挂钟快了"), "archive separated from body")
          return {...checks, restored: true, sceneRestored: true}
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
        const bridge = window.inkwellWindow
        require(button("回到上次写作") && button("书签与批注") && button("全书查找") && button("合稿导出"), "writing tools visible")
        bridge.command("addMark")
        await until(() => document.querySelector(".marks-panel textarea"), "private note")
        const note = document.querySelector(".marks-panel textarea")
        note.focus()
        document.execCommand("insertText", false, "这个批注不进正文")
        await until(() => document.querySelector(".marks-panel[data-unsaved=true]"), "unsaved note")
        require(await bridge.prepareClose() === "unsaved", "block exit on unsaved note")
        button("保存书签").click()
        await until(() => !document.querySelector("dialog") && document.querySelector(".ink-mark")?.title.includes("这个批注不进正文"), "mark saved")
        bridge.command("searchBook")
        await until(() => document.querySelector(".book-search-form input"), "full text search")
        const search = document.querySelector(".book-search-form input")
        search.focus()
        search.select()
        document.execCommand("insertText", false, "纸页和潮声")
        await until(() => !document.querySelector(".book-search-form button").disabled, "search ready")
        document.querySelector(".book-search-form button").click()
        await until(() => document.querySelector(".book-search-hit"), "search match")
        document.querySelector(".book-search-hit").click()
        await until(() => !document.querySelector("dialog") && getSelection().toString() === "纸页和潮声", "locate match")
        require(!document.querySelector(".selection-popover"), "passive lookup")
        window.inkwellWindow.command("searchBook")
        await until(() => document.querySelector(".book-search-form input")?.value === "纸页和潮声", "lookup selection retained")
        document.querySelector(".book-search-form button").click()
        await until(() => document.querySelector(".book-search-compare"), "compare result")
        document.querySelector(".book-search-compare").click()
        await until(() => document.querySelector(".reader-text mark")?.innerText === "纸页和潮声", "same sentence in reader")
        require(document.querySelector(".cm-content") === draft, "compare without switching")
        document.querySelector(".reader-text").focus()
        window.inkwellWindow.command("undo")
        await beat()
        require(draft.innerText.includes("纸页和潮声。"), "no edit when reader focused")
        window.inkwellWindow.command("find")
        require(document.activeElement === document.querySelector(".side-reader input[type=search]"), "find in reader")
        button("对照阅读 正文/第二章 无人投递.md").click()
        await until(() => document.querySelector(".side-reader select")?.value === "正文/第二章 无人投递.md" &&
          document.querySelector(".reader-text")?.innerText.trim().length > 0, "compare chapter")
        require(!document.querySelector(".reader-text").isContentEditable && document.querySelector(".cm-content") === draft, "read only alongside same editor")
        button("返回对话").click()
        await until(() => !document.querySelector(".side-reader"), "close comparison")
        bridge.command("exportBook")
        await until(() => button("导出 DOCX") && !button("导出 DOCX").disabled, "export preview")
        button("导出 DOCX").click()
        await until(() => document.querySelector("dialog")?.innerText.includes("已请求保存"), "Word download")
        button("关闭窗口").click()
        await until(() => !document.querySelector("dialog"), "export closed")
        checks.longform = true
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
        const activePath = path => document.querySelector('.file-row[aria-current="page"]')?.title === path
        const secondChapter = "正文/第二章 无人投递.md"
        document.querySelector('.file-row[title="' + secondChapter + '"]').click()
        await until(() => activePath(secondChapter), "visit another chapter")
        button("回到上次写作").click()
        await until(() => activePath("正文/第一章 退潮以前.md") &&
          document.activeElement === document.querySelector(".cm-content"), "return and focus writing")
        const caret = getSelection()
        require(caret.isCollapsed && caret.anchorNode?.textContent?.slice(0, caret.anchorOffset).endsWith("纸页和潮声。"),
          "restored the insertion point")
        await until(() => !document.querySelector(".composer textarea")?.disabled, "chat available on return")
        button("共写一场").click()
        await until(() => button("自己起笔"), "author scene tools")
        require(button("逐段盲选").disabled && button("先选构思").disabled, "no accidental model turns offline")
        const handwrite = async (kind, text) => {
          await until(() => document.querySelector('[aria-label="自写或拼合内容"]'), "direct prose")
          if (kind === "构思") button("构思").click()
          await beat()
          const box = document.querySelector('[aria-label="自写或拼合内容"]')
          box.focus()
          document.execCommand("insertText", false, text)
          const save = kind === "构思" ? "确认构思" : "确认这一段"
          await until(() => button(save) && !button(save).disabled, "Chinese input for "+kind)
          require(await window.inkwellWindow.prepareClose() === "unsaved", "protect unsaved scene input")
          button(save).click()
          await until(() => document.querySelector(".round-panel")?.innerText.includes(text), "saved "+kind)
        }
        button("自己起笔").click()
        await handwrite("构思", "推迟相认。")
        button("自己写一段").click()
        await handwrite("正文", "邮局的挂钟快了两分钟。")
        button("拼成试读稿").click()
        await until(() => document.querySelector('[aria-label="场景试读稿"]')?.value === "邮局的挂钟快了两分钟。", "assemble prose only")
        button("过，确认整场").click()
        await until(() => button("接着写下一场"), "confirmed scene")
        require(!document.querySelector(".cm-content").innerText.includes("挂钟快了"), "approval never applies automatically")
        button("对话").click()
        await until(() => document.querySelector(".composer textarea"), "author desk returned")
        checks.authorScene = true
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

import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Book } from "../server/files.ts"
import { checkManuscript } from "../server/manuscript-check.ts"
import { strFromU8, unzipSync } from "fflate"
import { chapterFiles, manuscriptFilename, manuscriptString, manuscriptText, parseChapter, plainLine } from "../shared/manuscript.ts"
import { manuscriptDocx } from "../shared/manuscript-docx.ts"
import { maxChars } from "../shared/types.ts"

test("final manuscript check accepts only distinct eligible chapters at the requested version", t => {
  const home = mkdtempSync(join(tmpdir(), "inkwell-export-"))
  t.after(() => rmSync(home, { recursive: true }))
  const root = join(home, "book")
  mkdirSync(join(root, "正文"), { recursive: true })
  const files = ["正文/第1章.md", "正文/第2章.md", "写作笔记.md"]
  for (const path of files) writeFileSync(join(root, path), "海风吹来。")
  const book = new Book(root, home)
  const [first, second, note] = files.map(path => ({ path, hash: book.read(path).hash }))
  assert.deepEqual(checkManuscript(book, [second, first]), { valid: true })
  for (const bad of [[], [first, first], [note], [{ ...first, path: "../第1章.md" }], [{ ...first, text: "多余内容" }]]) {
    assert.throws(() => checkManuscript(book, bad))
  }
  writeFileSync(join(root, first.path), "海风停了。")
  assert.deepEqual(checkManuscript(book, [second, first]), { valid: false, changed: first.path })
  assert.deepEqual(checkManuscript(book, [second]), { valid: true })
})

test("novel exports only offer chapter locations and never bulk-select ambiguous files", () => {
  const files = [
    "正文/第一章 风声.md", "正文/未命名.md", "第二章.markdown", "章节/003 雨停.md", "正文/第一章 风声.md",
    "资料/第一章.md", "写作包/第一集.md", "审稿/历史版本/第一章.md", "分集大纲/第001集.md",
    "人物/第一章.md", "导入原件/第二章.md", "参考资料/正文/第四章.md", "另一部书/第一章.md",
    "第一章大纲.md", "正文/人物小传.md", "正文/第二章 共写草稿.md", "正文/改稿建议.md", "正文/第一章 副本.md",
    "正文/.旧稿.md", "正文/_第一章.md", "正文/../第一章.md", "正文/第1章.txt", "正文/第一章\\稿.md",
    "正文/第1章-API_Key.md", "正文/credentials.md", "正文/写作笔记.md", "正文/第二章-审阅.md",
    ".fiction-cowrite/正文/第三章.md", ".inkwell/第一章.md", "历史/第一章.md", "随手记.md"
  ]
  assert.deepEqual(chapterFiles({ files, studio: false }), [
    { path: files[0], selected: true }, { path: files[1], selected: false },
    { path: files[2], selected: true }, { path: files[3], selected: true },
    { path: "正文/第一章 副本.md", selected: false }
  ])
})

test("ordinary title words are not metadata; ambiguous chapters and duplicate files require explicit selection", () => {
  const novels = ["正文/第三章 小人物.md", "正文/第四章 失踪记录.md", "第七章 密码的秘密.md", "正文/第8章 记忆深处.md"]
  const manual = ["正文/第002章 密码.md", "正文/第六章 修改意见.md", "正文/第五章 备注.md", "第2章-未采用.md",
    "第一章 (1).md", "正文/第一章（2）.md", "正文/第二章 修订稿.md", "第一章-人物.md", "第三章 副本 2.md"]
  const hidden = ["正文/第一章-API Key.md", "正文/第二章-备份.md", "正文/第二章-人物小传.md",
    "正文/第八章_共写草稿.md", "正文/第三章-历史版本.md", "正文/密码.md", "正文/第三章-credentials.md"]
  const result = chapterFiles({ files: [...novels, ...manual, ...hidden], studio: false })
  assert.deepEqual(result.filter(f => f.selected).map(f => f.path), novels)
  assert.deepEqual(result.filter(f => !f.selected).map(f => f.path), manual)
})

test("workbench exports match only the episode paths with server-side receipt removal", () => {
  const files = ["正文/第001集.md", "正文/第002集.md", "第003集.md", "正文/第004集_分场.md", "正文/第005集.markdown",
    "正文/第006集.MD", "正文/第一章.md", "正文/备份/第001集.md", "写作包/第001集.md", "全剧阅读本.md", "审稿/第001集.md"]
  assert.deepEqual(chapterFiles({ files, studio: true }).map(f => f.path), files.slice(0, 2))
  for (const marker of ["【本集读取回执】", "【回执结束】", "【校验:TXT001-r4】"]) {
    assert.throws(() => parseChapter(files[0], marker + "\n1-1 夜 外\n△雨停。"), /回执/)
  }
})

test("prefer the live manuscript, refuse conflicts and accept a completed autosave of the same text", () => {
  const disk = { path: "正文/第一章.md", text: "雨停。", hash: "old", readOnly: false }
  const live = { disk, text: "雨未停。", conflict: false, error: "", reviews: ["落选的建议"], draft: "试读稿" }
  assert.equal(manuscriptText(disk), disk.text)
  const desk = { file: live, applying: false }
  assert.equal(manuscriptText(disk, [desk]), live.text)
  assert.equal(manuscriptText({ ...disk, text: live.text, hash: "saved" }, [desk]), live.text)
  assert.throws(() => manuscriptText(disk, [{ ...desk, file: { ...live, conflict: true } }]), /冲突/)
  assert.throws(() => manuscriptText({ ...disk, path: "第三章.md" }, [desk]), /冲突/)
  assert.throws(() => manuscriptText({ ...disk, hash: "external", text: "风起。" }, [desk]), /冲突/)
  assert.throws(() => manuscriptText(disk, [{ ...desk, file: { ...live, error: "无法保存" } }]), /保存/)
})

test("a parked editor for the same file cannot be ignored even if the active editor agrees with the disk", () => {
  const disk = { path: "正文/第一章.md", text: "雨停。", hash: "original", readOnly: false }
  const file = { disk, text: disk.text, conflict: false, error: "" }
  const active = { file, applying: false }
  const parked = (changes: Partial<typeof file>) => ({ file: { ...file, ...changes }, applying: false })
  assert.equal(manuscriptText(disk, [active, parked({})]), disk.text)
  assert.throws(() => manuscriptText(disk, [active, parked({ conflict: true })]), /冲突/)
  assert.throws(() => manuscriptText(disk, [active, parked({ error: "保存失败" })]), /保存/)
  assert.throws(() => manuscriptText(disk, [active, parked({ text: "雨未停。" })]), /不一致/)
  assert.throws(() => manuscriptText(disk, [{ file, applying: true }, active]), /修改正文/)
})

test("a chapter's own title appears once; count Han in the body and preserve paragraphs", () => {
  const second = parseChapter("正文/第二章 海边.md", "\uFEFF\r\n# 第二章　海边\r\n\r\n  **远处**。\r\n\r\n## 夜\r\n\t风 *a*。")
  const first = parseChapter("正文/第一章.md", "第一章\n\n山上。")
  assert.equal(second.count, 4)
  assert.equal(first.count, 2)
  assert.equal(manuscriptString("  合集  ", [second, first], "md"),
    "# 合集\n\n## 第二章　海边\n\n  **远处**。\n\n### 夜\n\t风 *a*。\n\n## 第一章\n\n山上。\n")
  assert.equal(manuscriptString("合集", [first, second], "txt"),
    "合集\n\n第一章\n\n山上。\n\n第二章　海边\n\n  远处。\n\n夜\n\t风 a。\n")
  assert.equal(parseChapter("正文/第三章.md", "## 小节\n\n正文。").body, "## 小节\n\n正文。")
  assert.equal(parseChapter("正文/第三章.md", "第三章从海上开始。\n正文。").body, "第三章从海上开始。\n正文。")
  assert.equal(parseChapter("正文/第三章.md", "# 新标题\n正文。").heading, "新标题")
  assert.equal(parseChapter("正文/第三章.md", "正文").body, "正文")
  assert.equal(parseChapter("正文/第003章.md", "第三章　夜色\n正文。").body, "正文。")
  assert.equal(manuscriptString("书", [parseChapter("第一章.md", "**加粗***斜体*，<mark>**重点**</mark>。")], "txt"),
    "书\n\n第一章\n\n加粗斜体，重点。\n")
})

test("title-only and oversized chapters must not be silently omitted", () => {
  for (const text of ["", "   \n", "# 第一章\n \n", "第一章\r\n"]) {
    assert.throws(() => parseChapter("正文/第一章.md", text), /正文为空/)
  }
  assert.throws(() => parseChapter("第一章.md", "春".repeat(maxChars + 1)), /拆分/)
})

test("plain text and Word preserve arithmetic and list markers while rendering nested inline formats", () => {
  const lines = ["2 * 3 * 4 = 24", "2*3*4=24", "* **粗体**", "<u><mark>重点</mark></u>", "**外层 *内层* 尾**",
    "***", "<mark>高亮<u>下划线</u></mark>", "<u>没有结束", "\\*保留\\*"]
  const expected = ["2 * 3 * 4 = 24", "2*3*4=24", "* 粗体", "重点", "外层 内层 尾", "***", "高亮下划线", "<u>没有结束", "\\*保留\\*"]
  assert.deepEqual(lines.map(plainLine), expected)
  const input = [parseChapter("第一章.md", lines.join("\n"))]
  assert.equal(manuscriptString("试稿", input, "txt"), "试稿\n\n第一章\n\n" + expected.join("\n") + "\n")
  assert.equal(manuscriptString("试稿", input, "md"), "# 试稿\n\n## 第一章\n\n" + lines.join("\n") + "\n")
  const body = strFromU8(unzipSync(manuscriptDocx("试稿", input))["word/document.xml"])
  const paragraphs = [...body.matchAll(/<w:p>(.*?)<\/w:p>/g)].slice(2).map(([, p]) =>
    p.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">"))
  assert.deepEqual(paragraphs, expected)
  assert.match(body, /<w:highlight w:val="yellow"\/><w:u w:val="single"\/><\/w:rPr><w:t xml:space="preserve">重点/)
  assert.match(body, /<w:b\/><w:i\/><\/w:rPr><w:t xml:space="preserve">内层/)
})

test("DOCX has only local relationships, escaped text, styles, page numbers and ordered chapter breaks", () => {
  const second = parseChapter("正文/第二章.md", "# 第二章\n\n  一\t二 <&>\"'。\u0000\u0007\uD800\uFFFE🌙\n\n**加粗***斜体*\n\n<u>下划线</u>、<mark>重点</mark>、~~删除~~。\n\n## 幕间\n</w:t><w:instrText>文字")
  const first = parseChapter("正文/第001集.md", "1-1 日 外 平原\n人物：甲\n△一棵树。\n甲：好。")
  const files = unzipSync(manuscriptDocx("雾 & <水>", [second, first]))
  const xml = (key: string) => strFromU8(files[key])
  assert.match(xml("[Content_Types].xml"), /wordprocessingml\.document\.main\+xml/)
  assert.match(xml("_rels/.rels"), /Target="word\/document\.xml"/)
  assert.match(xml("word/_rels/document.xml.rels"), /Target="footer\.xml"/)
  assert.match(xml("word/footer.xml"), /w:instr="PAGE"/)
  assert.match(xml("word/styles.xml"), /w:eastAsia="宋体"/)
  for (const part of Object.keys(files)) assert.doesNotMatch(xml(part), /TargetMode="External"|macroEnabled|<!ENTITY|<!DOCTYPE/)
  const body = xml("word/document.xml")
  assert.match(body, /雾 &amp; &lt;水&gt;/)
  assert.match(body, /xml:space="preserve">  一<\/w:t><w:tab\/><w:t xml:space="preserve">二 &lt;&amp;&gt;&quot;&apos;。����🌙/)
  assert.doesNotMatch(body, /<w:instrText>|[\u0000\u0007\uFFFE]/)
  assert.match(body, /&lt;\/w:t&gt;&lt;w:instrText&gt;文字/)
  assert.equal(body.match(/第二章/g)?.length, 1)
  assert.equal(body.match(/w:val="Heading1"/g)?.length, 2)
  assert.equal(body.match(/<w:pageBreakBefore\/>/g)?.length, 1)
  assert.ok(body.indexOf("第二章") < body.indexOf("pageBreakBefore") && body.indexOf("pageBreakBefore") < body.indexOf("第001集"))
  assert.match(body, /w:val="Heading2"/)
  assert.match(body, /<w:u w:val="single"\/>/)
  assert.match(body, /<w:highlight w:val="yellow"\/>/)
  assert.match(body, /<w:strike\/>/)
  assert.match(body, /<w:b\/><\/w:rPr><w:t xml:space="preserve">加粗/)
  assert.match(body, /<w:i\/><\/w:rPr><w:t xml:space="preserve">斜体/)
  const script = body.slice(body.indexOf("第001集"))
  assert.match(script, /<w:keepNext\/>.*1-1 日 外 平原.*人物：甲.*△一棵树。.*甲：好。/)
  assert.doesNotMatch(script, /firstLineChars/)
})

test("filenames are safe, bounded and distinct from the original Markdown", () => {
  assert.equal(manuscriptFilename("雾港/校样", "docx"), "雾港_校样-合稿.docx")
  assert.equal(manuscriptFilename("..", "md"), "作品-合稿.md")
  assert.doesNotMatch(manuscriptFilename("../a:b?*<c>\\d|\u202E", "txt"), /[\/\\:*?"<>|\u202E]/)
  assert.ok(Buffer.byteLength(manuscriptFilename("🚢".repeat(100), "docx")) <= 255)
})

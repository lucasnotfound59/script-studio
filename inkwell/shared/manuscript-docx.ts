import { strToU8, zipSync } from "fflate"
import { inlineText, type Chapter, type Mark } from "./manuscript.ts"

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const relationships = "http://schemas.openxmlformats.org/package/2006/relationships"
const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml"
export const docxMime = mime + ".document"
const contentTypes = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  ["document", "styles", "footer"].map(part => '<Override PartName="/word/' + part + '.xml" ContentType="' +
    mime + "." + (part === "document" ? "document.main" : part) + '+xml"/>').join("") + "</Types>"

function rels(parts: [string, string][]) {
  return '<Relationships xmlns="' + relationships + '">' +
    parts.map(([kind, target], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + office + "/" + kind +
      '" Target="' + target + '"/>').join("") + "</Relationships>"
}

const styles = '<w:styles xmlns:w="' + word + '">' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
  '<w:pPr><w:widowControl/><w:spacing w:after="100" w:line="360" w:lineRule="auto"/></w:pPr>' +
  '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
  '<w:sz w:val="24"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:style>' +
  [44, 32, 28, 26, 24, 24, 24].map((size, level) =>
    '<w:style w:type="paragraph" w:styleId="' + (level ? "Heading" + level : "Title") +
    '"><w:name w:val="' + (level ? "heading " + level : "Title") + '"/><w:basedOn w:val="Normal"/>' +
    '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/>' +
    '<w:spacing w:before="240" w:after="280"/>' + (level < 2 ? '<w:jc w:val="center"/>' : "") +
    (level ? '<w:outlineLvl w:val="' + (level - 1) + '"/>' : "") +
    '</w:pPr><w:rPr><w:b/><w:sz w:val="' + size + '"/></w:rPr></w:style>').join("") + "</w:styles>"

const footer = '<w:ftr xmlns:w="' + word + '"><w:p><w:pPr><w:jc w:val="center"/></w:pPr>' +
  '<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>'
const section = '<w:sectPr><w:footerReference w:type="default" r:id="rId2"/>' +
  '<w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
  '</w:sectPr>'

const marks: Record<Mark, string> = {
  bold: "<w:b/>", italic: "<w:i/>", strike: "<w:strike/>",
  highlight: '<w:highlight w:val="yellow"/>', underline: '<w:u w:val="single"/>'
}

function run(text: string, styles: Mark[] = []) {
  const value = text.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "\ufffd")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;")
    .replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">')
  const props = styles.length ? Object.entries(marks).filter(([style]) => styles.includes(style as Mark)).map(([, tag]) => tag).join("") : ""
  return "<w:r>" + (props ? "<w:rPr>" + props + "</w:rPr>" : "") +
    '<w:t xml:space="preserve">' + value + "</w:t></w:r>"
}

function heading(label: string, level: number, page = false) {
  return '<w:p><w:pPr><w:pStyle w:val="' + (level ? "Heading" + level : "Title") + '"/>' +
    (page ? "<w:pageBreakBefore/>" : "") + "</w:pPr>" +
    (level ? inlineText(label, run) : run(label)) + "</w:p>"
}

function paragraph(line: string, script: boolean) {
  const subheading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line)
  if (subheading) return heading(subheading[2], Math.max(2, subheading[1].length))
  const scene = script && /^\d+-\d+\s/.test(line)
  const indent = !script && !/^(?:\s|>|[-+*] |\d+\. |---$)/.test(line)
  const props = scene ? "<w:pPr><w:keepNext/></w:pPr>" : indent ? '<w:pPr><w:ind w:firstLineChars="200"/></w:pPr>' : ""
  return "<w:p>" + props + inlineText(line, run, scene ? ["bold"] : []) + "</w:p>"
}

export function manuscriptDocx(name: string, chapters: Chapter[]) {
  // Keep document.xml within the existing DOCX reader's budget. Bound the
  // expanded markup too, before building a very large string for tiny lines.
  const parts = ['<w:document xmlns:w="' + word + '" xmlns:r="' + office + '"><w:body>', heading(name.trim(), 0)]
  let length = 0
  function check(size: number) {
    if (size > 16_000_000) throw new Error("Word 文档过长，请减少篇章分批导出，或选择 Markdown、纯文本。")
  }
  for (const [index, chapter] of chapters.entries()) {
    parts.push(heading(chapter.heading, 1, index > 0))
    let blank = false
    for (const line of chapter.body.split("\n")) {
      // A single empty Markdown line already corresponds to paragraph spacing.
      if (!line.trim() && !blank) { blank = true; continue }
      blank = !line.trim()
      const part = blank ? "<w:p/>" : paragraph(line, chapter.script)
      check(length += part.length)
      parts.push(part)
    }
  }
  parts.push(section, "</w:body></w:document>")
  const document = strToU8(xml + parts.join(""))
  check(document.length)
  return zipSync({
    "[Content_Types].xml": strToU8(xml + contentTypes),
    "_rels/.rels": strToU8(xml + rels([["officeDocument", "word/document.xml"]])),
    "word/document.xml": document,
    "word/_rels/document.xml.rels": strToU8(xml + rels([["styles", "styles.xml"], ["footer", "footer.xml"]])),
    "word/styles.xml": strToU8(xml + styles),
    "word/footer.xml": strToU8(xml + footer)
  })
}

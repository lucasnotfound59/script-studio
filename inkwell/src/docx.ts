import { unzipSync } from "fflate"

export async function docxText(file: File) {
  if (file.size > 32_000_000 || !/\.docx$/i.test(file.name)) throw new Error("请选择 32 MB 以内的 DOCX 文档。")
  const buffer = new Uint8Array(await file.arrayBuffer())
  const xml = unzipSync(buffer, { filter: entry => {
    if (entry.name !== "word/document.xml") return false
    if (entry.originalSize > 16_000_000) throw new Error("文档正文过长，请分章导入。")
    return true
  } })["word/document.xml"]
  if (!xml) throw new Error("没有找到 DOCX 正文。请检查是否加密。")
  const source = new TextDecoder().decode(xml)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("无法导入含外部实体的文件。")
  const doc = new DOMParser().parseFromString(source, "application/xml")
  const body = doc.getElementsByTagNameNS("*", "body")[0]
  if (!body || doc.querySelector("parsererror")) throw new Error("DOCX 结构不完整。")
  const ns = body.namespaceURI
  const paragraphs = Array.from(body.getElementsByTagNameNS(ns, "p")).map(p => {
    const style = p.getElementsByTagNameNS(ns, "pStyle")[0]?.getAttributeNS(ns, "val")
    const level = style?.match(/^(?:heading|标题)\s*([1-6])$/i)?.[1]
    let text = level ? "#".repeat(Number(level)) + " " : ""
    for (const node of p.getElementsByTagNameNS(ns, "*")) {
      if (node.localName === "t") text += node.textContent
      if (node.localName === "tab") text += "\t"
      if (node.localName === "br" || node.localName === "cr") text += "\n"
    }
    return text
  })
  const result = paragraphs.join("\n\n")
  if (!result.trim()) throw new Error("文档里没有可导入的文字。")
  return result + "\n"
}

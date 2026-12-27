import { defaultChoiceCount, type Answer, type ChatEntry, type RequestBody } from "./types.ts"

// Recognise explicit option counts, never bare numbers such as chapter or word counts.
export function optionCount({ prompt = "", choiceCount = defaultChoiceCount }: Partial<Pick<RequestBody, "prompt" | "choiceCount">>) {
  // Ignore dialogue and quoted source material, including quoted prior prompts.
  const request = prompt.replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|《[^》]*》|"[^"]*"/g, "…")
  const specified = /(?:[想需]?要|只需|给[我出]?|提供|生成|列出|来|改写成?|写[成出]?|改成|只留)\s*([1-5一二两三四五])\s*(?:版|[种个套份条]\s*(?:(?:不同|具体)的?)?(?:写法|改法|替换|方案|版本|建议|方向|思路|选项|意见|选择|备选))/g
  const negated = /(?:不|不是|不用|不必|无需|别)要?(?:只|再)?\s*$/
  let count: number = choiceCount
  for (const match of request.matchAll(specified)) {
    if (negated.test(request.slice(0, match.index))) continue
    count = Number(match[1]) || "一二三四五".indexOf(match[1].replace("两", "二")) + 1
  }
  return count
}

/** Preserve numbered directions in discussion history without promoting them to facts. */
export function discussionText({ reply, ideas }: Pick<Answer, "reply" | "ideas">) {
  if (!ideas?.length) return reply
  const options = ideas.map((idea, i) => (i + 1) + ". " + idea.title + "\n" + idea.detail)
  return [reply, "以下是讨论中的候选方向，尚未确认。", ...options].join("\n\n")
}

/** Transfer files remain read-only transcripts, never replayable operations. */
export function transcript(entry: ChatEntry) {
  const parts = [discussionText(entry)]
  for (const review of entry.reviews) {
    parts.push("原文\n" + review.original)
    const versions = review.variants ?? [{ title: review.title, text: review.replacement, reason: review.reason }]
    for (const [i, v] of versions.entries()) {
      const used = review.state === "accepted" && v.text === review.replacement
      const heading = [versions.length > 1 ? "写法 " + (i + 1) : "建议", v.title, used && "已采纳"]
        .filter(Boolean).join(" · ")
      parts.push([heading, v.text || "（删除这段文字）", v.reason].filter(Boolean).join("\n"))
    }
  }
  return parts.join("\n\n")
}

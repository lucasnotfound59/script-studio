"""Explicit approvals, immutable preimages and interrupted operation recovery."""
from __future__ import annotations

from datetime import date
import json
import re
from uuid import uuid4

from studio_core.fmt import script_body
from studio_core.mdtools import sha12_text
from studio_core.pack import history_info
from studio_core.receipt import receipt_info, _block

from checks import archived, review_ready
from common import CODES, digest, files, require, versioned
from recap import change


def archive_plan(project, n, selected):
    report = review_ready(project, n)
    ep = files(n)
    draft = project._read(ep["text"])
    review = project._read(ep["review"])
    body = script_body(draft).strip("\n")
    options = exception_choices(project, n, report)
    require(selected == options, "请逐条确认当前版本的文风例外，或先改稿")
    require(not re.search(r"^- 编剧(?:接受硬规则例外|已验收)", review, re.M), "请先核对审稿记录中的旧验收信息")
    if options:
        review = review.replace("## 留给编剧决定的问题\n",
                                "## 留给编剧决定的问题\n" + "\n".join(options) + "\n", 1)
    block = _block(draft)
    require(block, "缺少本集读取回执")
    rev = CODES.match(draft)
    require(rev and rev[1] == f"TXT{n:03d}", "正文修订号无效")
    clean = versioned(draft, rev[1], body + "\n")
    mark = (f"正在归档：{rev[1]}-r{rev[2]} → {rev[1]}-r{int(rev[2])+1}\n"
            f"- 编剧已验收（{date.today().isoformat()}）\n")
    copied = review.replace("## 编剧验收", "## 编剧验收\n" + mark, 1).rstrip()
    copied += "\n\n## 读取回执\n【本集读取回执】\n" + block + "\n【回执结束】\n"
    # The official sealer sees the exact target bytes before the active draft
    # is touched. It also preserves the actual pack and signed scene sheet.
    project.projection.update({ep["text"]: clean, ep["review"]: copied})
    try:
        stamp = receipt_info(project, n, archive=True)
        sealed = copied.replace(mark, mark.replace("正在归档", "归档自检完成") + stamp + "\n", 1)
        project.projection[ep["review"]] = sealed
        archived(project, n)
    finally:
        project.projection.clear()
    return [change(ep["review"], project._read(ep["review"]), copied),
            change(ep["text"], draft, clean), change(ep["review"], copied, sealed)]


def exception_choices(project, n, report):
    if not report.violations:
        return []
    ep = files(n)
    body = script_body(project._read(ep["text"])).strip("\n")
    scope = f"正文 {digest(body)[:12]}，写作包 {digest(project._read(ep['pack']))}"
    rules = f"规范 {sha12_text(project._read('文风/规范.md'))}，格式 {sha12_text(project._read('文风/格式.md'))}"
    return [f"- 编剧接受硬规则例外：{scope}；{rules}；第{i}项 {text}"
            for i, text in enumerate(report.violations, 1)]


def record(project, task, kind, writes, n, basis="", cutoff=0):
    """The log contains full originals and targets. Progress keeps a digest of this exact plan."""
    rel = f"审稿/操作记录/{task.id}_{uuid4().hex}.md"
    data = {"kind": kind, "task": task.id, "episode": n, "writes": writes, "basis": basis, "cutoff": cutoff,
            "draft": "" if kind == "复查" else digest(project.optional(files(n)["text"]) or "")}
    content = f"# {task.id} {kind}\n\n" + json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    project.write(rel, content, None)
    return rel, digest(content)


def replay(project, task, n, rel, checksum):
    require(re.fullmatch(r"审稿/操作记录/[0-9改审-]+_[a-f0-9]{32}\.md", rel), "操作记录路径不合法")
    raw = project._read(rel)
    require(digest(raw) == checksum, "原操作记录已改变，暂不继续写入")
    data = json.loads(raw.split("\n", 2)[2])
    require(data["episode"] == n and data["task"] == task.id, "操作记录不属于当前任务")
    ep = files(n)
    kind = data["kind"]
    allowed = {ep["review"], ep["text"]} if kind == "归档" else {
        ep["summary"], "前情/全剧前情.md", "设定/秘密.md", "伏笔.md",
        *["人物/" + p.name for p in project.character_files()]
    }
    require(kind in ("归档", "更新前情", "复查"), "操作类型无效")
    if kind == "更新前情":
        archived(project, n)
        require(digest(project._read(ep["text"])) == data["draft"], "验收正文已经变化，请返回审稿核对")
    writes = data["writes"]
    for index, item in enumerate(writes):
        path = item["path"]
        require(path in allowed, "操作记录包含未授权文件")
        if path == "前情/全剧前情.md":
            require(history_info(project, data["cutoff"]) == data["basis"], "摘要依据已经失效，未覆盖前情")
        current = project.optional(path)
        if any(later["path"] == path and later["after"] == current for later in writes[index+1:]):
            continue
        project.write(path, item["after"], item["before"])
    for path in {item["path"] for item in writes}:
        target = next(item["after"] for item in reversed(writes) if item["path"] == path)
        require(project._read(path) == target, f"「{path}」未完成写入，请核实")
    if kind != "复查":
        archived(project, n)
    return kind

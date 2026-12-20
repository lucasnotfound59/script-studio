"""Rebuild a historical checkpoint strictly from a consecutive set of approved summaries."""
from __future__ import annotations

import re
from studio_core import queue
from studio_core.pack import history_info
from common import digest, episode, files, fingerprint, require, step_of, versioned


def read_basis(project, task):
    n = episode(task.id)
    require(n > 1 and step_of(task) in ("回改", "拼包", "更新前情"), "只能在拼包、回改或更新前情时整理前情")
    k = n - 1
    tasks = queue.load_queue(project)
    for i in range(1, k+1):
        rows = [t for t in tasks if t.id in (f"2-{i}", f"2-{i}审")]
        require(rows and all(t.status == "已完成" for t in rows), f"第{i}集尚未完成验收或仍须复查，请先处理")
    basis = history_info(project, k)
    docs = [{"path": files(i)["summary"], "text": project._read(files(i)["summary"])} for i in range(1, k+1)]
    require(basis == history_info(project, k), "核读中摘要已变，请重新打开")
    historical = project.ep_path("history", k).relative_to(project.root).as_posix()
    old = project.optional(historical)
    current = project._read("前情/全剧前情.md")
    cutoff = re.match(r"^【校验:PREV-r\d+】\n截至集：(\d+)\n", current)
    require(cutoff, "请核实全剧前情的截至集")
    update_current = int(cutoff[1]) == k
    return {"basis": basis, "docs": docs, "cutoff": k, "mirror": update_current, "path": historical,
            "ticket": fingerprint([basis, task.id, old, current])}


def rebuild(project, task, request):
    data = read_basis(project, task)
    require(request.get("ticket") == data["ticket"], "摘要或历史文件已经变化，未写入，须重新核读")
    text = request.get("text", "").strip()
    require(text and len(text) <= 5000 and not re.search(r"^(?:截至集|摘要依据)[：:]|^【校验:", text, re.M),
            "请仅填写 1 至 5000 字压缩正文，校验信息由工作台维护")
    k, basis = data["cutoff"], data["basis"]
    body = f"截至集：{k}\n{basis}\n{text}\n"
    paths = [(data["path"], f"HIST{k:03d}")]
    if data["mirror"]:
        paths.append(("前情/全剧前情.md", "PREV"))
    for path, code in paths:
        prior = project.optional(path)
        if prior:
            project.ensure(f"审稿/历史版本/{code}_{digest(prior)[:12]}.md", prior)
        require(basis == history_info(project, k), "写入前摘要已变，请重新核对")
        project.write(path, versioned(prior, code, body), prior)

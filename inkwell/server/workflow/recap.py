"""Create reviewable, replayable patches from a script editor's synopsis and actual events."""
from __future__ import annotations

import re
from studio_core.mdtools import StudioError, body_chars, _split_row, split_names
from studio_core.pack import history_info
from studio_core.project import _sections
from checks import archived
from common import CODES, files, require, versioned

FIELDS = ["剧情摘要", "状态变化", "伏笔变动", "秘密变动"]


def draft_for(project, n, recheck=False):
    old = project.optional(files(n)["summary"]) if recheck else None
    if old:
        return old.partition("\n")[2] + "\n## 压缩前情\n\n"
    return (f"# 第{n:03d}集摘要\n\n## 剧情摘要\n\n\n## 状态变化\n无\n\n"
            "## 伏笔变动\n无\n\n## 秘密变动\n无\n\n## 压缩前情\n\n")


def change(path, before, after):
    return {"path": path, "before": before, "after": after}


def rows(section):
    for line in section.splitlines():
        text = line.strip().removeprefix("- ").strip()
        if text not in ("", "无", "—", "无。"):
            yield text


def events_table(project, n, rel, events):
    """Preserve planned columns. Only update actually confirmed events."""
    secret = rel == "设定/秘密.md"
    if secret:
        project.secrets()
    else:
        project.foreshadows()
    extra = ["实际知情（自第几集）", "实际揭晓集"] if secret else ["实际埋设集", "实际回收集"]
    before = project._read(rel)
    lines = before.split("\n")
    remaining = set(events)
    in_table = False
    for i, line in enumerate(lines):
        if not line.lstrip().startswith("|"):
            in_table = False
            continue
        cells = _split_row(line)
        if cells[:1] == ["编号"]:
            in_table = True
            if len(cells) == 5:
                lines[i] = "| " + " | ".join(cells + extra) + " |"
            continue
        if not in_table:
            continue
        if all(re.fullmatch(r":?-+:?", c) for c in cells):
            if len(cells) == 5:
                lines[i] = "|---" * 7 + "|"
            continue
        require(len(cells) in (5, 7), f"{rel} 的表格列数有误")
        old_format = len(cells) == 5
        if old_format:
            cells += ["—", "—"]
        key = cells[0]
        if key in events:
            remaining.discard(key)
            for event in events[key]:
                if secret and event != "公开揭晓":
                    names = split_names(cells[5]) if cells[5] != "无" else []
                    known = {}
                    for entry in names:
                        match = re.fullmatch(r"([^()（）]+)[(（](\d+)[)）]", entry)
                        require(match and match[1] not in known, f"请核对 {key} 原有的实际知情记录")
                        known[match[1]] = int(match[2])
                    known[event] = min(n, known.get(event, n))
                    cells[5] = "、".join(f"{person}({ep})" for person, ep in known.items())
                else:
                    index = 5 if event == "埋下" else 6
                    require(cells[index] in ("", "—", str(n)), f"{key} 的实际集号已有不同记录，请先核实")
                    cells[index] = str(n)
                    if not secret:
                        require(cells[6] == "—" or (cells[5].isdecimal() and int(cells[6]) >= int(cells[5])),
                                f"{key} 回收前须有已核实的实际埋设集")
                        cells[4] = "已回收" if cells[6] != "—" else "已埋"
        if key in events or old_format:
            lines[i] = "| " + " | ".join(cells) + " |"
    require(not remaining, f"「{rel}」找不到编号：" + "、".join(sorted(remaining)))
    body = "\n".join(lines[1:])
    return change(rel, before, versioned(before, "SECRETS" if secret else "FORESHADOW", body))


def proposals(project, n, recheck=False, rework=False):
    ep = files(n)
    if not recheck:
        archived(project, n)
    draft = project._read(ep["recap"])
    parts = _sections(draft, project.path(ep["recap"]), FIELDS)
    require(set(parts).issubset(set(FIELDS + ["压缩前情"])), "请保留四节摘要和可选的「压缩前情」")
    require(all(parts[name] for name in FIELDS), "请补全摘要的四节，没有变化的节填「无」")
    require(not re.search(r"^（.*）\s*$", draft, re.M), "请先移除摘要模板说明")
    body = f"# 第{n:03d}集摘要\n\n" + "\n\n".join("## " + label + "\n" + parts[label] for label in FIELDS) + "\n"
    summary = versioned(project.optional(ep["summary"]), f"SUM{n:03d}", body)
    require(body_chars(summary) <= 800, "本集摘要请精简至 800 字以内")
    updates = [change(ep["summary"], project.optional(ep["summary"]), summary)]
    aggregate = "前情/全剧前情.md"
    old = project._read(aggregate)
    cutoff = re.match(r"^【校验:PREV-r\d+】\n截至集：(\d+)\n", old)
    require(cutoff, "请核实全剧前情中的截至集")
    k = int(cutoff[1])
    require(k >= n-1 and (k <= n or recheck or rework), f"全剧前情已到第 {k} 集，请核实与本次第 {n} 集的衔接")
    if k == n-1 and k:
        require(old.split("\n")[2] == history_info(project, k), "旧前情依据变动，请先用已验收摘要重编前情")
    project.projection[ep["summary"]] = summary
    try:
        basis = history_info(project, max(n, k))
        combined = parts.get("压缩前情", "").strip()
        if not combined or combined in ("无", "—"):
            if n == 1 and not k:
                combined = body.strip()
            elif k == n - 1 and n % 10:
                combined = old.split("\n", 3)[-1].rstrip() + "\n\n" + body.strip()
            else:
                all_summaries = [project._read(files(t)["summary"]).partition("\n")[2].strip() for t in range(1, max(n, k)+1)]
                combined = "\n\n".join(all_summaries)
                if n % 10 == 0 and not recheck:
                    raise StudioError("每 10 集须压缩一次，请在草案的「压缩前情」中填写完整前情")
        require(len(combined) <= 5000, "合并后超过 5000 字，请在「压缩前情」里填写精简后的完整前情")
        require(not re.search(r"^(?:截至集|摘要依据)[：:]", combined, re.M), "压缩前情只填内容，截止集和摘要依据会自动添加")
        new = versioned(old, "PREV", f"截至集：{max(n,k)}\n{basis}\n{combined}\n")
    finally:
        project.projection.clear()
    updates.append(change(aggregate, old, new))

    changes = {}
    for item in rows(parts["状态变化"]):
        match = re.fullmatch(r"([^：:\n]+)[：:](.+)", item)
        require(match, "状态变化每行请写「- 人物名：变化」")
        person, fact = match[1].strip(), match[2].strip()
        require(fact and person and "/" not in person and not person.startswith((".", "_")), "请填写有效的人物名和状态")
        project.character(person)
        changes.setdefault(person, []).append(fact)
    for person, entries in changes.items():
        rel = "人物/" + person + ".md"
        prev = project._read(rel)
        require(list(_sections(prev))[-1] == "状态日志", f"「{person}」的状态日志须在文末")
        marker = CODES.match(prev)
        require(marker, f"「{person}」缺少修订号")
        value = prev[marker.end():]
        for fact in entries:
            line = f"- 第{n}集：{fact}"
            if line not in value.splitlines():
                value = value.rstrip() + "\n" + line + "\n"
        updates.append(change(rel, prev, versioned(prev, marker[1], value)))

    foreshadow = {}
    for item in rows(parts["伏笔变动"]):
        match = re.fullmatch(r"(埋下|回收)\s*([A-Za-z0-9_-]+)(?:[：:].*)?", item)
        require(match, "伏笔变动每行请写「- 埋下 F01：内容」或「- 回收 F01」")
        foreshadow.setdefault(match[2], []).append(match[1])
    if foreshadow:
        updates.append(events_table(project, n, "伏笔.md", foreshadow))
    secrets = {}
    for item in rows(parts["秘密变动"]):
        match = re.fullmatch(r"([A-Za-z0-9_-]+)[：:]\s*(?:(.+?)得知|(公开揭晓))", item)
        require(match, "秘密变动每行请写「- S01：人物名得知」或「- S01：公开揭晓」")
        people = split_names(match[2]) if match[2] else ["公开揭晓"]
        if match[2]:
            project.characters(people)
        secrets.setdefault(match[1], []).extend(people)
    if secrets:
        updates.append(events_table(project, n, "设定/秘密.md", secrets))
    return [u for u in updates if u["before"] != u["after"]], basis, max(n, k)

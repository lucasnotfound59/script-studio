"""Stage-specific context boundaries, shared by both model routes and the writing gate."""
from __future__ import annotations

import re

from studio_core.receipt import receipt_info, _block
from studio_core.fmt import script_body
from studio_core.pack import build_pack
from common import STEPS, episode, field, files, fingerprint, require, step_of
from checks import archived

BASE = ["设定/项目配置.md", "设定/世界观与主线.md"]
STYLE = ["文风/规范.md", "文风/格式.md"]
PLOT = ["分集大纲/总览.md", "伏笔.md", "设定/秘密.md"]


def cast_files(project):
    return ["人物/" + path.name for path in project.character_files()]


def summary_files(project):
    return ["前情/" + path.name for path in sorted(project.path("前情").glob("第*_摘要.md"))
            if re.fullmatch(r"第\d{3}集_摘要\.md", path.name)]


def final_file(step):
    return "审稿/终审_" + step + ".md"


def scope(project, task):
    """Return the only sources and the only targets for the active task."""
    step, n = step_of(task), episode(task.id)
    ep = files(n)
    owned, sources = [], []
    if step == "立项":
        owned = BASE + STYLE
        sources = list(owned)
    elif step == "人物":
        owned = cast_files(project)
        sources = BASE + ["设定/秘密.md", "人物/_人物卡模板.md"]
    elif step == "大纲":
        count = int(project.config().get("集数", "0") or "0")
        require(1 <= count <= 999, "请先补全项目配置里的集数")
        owned = PLOT + [files(i)["outline"] for i in range(1, count+1)]
        sources = BASE + PLOT + cast_files(project) + ["分集大纲/_细纲模板.md"]
    elif step in ("拼包", "回改"):
        sources = []
    elif step == "分场":
        owned = [ep["scenes"]]
        sources = [ep["pack"]]
    elif step in ("写作", "审稿"):
        owned = [ep["text"]]
        sources = [ep["pack"], ep["scenes"]]
        if step == "审稿":
            owned.append(ep["review"])
            sources += [ep["text"], ep["review"]]
    elif step in ("更新前情", "复查"):
        owned = [ep["recap"]]
        if step == "更新前情":
            sources = [ep["pack"], ep["text"], ep["review"], "前情/全剧前情.md"]
        else:
            sources = [ep["summary"]] + ([files(n-1)["summary"]] if n > 1 else [])
    elif step in ("主线检查", "伏笔检查", "人物检查"):
        owned = [final_file(step)]
        sources = ["前情/全剧前情.md"] + summary_files(project)
        if step == "伏笔检查":
            sources += ["伏笔.md", "设定/秘密.md"]
        if step == "人物检查":
            sources += cast_files(project)
    return list(dict.fromkeys(owned)), list(dict.fromkeys(sources))


def prepared_key(project, n):
    info = receipt_info(project, n)
    return fingerprint([info, project.prompts("写作"), project.optional("_工具_我的/补充规则.md")])


def ensure_draft(project, task):
    n = episode(task.id)
    ep = files(n)
    step = step_of(task)
    require(step in ("写作", "审稿"), "当前未到写作或审稿步骤")
    actual = prepared_key(project, n)
    key = field(task.note, "核读指纹")
    if step == "写作":
        require(key and key == actual, "请先核读当前写作包和已确认分场，完成三条约束")
    elif key:
        require(key == actual, "核读资料有变，请重新拼包并核读")
    draft = project._read(ep["text"])
    block = _block(draft)
    require(block and block.startswith(receipt_info(project, n) + "\n"), "正文回执与本轮核读不一致，请重新核读")
    return actual


def context(project, task, path):
    step, n = step_of(task), episode(task.id)
    ep = files(n)
    require(step in STEPS, "该步骤正在等待完成，请先处理工作台中的确认事项")
    owned, sources = scope(project, task)
    require(path in owned, "该文件不属于当前步骤。请从剧本工作台打开当前任务的文稿")
    if step in ("写作", "审稿"):
        ensure_draft(project, task)
    if step == "分场":
        require(project._read(ep["pack"]).split("\n", 2)[2:] == build_pack(project, n).text.split("\n", 2)[2:],
                "写作包与当前资料不一致，请先重新拼包")
    if step == "更新前情":
        archived(project, n)
    contents = []
    for rel in sources:
        if rel != path:
            text = project._read(rel)
            if rel == ep["text"]:
                text = script_body(text)
            contents.append({"path": rel, "text": text})
    rules = project.prompts(step)
    if task.id.startswith("改-") and step != "回改":
        rules += "\n" + project.prompts("回改")
    extra = project.optional("_工具_我的/补充规则.md") or ""
    return {
        "task": task.id, "step": step, "target": path, "documents": contents, "prompt": rules,
        "extra": extra, "scope": f"{task.id}-{step}", "allowed": [r for r in sources if r != path],
        "constraints": (_block(project._read(ep["text"])) or "").splitlines()[-1] if step in ("写作", "审稿") else "",
        "name": STEPS[step] + ".md"
    }

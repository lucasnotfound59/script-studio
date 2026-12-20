"""Progress is the original Markdown queue. Do not maintain a parallel task database."""
from __future__ import annotations

from datetime import datetime
import re

from studio_core import queue
from studio_core.changes import accept_changes, check_changes, preview_acceptance
from studio_core.mdtools import StudioError
from studio_core.fmt import script_body
from studio_core.pack import build_pack
from studio_core.receipt import receipt_info
from studio_core.scene_approval import scene_info, confirm_scene
from common import (PHASES, STEPS, amended, digest, episode, field, files, fingerprint,
                    require, step_of, versioned)
from checks import (archived, check_draft, review_ready, review_sheet, scene_rows, validate_characters,
                    validate_config, validate_outline)
from context import context, ensure_draft, final_file, prepared_key, scope
from operations import archive_plan, exception_choices, record, replay
from recap import draft_for, proposals
from history import read_basis, rebuild


def now():
    return "进行中 " + datetime.now().strftime("%Y-%m-%d %H:%M")


def task_running(task):
    return task.status == "待编剧确认" or task.status.startswith("进行中")


def queue_version(project):
    return digest(project._read("进度.md"))


def choose(project, requested=""):
    tasks = queue.load_queue(project)
    active = [task for task in tasks if task_running(task)]
    selected = next((t for t in active if t.id == requested), None) if requested else None
    return tasks, selected or next(iter(active), None)


def model(task):
    return {"id": task.id, "name": task.name, "status": task.status, "step": step_of(task),
            "note": task.note, "episode": episode(task.id), "required": task.prereqs}


def inspect(project, requested=""):
    tasks, active = choose(project, requested)
    next_task = queue.next_task(tasks).task
    info = {"tasks": [model(t) for t in tasks], "version": queue_version(project),
            "hint": project._read("进度.md").split("\n")[0], "next": next_task.id if next_task else "",
            "active": None, "changed": project.changed}
    if active:
        step, n = step_of(active), episode(active.id)
        owned, sources = scope(project, active)
        info["active"] = {
            **model(active), "targets": owned, "sources": sources, "reading": bool(field(active.note, "核读指纹")),
            "pending": field(active.note, "等待操作"), "ticket": field(active.note, "展示指纹"),
            "resume": bool(field(active.note, "待写操作")), "strictWriter": active.name.endswith("写作"),
            "prompt": STEPS.get(step, ""),
        }
        info["active"]["reason"] = field(active.note, "重拼原因") or field(active.note, "复查原因") or field(active.note, "原因")
        if step == "待完成":
            info["active"]["targets"] = [files(n)["summary"], "前情/全剧前情.md"]
    return info


def replace_note(project, task, step, status=None, **values):
    with queue._edit(project) as doc:
        current = queue._find(queue._tasks_from_text(doc.text()), task.id)
        require(current.note == task.note and current.status == task.status, "进度已在其他窗口改变，请刷新")
        note = amended(task.note, 检查点=step, **values)
        doc.set_status(task.id, status or task.status, note)
        if status == "待编剧确认":
            doc.set_next_line("继续")
    task.note = note
    task.status = status or task.status


def advance(project, task, step, **values):
    clear = {"等待操作": "", "展示指纹": "", "验收凭据": "", "分场凭据": "", "待写操作": "", "操作指纹": ""}
    clear.update(values)
    replace_note(project, task, step, now(), **clear)


def scan(project):
    changes, token = preview_acceptance(project)
    return [{"path": c.rel, "type": c.kind, "rework": c.needs_rework} for c in changes], token


def clean(project):
    changes, token = scan(project)
    issues = [c["type"] + " · " + c["path"] for c in changes if c["type"] not in ("新文件", "已更新")]
    require(not issues, "请先在工作台「核对改动」处理以下项：\n" + "\n".join(issues[:12]))
    return token


def ready_review(project, task):
    n, ep = episode(task.id), files(episode(task.id))
    sheet = review_sheet(project, n)
    if task.id.endswith("审"):
        original = project._read(ep["text"])
        project.ensure(f"审稿/审稿起点/第{n:03d}集_{digest(original)[:12]}.md", original)
    old = project.optional(ep["review"])
    if old and "归档凭据：" in old:
        require(task.id.startswith("改-"), "已存在验收凭据。请从回改任务处理已归档正文")
        project.ensure(f"审稿/历史版本/第{n:03d}集_{digest(old)[:12]}.md", old)
        project.write(ep["review"], sheet, old)
    elif old and "## 第1轮" not in old:
        project.write(ep["review"], old.rstrip() + "\n\n" + sheet, old)
    else:
        project.ensure(ep["review"], sheet)


def claim_task(project, task_id):
    tasks, active = choose(project)
    require(not active, "已有进行中的任务，先继续当前检查点")
    task = queue._find(tasks, task_id)
    require(task_id in PHASES or episode(task_id), "工作台无法识别该任务")
    clean(project)
    repair = ""
    if task.id.endswith("审") and task.status != "需复查":
        try:
            check_draft(project, episode(task.id))
        except StudioError as err:
            repair = str(err)
    task = queue.claim(project, task_id, datetime.now())
    n, step = episode(task_id), step_of(task)
    if repair:
        advance(project, task, "拼包", 核读指纹="", 重拼原因=re.sub(r"[；|\r\n]+", " ", repair)[:240])
        return
    if task.status.startswith("进行中") and task.id.startswith("改-"):
        step = "回改"
    if step == "审稿":
        ready_review(project, task)
    if step == "复查":
        original = project.optional(files(n)["recap"])
        if original:
            project.ensure(f"审稿/历史版本/第{n:03d}集_复查前_{digest(original)[:12]}.md", original)
        project.write(files(n)["recap"], draft_for(project, n, True), original)
    if task.id.startswith("3-"):
        project.ensure(final_file(step), f"# {step}\n\n## 发现与依据\n\n\n## 编剧决定\n\n")
    values = {"核读指纹": prepared_key(project, n)} if step == "审稿" else {}
    advance(project, task, step, **values)


def pack(project, task):
    step = step_of(task)
    require(step in ("拼包", "回改", "分场", "写作", "审稿"), "当前任务无需拼包")
    n = episode(task.id)
    ep = files(n)
    pack = build_pack(project, n)
    for key in ("pack", "text", "review"):
        prev = project.optional(ep[key])
        if prev:
            project.ensure(f"审稿/历史版本/第{n:03d}集_{key}_{digest(prev)[:12]}.md", prev)
    project.write(ep["pack"], pack.text, project.optional(ep["pack"]))
    project.ensure(ep["scenes"], f"【校验:SCENE{n:03d}-r1】\n# 第{n:03d}集 分场表\n\n"
                   "| 场号 | 场景头 | 出场人物 | 本场任务 | 预计长度 |\n|---|---|---|---|---|\n")
    advance(project, task, "分场", 核读指纹="", 重拼原因="")
    return pack.warnings


def validation(project, task):
    """Validate *before* displaying a decision. A stored ticket binds the exact presentation."""
    n, step = episode(task.id), step_of(task)
    ep = files(n)
    owned, sources = scope(project, task)
    token = clean(project)
    kind = "任务验收"
    docs = owned
    choices, patches = [], []
    details, basis, cutoff = "", "", 0
    if step == "立项":
        validate_config(project)
    elif step == "人物":
        validate_characters(project)
    elif step == "大纲":
        total, strict = validate_outline(project)
        existing = [t.id for t in queue.load_queue(project) if t.id.startswith("2-")]
        expected = [t.id for t in queue._episode_rows(total, strict) if t.id.startswith("2-")]
        require(not existing or existing == expected, "项目配置与已有分集任务不一致，请先核实集数和严格模式")
    elif step == "分场":
        scene_rows(project, n)
        kind, details = "确认分场", scene_info(project, n)
        docs = [ep["scenes"], ep["pack"]]
    elif step == "写作":
        if not field(task.note, "核读指纹"):
            kind, details = "核读写作", prepared_key(project, n)
            docs = [ep["pack"], ep["scenes"]]
            if project.path(ep["text"]).is_file():
                docs.append(ep["text"])
        else:
            ensure_draft(project, task)
            report = check_draft(project, n)
            details = "对白占比 " + format(report.dialogue_ratio, ".2%") + "\n" + "\n".join(report.violations)
            kind = "写作交接" if task.name.endswith("写作") else "进入审稿"
            docs = [ep["text"], ep["scenes"]]
    elif step == "审稿":
        ensure_draft(project, task)
        report = review_ready(project, n)
        choices = exception_choices(project, n, report)
        kind = "正文验收"
        details = "文风与回执已检查。对白占比 " + format(report.dialogue_ratio, ".2%")
        docs = [ep["text"], ep["review"]]
    elif step in ("更新前情", "复查"):
        kind = "前情更新" if step == "更新前情" else "确认复查"
        patches, basis, cutoff = proposals(project, n, step == "复查", task.id.startswith("改-"))
        docs = [ep["recap"]] if step == "复查" else [ep["recap"], ep["text"]]
    elif step == "待完成":
        if field(task.note, "复查完成") != "是":
            archived(project, n)
        docs = [ep["summary"], "前情/全剧前情.md"]
        details = "请确认本次摘要与状态更新，确认后将同步进度与验收基线。"
    elif task.id.startswith("3-"):
        report = project._read(final_file(step))
        for section in ("发现与依据", "编剧决定"):
            require(re.search(rf"^## {section}\n(?!\s*##)\s*\S", report, re.M), f"请在终审报告中填写「{section}」")
    else:
        raise StudioError("请先完成当前步骤")
    items = [{"path": path, "text": project._read(path)} for path in docs]
    inputs = [(f, digest(project._read(f))) for f in sources]
    criteria = [task.id, step, kind, token, items, inputs, choices, patches, details, basis, cutoff]
    if step in STEPS:
        criteria.append(project.prompts(step))
    criteria.append(project.optional("_工具_我的/补充规则.md"))
    return {"kind": kind, "ticket": fingerprint(criteria), "token": token, "documents": items,
            "changes": patches, "details": details, "exceptions": choices, "basis": basis, "cutoff": cutoff}


def prepare(project, task):
    plan = validation(project, task)
    kind = plan["kind"]
    replace_note(project, task, step_of(task), "待编剧确认", 等待操作=kind, 展示指纹=plan["ticket"],
                 验收凭据=plan["token"], 分场凭据=plan["details"] if kind == "确认分场" else "")
    return plan


def finish_task(project, task, token):
    n = episode(task.id)
    if task.id == "1-3":
        count, strict = validate_outline(project)
        queue.add_episode_tasks(project, count, strict)
    hint = "继续"
    if task.id == "1-3":
        hint = "写第1集"
    elif n and task.name.endswith("写作"):
        hint = f"审第{n}集"
    elif n and not task.id.startswith("改-") and n < int(project.config().get("集数", "0")):
        hint = f"写第{n+1}集"
    queue.finish(project, task.id, hint, before_finish=lambda: accept_changes(project, token))


def complete_operation(project, task):
    n = episode(task.id)
    log = field(task.note, "待写操作")
    kind = replay(project, task, n, log, field(task.note, "操作指纹"))
    if kind == "归档":
        rel = files(n)["recap"]
        template = draft_for(project, n, task.id.startswith("改-"))
        prev = project.optional(rel)
        if prev and prev != template:
            project.ensure(f"审稿/历史版本/第{n:03d}集_草案_{digest(prev)[:12]}.md", prev)
        project.write(rel, template, prev)
        advance(project, task, "更新前情", 归档记录=log)
    else:
        advance(project, task, "待完成", 操作记录=log, 复查完成="是" if kind == "复查" else "")
        if task.id.startswith("改-"):
            flag_following(project, n)
        return prepare(project, task)


def confirm(project, task, request):
    wanted = field(task.note, "展示指纹")
    require(wanted and wanted == request.get("ticket"), "请先打开当前待确认的预览")
    plan = validation(project, task)
    require(plan["ticket"] == wanted and plan["token"] == field(task.note, "验收凭据"),
            "展示后内容已改变，未签发验收。请退回修改并重新预览")
    kind, n = plan["kind"], episode(task.id)
    ep = files(n)
    if kind == "确认分场":
        confirm_scene(project, n, field(task.note, "分场凭据"))
        advance(project, task, "写作", 核读指纹="")
        return prepare(project, task)
    if kind == "核读写作":
        constraints = request.get("constraints", [])
        require(isinstance(constraints, list) and len(constraints) == 3 and
                all(isinstance(s, str) and 0 < len(s.strip()) <= 240 and "\n" not in s and "\r" not in s for s in constraints),
                "核读后请填写三条本集写作约束")
        old = project.optional(ep["text"])
        if old:
            project.ensure(f"审稿/历史版本/第{n:03d}集_核读前_{digest(old)[:12]}.md", old)
        body = script_body(old).strip("\n") + "\n" if old else ""
        info = receipt_info(project, n)
        block = ("【本集读取回执】\n" + info + "\n本集必须遵守的3条约束：" +
                 "；".join(s.strip() for s in constraints) + "\n【回执结束】\n")
        project.write(ep["text"], versioned(old, f"TXT{n:03d}", block + body), old)
        advance(project, task, "写作", 核读指纹=plan["details"])
    elif kind == "进入审稿":
        ready_review(project, task)
        advance(project, task, "审稿")
    elif kind in ("正文验收", "前情更新", "确认复查"):
        if kind == "正文验收":
            patches = archive_plan(project, n, request.get("exceptions", []))
            op = "归档"
        else:
            patches = plan["changes"]
            op = step_of(task)
        log, checksum = record(project, task, op, patches, n, plan["basis"], plan["cutoff"])
        replace_note(project, task, step_of(task), now(), 待写操作=log, 操作指纹=checksum)
        return complete_operation(project, task)
    else:
        finish_task(project, task, field(task.note, "验收凭据"))


def flag_following(project, n):
    with queue._edit(project) as doc:
        tasks = queue._tasks_from_text(doc.text())
        for other in tasks:
            if other.id.startswith("2-") and episode(other.id) > n and other.status == "已完成":
                if other.name.endswith("写作"):
                    continue
                note = amended(other.note, 检查点="", 等待操作="", 展示指纹="", 验收凭据="", 操作记录="",
                               核读指纹="", 复查原因=f"第{n}集已回改，请核对后续状态")
                doc.set_status(other.id, "需复查", note)


def request_rework(project, request):
    n, reason = request.get("episode"), request.get("reason")
    require(isinstance(n, int) and 1 <= n <= 999 and isinstance(reason, str)
            and re.fullmatch(r"[^|\r\n；]{1,400}", reason) and reason.strip(), "请填写集号和原因，避免换行、竖线及全角分号")
    with queue._edit(project) as doc:
        tasks = queue._tasks_from_text(doc.text())
        row = next((t for t in tasks if t.id in (f"2-{n}", f"2-{n}审") and not t.name.endswith("写作")), None)
        require(row and row.status == "已完成", "只能对已完成的集发起回改或复查")
        if request["action"] == "recheck":
            note = amended(row.note, 检查点="", 核读指纹="", 操作记录="", 等待操作="", 展示指纹="", 验收凭据="", 复查原因=reason)
            doc.set_status(row.id, "需复查", note)
        else:
            numbers = [int(m[1] or "1") for t in tasks if (m := re.fullmatch(rf"改-{n}(?:-(\d+))?", t.id))]
            suffix = "-" + str(max(numbers)+1) if numbers else ""
            doc.append_rows([f"| 改-{n}{suffix} 修改第{n}集 | 待做 | — | 原因：{reason} |"])
        doc.set_next_line("继续")


def dispatch(project, request):
    action = request["action"]
    request_id = request.get("task", "")
    if action == "prompts":
        return {stage: project.prompts(stage) for stage in STEPS}
    if action == "inspect":
        return inspect(project, request_id)
    tasks, task = choose(project, request_id)
    if action in ("context", "canWrite"):
        require(task and task.status.startswith("进行中") and not field(task.note, "待写操作"),
                "请先在剧本工作台开始或继续任务，完成所需核读")
        rel = request["path"]
        if action == "canWrite":
            owned, _ = scope(project, task)
            require(rel in owned, "这份文件不属于当前剧本步骤，请从工作台进入对应任务")
            if step_of(task) in ("写作", "审稿"):
                ensure_draft(project, task)
            return {"ok": True}
        return context(project, task, rel)
    if action == "historySources":
        require(task and task.status.startswith("进行中"), "请先进入当前集")
        return read_basis(project, task)
    if action == "scan":
        changes, token = scan(project)
        return {"changes": changes, "ticket": token}
    require(queue_version(project) == request.get("version"), "进度已更新，请刷新后再操作")
    preview, message, focus = None, "", ""
    if action == "applyScan":
        require(not any(field(t.note, "验收凭据") and task_running(t) for t in tasks), "存在待确认预览，请先核对或退回")
        changes, ticket = scan(project)
        require(ticket == request.get("ticket"), "改动清单已过期，请重新查看")
        require(not any(c["type"] == "缺少校验码" for c in changes), "请先补齐缺少的作品校验码")
        check_changes(project)
        message = "改动已核对并记录"
    elif action == "claim":
        claim_task(project, request_id)
    elif action in ("rework", "recheck"):
        require(not task or (task.id.startswith("3-") and not field(task.note, "等待操作")), "请先完成当前任务")
        request_rework(project, request)
    else:
        require(task and task.id == request_id, "请先开始对应任务")
        n = episode(task.id)
        step = step_of(task)
        if field(task.note, "待写操作"):
            require(action == "resume", "先恢复未完成的多文件更新")
            preview = complete_operation(project, task)
        elif action == "cancel":
            require(task.status == "待编剧确认", "当前没有待确认步骤")
            if step == "待完成" and n and field(task.note, "操作记录"):
                step = "复查" if field(task.note, "复查完成") == "是" else "更新前情"
            advance(project, task, step)
        elif action == "show":
            require(task.status == "待编剧确认", "当前没有待确认步骤")
            preview = validation(project, task)
            require(preview["ticket"] == field(task.note, "展示指纹"), "预览已过期，请退回修改后重新核对")
        elif action == "confirm":
            require(task.status == "待编剧确认", "请先提交预览")
            preview = confirm(project, task, request)
        else:
            require(task.status.startswith("进行中"), "请先处理编剧确认")
            if action == "prepare":
                preview = prepare(project, task)
            elif action == "rebuild":
                rebuild(project, task, request)
                message = "已从核实的分集摘要重编前情，检查点未变。"
            elif action == "pack":
                warnings = pack(project, task)
                message = "\n".join(["本集写作包已生成。", *warnings])
            elif action == "round":
                require(step == "审稿", "仅审稿步骤可追加第二轮")
                path = files(n)["review"]
                before = project._read(path)
                require("## 第2轮" not in before and "## 修改记录" in before, "已进入第二轮或缺少修改记录")
                lines = review_sheet(project, n).split("## 第1轮\n")[1].split("## 修改记录")[0]
                project.write(path, before.replace("## 修改记录", "## 第2轮\n" + lines + "## 修改记录", 1), before)
            elif action == "repairReview":
                require(step == "审稿", "请先进入审稿")
                ready_review(project, task)
            elif action == "runtime":
                require(n and step in ("写作", "审稿"), "请先进入写作或审稿")
                ensure_draft(project, task)
                report = check_draft(project, n)
                message = f"读取回执与分场一致。对白占比 {report.dialogue_ratio:.2%}。\n" + ("\n".join(report.violations) or "文风检查通过。")
            else:
                raise StudioError("不支持此项工作台操作")
    result = inspect(project, request_id)
    current = result["active"]
    if current and current["targets"]:
        paths = current["targets"]
        if action in ("claim", "pack", "round", "confirm", "repairReview", "resume"):
            focus = paths[-1] if current["step"] == "审稿" else paths[0]
            if not project.path(focus).is_file():
                focus = ""
    return {**result, "preview": preview, "message": message, "focus": focus}

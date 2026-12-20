"""Structural checks in addition to the original workbench's project and receipt validation."""
from __future__ import annotations

import re

from studio_core.fmt import load_format, split_scenes
from studio_core.mdtools import parse_checksum, split_names
from studio_core.project import _sections, _rows
from studio_core.receipt import check_receipt, _block
from studio_core.style import check_style, _hard_rules
from studio_core.pack import build_pack

from common import CODES, CHECKS, files, require


def sections(project, rel, names, exact=True):
    value = project._read(rel)
    parsed = _sections(value, project.path(rel), names)
    if exact:
        require(list(parsed) == names, f"「{rel}」须按顺序保留标题：{'、'.join(names)}")
    for name in names:
        require(parsed[name].strip() and not re.search(r"^（.*）\s*$", parsed[name], re.M),
                f"请补全「{rel}」的「{name}」并删掉模板说明")
    return parsed


def validate_config(project):
    config = project.config()
    for name in ("剧名", "剧种", "集数", "单集时长", "严格模式", "分段模式", "阅读本自动生成间隔", "导入批次大小"):
        require(config.get(name), f"请在项目配置中填写「{name}」")
    for name in ("集数", "阅读本自动生成间隔", "导入批次大小"):
        require(config[name].isdecimal() and int(config[name]) > 0, name + "请填写正整数")
    require(int(config["集数"]) <= 999, "本版支持最多 999 集")
    for name in ("严格模式", "分段模式"):
        require(config[name] in ("开", "关"), name + "请填开或关")
    require(config["剧种"] == "长集连续剧", "当前剧种为长集连续剧")
    sections(project, "设定/世界观与主线.md", ["世界观", "硬规则", "主线"])
    sections(project, "文风/规范.md", ["硬规则", "软规则", "范例片段"])
    _hard_rules(project)
    load_format(project)
    for rel, code in [("设定/世界观与主线.md", "WORLD"), ("设定/项目配置.md", "CONFIG"),
                      ("文风/规范.md", "STYLE"), ("文风/格式.md", "FORMAT")]:
        marker = CODES.match(project._read(rel))
        require(marker and marker[1] == code, f"「{rel}」缺少 {code} 修订号")
    return int(config["集数"]), config["严格模式"] == "开"


def validate_characters(project):
    paths = project.character_files()
    require(paths, "请先创建至少一份人物小传")
    codes = set()
    for path in paths:
        rel = "人物/" + path.name
        text = project._read(rel)
        code = parse_checksum(text)
        require(code and code.id.startswith("R-") and code.id not in codes, f"「{rel}」缺少独立的人物代号")
        codes.add(code.id)
        require(text.splitlines()[1:2] == ["# " + path.stem], f"「{rel}」标题与文件名不一致")
        parts = _sections(text, path, ["固定设定", "台词样例", "状态日志"])
        require(list(parts) == ["固定设定", "台词样例", "状态日志"], f"请核对「{rel}」的三个标题")
        require(not re.search(r"^（.*）\s*$|^- 第N集|^- 人物名：", text, re.M), f"「{rel}」还有模板说明")
        require(parts["固定设定"] and not re.search(r"^-.+[：:][ \t]*$", parts["固定设定"], re.M),
                f"请补全「{rel}」固定设定，无此项请填无")
        require(re.search(r"^-\s*" + re.escape(path.stem) + r"[：:]\s*\S", parts["台词样例"], re.M),
                f"请给「{path.stem}」补充台词样例，格式为 - {path.stem}：台词")


def validate_outline(project):
    total, strict = validate_config(project)
    overview = project.overview()
    require(set(overview) == set(range(1, total + 1)), f"请在分集大纲总览中连续填写第 1 到 {total} 集")
    ids = set(project.foreshadows())
    for secret in project.secrets():
        project.characters(secret.related)
    for n, row in overview.items():
        project.characters(row.cast)
        require(not (set(row.foreshadow) - ids), f"第{n}集有未登记的伏笔编号")
        rel = files(n)["outline"]
        text = project._read(rel)
        require(text.startswith(f"【校验:EP{n:03d}-r"), f"第{n}集细纲校验码不正确")
        require(text.splitlines()[1:2] == [f"# 第{n:03d}集 {row.title}"], f"第{n}集细纲标题须与总览一致")
        parts = sections(project, rel, ["梗概", "场景", "结尾钩子"])
        require(re.search(rf"^- {n}-1\s+", parts["场景"], re.M), f"第{n}集细纲请从 {n}-1 开始列场次")
    return total, strict


def scene_rows(project, n):
    ep = files(n)
    projection = build_pack(project, n).text
    require(project._read(ep["pack"]).split("\n", 2)[2:] == projection.split("\n", 2)[2:],
            "写作包与资料不一致，请先重新拼包")
    rel = ep["scenes"]
    text = project._read(rel)
    require(not re.search(r"^（.*）\s*$", text, re.M), "请删掉分场表的模板说明")
    rows = list(_rows(text, project.path(rel), ["场号", "场景头", "出场人物", "本场任务", "预计长度"]))
    require(rows, "请先填写分场表")
    cast = set(project.overview()[n].cast)
    for i, row in enumerate(rows, 1):
        require(row["场号"] == f"{n}-{i}", f"场号应连续，第 {i} 行应为 {n}-{i}")
        require(not (set(split_names(row["出场人物"])) - cast), f"场次 {n}-{i} 里有未列入本集的人物")
        require(load_format(project).scene.search(row["场号"] + " " + row["场景头"]), f"场次 {n}-{i} 格式不符")
    return rows


def check_draft(project, n):
    report = check_receipt(project, n)
    require(report.ok, "\n".join(report.problems))
    text = project._read(files(n)["text"])
    block = _block(text) or ""
    require("本集必须遵守的3条约束：" in block, "请先完成写作前核读与三条约束")
    scenes = split_scenes(text, load_format(project))
    sheet = scene_rows(project, n)
    require(len(scenes) == len(sheet), f"分场表有 {len(sheet)} 场，正文识别到 {len(scenes)} 场")
    for body, row in zip(scenes, sheet):
        header = body.splitlines()[0].strip()
        require(header == row["场号"] + " " + row["场景头"], f"正文场景头与已确认的 {row['场号']} 不一致")
        require(len(body.splitlines()) >= 2, f"请补全 {header} 的内容")
    return check_style(project, n)


def review_sheet(project, n):
    report = check_draft(project, n)
    result = "；".join(report.violations) or "通过"
    return (f"# 第{n:03d}集审稿\n\n## 机器检查\n- 文风：{result}（对白占比 {report.dialogue_ratio:.2%}）"
            "\n- 读取回执：通过\n\n## 第1轮\n" + "\n".join(f"- {check}：" for check in CHECKS)
            + "\n\n## 修改记录\n- 无\n\n## 留给编剧决定的问题\n- 无\n\n## 编剧验收\n")


def review_ready(project, n):
    report = check_draft(project, n)
    ep = files(n)
    review = project._read(ep["review"])
    require("【本集读取回执】" not in review and "归档凭据：" not in review, "已有归档记录，请先核对是否需要回改")
    parts = _sections(review, project.path(ep["review"]), ["机器检查", "第1轮", "修改记录", "留给编剧决定的问题", "编剧验收"])
    for label in ("第1轮", "第2轮"):
        if label not in parts:
            continue
        checks = [line.strip() for line in parts[label].splitlines() if re.match(r"^\s*-\s+.+?[：:][ \t]*\S", line)]
        require(len(checks) >= 9, f"请补齐审稿「{label}」的九项结论，可让 AI 审稿后逐条核对")
    require(parts["机器检查"] and parts["修改记录"] and parts["留给编剧决定的问题"], "请填写机器检查、修改记录和待决定问题")
    require(not report.violations or "第2轮" in parts, "请先处理文风违规。两轮审稿后可逐项明确接受例外。\n" + "\n".join(report.violations))
    return report


def archived(project, n):
    report = check_receipt(project, n, archived=True)
    require(report.ok, "\n".join(report.problems))

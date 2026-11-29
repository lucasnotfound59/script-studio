import shutil
from pathlib import Path

import pytest

from conftest import sections, write_text
from studio_core.changes import check_changes
from studio_core.fmt import load_format
from studio_core.mdtools import parse_checksum, parse_kv_list, read_text
from studio_core.project import Project
from studio_core.queue import load_queue, next_task
from studio_core.style import check_style

TEMPLATE = Path(__file__).resolve().parent.parent / "template"

# 设计文档第 7 节的目录（_工具/提示词/ 由 Task 10 负责；_备份/ 和全剧阅读本由工具运行时生成）
FOLDERS = [
    "设定", "人物", "分集大纲", "文风", "前情", "写作包", "正文", "审稿",
    "导入原件", "Word审阅稿", "_工具", "_工具/脚本", "_工具_我的", "_工具_我的/提示词",
]
DATA_FILES = [
    "进度.md", "设定/项目配置.md", "设定/世界观与主线.md", "设定/秘密.md",
    "人物/_人物卡模板.md", "分集大纲/总览.md", "分集大纲/_细纲模板.md", "分集大纲/_分场模板.md",
    "文风/规范.md", "文风/格式.md", "前情/全剧前情.md", "前情/_摘要模板.md", "伏笔.md",
    "_工具/版本.md", "_工具/指纹.md", "_工具_我的/补充规则.md", "_工具_我的/提示词/说明.md",
]
EMPTY_FOLDERS = ["写作包", "正文", "审稿", "Word审阅稿", "导入原件"]
CHECKSUMS = {
    "设定/项目配置.md": "CONFIG", "设定/世界观与主线.md": "WORLD", "设定/秘密.md": "SECRETS",
    "分集大纲/总览.md": "OVERVIEW", "文风/规范.md": "STYLE", "文风/格式.md": "FORMAT",
    "前情/全剧前情.md": "PREV", "伏笔.md": "FORESHADOW",
}
CONFIG_KEYS = ["剧名", "剧种", "集数", "单集时长", "严格模式", "分段模式", "阅读本自动生成间隔", "导入批次大小"]


@pytest.fixture
def template_copy(tmp_path) -> Path:
    dest = tmp_path / "我的剧本"
    shutil.copytree(TEMPLATE, dest, ignore=shutil.ignore_patterns("__pycache__"))
    return dest


def read(rel: str) -> str:
    return read_text(TEMPLATE / rel)


def test_template_loads():
    pr = Project(TEMPLATE)
    config = pr.config()
    assert list(config) == CONFIG_KEYS
    assert all(v == "" for v in config.values())
    assert pr.overview() == {}
    assert pr.foreshadows() == {}
    assert pr.secrets() == []
    assert pr.character_files() == []
    assert pr.world_hard_rules().startswith("（")
    load_format(pr)


def test_template_next_task_is_1_1():
    tasks = load_queue(Project(TEMPLATE))
    assert [t.id for t in tasks] == ["1-1", "1-2", "1-3"]
    assert next_task(tasks).task.id == "1-1"
    assert read("进度.md").split("\n", 1)[0] == '下一步：请新开一个对话，说"开始"'


def test_template_has_all_folders():
    for rel in FOLDERS:
        assert (TEMPLATE / rel).is_dir(), rel
    for rel in DATA_FILES:
        assert (TEMPLATE / rel).is_file(), rel
    for folder in EMPTY_FOLDERS:
        note = read(f"{folder}/说明.md").strip()
        assert note and "\n" not in note, folder
    assert "不得读取" in read("正文/说明.md")
    assert "永远不会被修改" in read("导入原件/说明.md")


def test_template_change_scan_clean(template_copy):
    changes = check_changes(Project(template_copy))
    assert changes and not [c for c in changes if c.kind == "缺少校验码"]
    assert {c.rel for c in changes} == set(CHECKSUMS)


def test_template_checksums_are_r1():
    for rel, cid in CHECKSUMS.items():
        cs = parse_checksum(read(rel))
        assert cs is not None and (cs.id, cs.rev) == (cid, "r1"), rel
    for rel in ["进度.md", "_工具/指纹.md", "_工具/版本.md", "_工具_我的/补充规则.md"]:
        assert parse_checksum(read(rel)) is None, rel


def test_template_format_matches_sample():
    fmt = load_format(Project(TEMPLATE))
    assert [p.pattern for p in (fmt.scene, fmt.cast, fmt.action, fmt.dialogue)] == [
        r"^\d+-\d+ ", r"^人物[：:]", r"^△", r"^[^\s△：:]{1,12}[：:]",
    ]


def test_template_style_defaults(template_copy):
    hard = parse_kv_list(sections(read("文风/规范.md"))["硬规则"])
    assert hard == {"对白占比下限": "70%", "单段动作最多行数": "2", "每场必须有场景头": "是"}
    assert "1-1" in sections(read("文风/规范.md"))["硬规则"]
    write_text(template_copy, "正文/第001集.md",
               "【校验:TXT001-r1】\n1-1 夜 外 码头\n人物：甲、乙\n△一\n△二\n△三\n" + "甲：这一句台词写得很长很长。\n" * 10)
    report = check_style(Project(template_copy), 1)
    assert any("超过上限 2 行" in v for v in report.violations)


def test_template_sections():
    assert list(sections(read("前情/_摘要模板.md"))) == ["剧情摘要", "状态变化", "伏笔变动", "秘密变动"]
    card = read("人物/_人物卡模板.md")
    secs = sections(card)
    assert list(secs) == ["固定设定", "台词样例", "状态日志"]
    assert "台词" not in secs["固定设定"]
    assert "- 第N集：…" in secs["状态日志"].split("\n")
    assert list(sections(read("设定/世界观与主线.md"))) == ["世界观", "硬规则", "主线"]
    assert list(sections(read("分集大纲/_细纲模板.md"))) == ["梗概", "场景", "结尾钩子"]
    assert "| 场号 | 场景头 | 出场人物 | 本场任务 | 预计长度 |" in read("分集大纲/_分场模板.md").split("\n")
    assert ("| 编号 | 内容 | 相关人物 | 知情（自第几集） | 计划揭晓集 | 实际知情（自第几集） | 实际揭晓集 |"
            in read("设定/秘密.md").splitlines())
    assert ("| 编号 | 内容 | 埋设集 | 计划回收集 | 状态 | 实际埋设集 | 实际回收集 |"
            in read("伏笔.md").splitlines())
    assert read("前情/全剧前情.md").splitlines()[1] == "截至集：0"


def test_template_version():
    assert parse_kv_list(read("_工具/版本.md")) == {"工具版本": "1.2.4", "数据格式版本": "2"}


def test_template_examples_follow_table_format():
    """表格上方的格式示例按列数与表头一致，但本身不是表格行（加载器不会读成数据）。"""
    for rel in ["分集大纲/总览.md", "伏笔.md", "设定/秘密.md", "分集大纲/_分场模板.md"]:
        lines = read(rel).split("\n")
        header = next(ln for ln in lines if ln.startswith("| "))
        example = next(ln for ln in lines if ln.startswith("格式示例："))
        row = example[example.index("`") + 1: example.rindex("`")]
        assert row.count("|") == header.count("|"), rel
        assert not any(ln.startswith("| ") and ln != header for ln in lines), rel


def test_template_example_rows_load_when_added(template_copy):
    """照格式示例往表格末尾加一行后，加载器能读出这一行。"""
    for rel in ["分集大纲/总览.md", "伏笔.md", "设定/秘密.md"]:
        path = template_copy / rel
        text = read_text(path)
        example = next(ln for ln in text.split("\n") if ln.startswith("格式示例："))
        row = example[example.index("`") + 1: example.rindex("`")]
        path.write_text(text.rstrip("\n") + "\n" + row + "\n", encoding="utf-8")
    pr = Project(template_copy)
    assert pr.overview()[1].cast == ["人物甲", "人物乙"]
    foreshadow = pr.foreshadows()["F01"]
    assert (foreshadow.payoff, foreshadow.actual_plant, foreshadow.actual_payoff) == (4, None, None)
    secret = pr.secrets()[0]
    assert (secret.id, secret.related, secret.reveal) == ("S01", ["人物甲", "人物乙"], 12)
    assert secret.knowledge_before(13, actual=False) == "人物甲(1)、人物乙(12)"
    assert secret.knowledge_before(13, actual=True) == ""
    assert secret.actual_reveal is None

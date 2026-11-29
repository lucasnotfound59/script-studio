import argparse
import re
from pathlib import Path

from conftest import sections, write_text
from studio import build_parser
from studio_core.mdtools import parse_checksum, parse_table, read_text
from studio_core.pack import build_pack, history_info, parse_manifest
from studio_core.project import Project
from studio_core.receipt import receipt_info
from studio_core.scene_approval import confirm_scene, scene_info

TEMPLATE = Path(__file__).resolve().parent.parent / "template"
PROMPT_DIR = TEMPLATE / "_工具" / "提示词"

PROMPTS = {
    "阶段1_立项与设定.md": "P-SETUP",
    "阶段1_人物小传.md": "P-CHAR",
    "阶段1_分集大纲.md": "P-OUTLINE",
    "阶段2_拼资料包.md": "P-PACK",
    "阶段2_分场.md": "P-SCENE",
    "阶段2_写作.md": "P-WRITE",
    "阶段2_审稿.md": "P-REVIEW",
    "阶段2_更新前情.md": "P-RECAP",
    "阶段3_主线检查.md": "P-CHECK-MAIN",
    "阶段3_伏笔检查.md": "P-CHECK-FORE",
    "阶段3_人物检查.md": "P-CHECK-CHAR",
    "通用_回改.md": "P-REWORK",
    "通用_复查.md": "P-RECHECK",
    "通用_安装技能.md": "P-SKILL",
}
SECTIONS = ["本步骤读什么", "本步骤产出什么", "具体要求", "完成前自检", "完成后"]
STOP = "停止，不要开始下一个任务"

README_RULES = [
    "只做一个任务",
    "做完必须停",
    "不能运行就跳过",
    "`_工具_我的/提示词/`",
    "在官方版基础上追加：",
    "还要读 `_工具_我的/补充规则.md`",
    "写作和审稿阶段不得读取 `正文/`、`导入原件/`、`Word审阅稿/`、全剧阅读本",
]
POINTER = "先读 00_先读我.md，并严格照做。"

# 各提示词必须写到的关键内容（任务书要求）
KEY_CONTENT = {
    "P-SETUP": ["修订号", "（", "设定/项目配置.md"],
    "P-CHAR": ["修订号", "R-"],
    "P-OUTLINE": ["studio.py init-episodes", "修订号", "EP"],
    "P-PACK": ["studio.py pack", "本包校验码清单", "【校验:", "第N集之前"],
    "P-SCENE": ["SCENE", "确认"],
    "P-WRITE": ["【本集读取回执】", "【回执结束】", "3–5 场", "P-WRITE-v1.0", "TXT"],
    "P-REVIEW": ["studio.py check-style", "studio.py check-receipt", "两轮", "审稿/第NNN集.md", "【回执结束】"],
    "P-RECAP": ["800", "5000", "修订号", "SUM"],
    "P-REWORK": ["需复查", "修订号"],
    "P-RECHECK": ["需复查", "正文"],
    "P-SKILL": ["releases/latest/download/script-studio.zip", "Claude", "ChatGPT", "Gemini",
                "新建剧本", "不认领任务"],
}

_BACKTICK_RE = re.compile(r"`([^`]+)`")
_PLACEHOLDERS = ("第NNN集", "<名字>", "*")
_COMMAND_RE = re.compile(r"studio\.py (?:--root \S+ )?([a-z][a-z-]*)")
JOURNAL = "审稿/操作记录/<任务号>_第K次.md"
SCENE_COPY = "审稿/操作记录/第NNN集_分场第K次.md"


def prompt_texts():
    return {name: read_text(PROMPT_DIR / name) for name in PROMPTS}


def headings(text):
    return [line[3:].strip() for line in text.split("\n") if line.startswith("## ")]


def test_prompt_files_match_table():
    assert sorted(p.name for p in PROMPT_DIR.glob("*.md")) == sorted(PROMPTS)


def test_prompt_headers_and_sections():
    for name, text in prompt_texts().items():
        cs = parse_checksum(text)
        assert cs is not None and cs.id.startswith("P-") and cs.rev == "v1.0", name
        found = [h for h in headings(text) if h in SECTIONS]
        assert found == SECTIONS, name


def test_prompt_ids_unique():
    ids = [parse_checksum(text).id for text in prompt_texts().values()]
    assert len(ids) == len(set(ids))
    assert {name: parse_checksum(text).id for name, text in prompt_texts().items()} == PROMPTS


def test_prompt_stops():
    for name, text in prompt_texts().items():
        done = sections(text)["完成后"]
        assert "停止" in done and STOP in done, name


def test_prompt_read_section_says_only_these():
    for name, text in prompt_texts().items():
        assert "只读这些文件" in sections(text)["本步骤读什么"], name


def _resolve(token: str) -> bool:
    if token in (JOURNAL, SCENE_COPY):
        # 操作记录子目录在首次更新时创建。
        return (TEMPLATE / "审稿").is_dir()
    if any(p in token for p in _PLACEHOLDERS):
        parent = token.rsplit("/", 1)[0] if "/" in token else ""
        return (TEMPLATE / parent).is_dir()
    if token.endswith("/"):
        return (TEMPLATE / token).is_dir()
    return (TEMPLATE / token).is_file()


def test_prompt_read_paths_exist():
    for name, text in prompt_texts().items():
        tokens = _BACKTICK_RE.findall(sections(text)["本步骤读什么"])
        assert tokens, name
        missing = [t for t in tokens if not _resolve(t)]
        assert not missing, f"{name}: {missing}"


def test_read_path_resolver_handles_placeholders():
    assert _resolve("分集大纲/第NNN集.md")
    assert _resolve("前情/第NNN集_摘要.md")
    assert _resolve("人物/<名字>.md")
    assert _resolve("设定/*")
    assert _resolve("伏笔.md")
    assert not _resolve("不存在/第NNN集.md")
    assert not _resolve("设定/不存在.md")
    assert _resolve(JOURNAL)
    assert not _resolve("进度/" + JOURNAL)


def test_prompt_key_content():
    texts = {parse_checksum(t).id: t for t in prompt_texts().values()}
    for pid, needles in KEY_CONTENT.items():
        for needle in needles:
            assert needle in texts[pid], f"{pid}: {needle}"


def _stale_block(text):
    start = text.index("**资料包过期时**")
    return text[start:text.index("\n## ", start)]


def test_stale_pack_procedure_binds_each_accepted_difference():
    for name in ("阶段2_写作.md", "阶段2_审稿.md"):
        block = _stale_block(read_text(PROMPT_DIR / name))
        for term in ("studio.py pack N", "分场表", "修订号", "指纹", "编剧决定保留现稿", "仅校验码"):
            assert term in block, (name, term)


def test_documented_pack_and_receipt_match_generated_fields(project):
    pr = Project(project)
    pack = build_pack(pr, 4)
    pack_prompt = read_text(PROMPT_DIR / "阶段2_拼资料包.md")
    for title in headings(pack.text):
        assert "`## " + title + "`" in pack_prompt
    for label in ("知情安排", "已确认知情"):
        assert f"{label}（第4集之前）：" in pack.text
        assert f"{label}（第N集之前）：" in pack_prompt
    assert pack.text.splitlines()[2].replace("第3集", "第K集") in pack_prompt
    prefix, digest = history_info(pr, 3).rsplit(":", 1)
    assert re.fullmatch("[0-9a-f]{64}", digest)
    recap_prompt = read_text(PROMPT_DIR / "阶段2_更新前情.md")
    for prompt in (pack_prompt, recap_prompt):
        assert prefix + ":" in prompt and "摘要依据：手动" in prompt
    example = re.search(r"`(- 人物/[^/\n`]+\.md：[^\n`]+（手动）)`", pack_prompt)[1]
    assert parse_manifest("## 本包校验码清单\n" + example)[0].line() == example

    write_text(project, "写作包/第004集.md", pack.text)
    write_text(project, "分集大纲/第004集_分场.md", "【校验:SCENE004-r1】\n4-1 日 内 警局\n")
    confirm_scene(pr, 4, scene_info(pr, 4))
    fields = receipt_info(pr, 4).splitlines()
    write_prompt = read_text(PROMPT_DIR / "阶段2_写作.md")
    block = write_prompt.split("【本集读取回执】", 1)[1].split("【回执结束】", 1)[0]
    labels = [line.strip().partition("：")[0] for line in block.splitlines() if line.strip()]
    assert labels == [line.partition("：")[0] for line in fields] + ["本集必须遵守的3条约束"]
    assert fields[0].replace("004", "012") in block
    review = read_text(PROMPT_DIR / "阶段2_审稿.md")
    assert "receipt-info N --archive" in sections(review)["具体要求"]
    assert "check-receipt N --archived" in sections(review)["完成前自检"]
    assert "编剧接受硬规则例外" in review
    recovery = sections(review)["具体要求"]
    assert "正在归档" in recovery and "目标修订号" in recovery
    first_round = next(line for line in recovery.splitlines() if "已有「第1轮」" in line)
    assert "剩余条目" in first_round and "改稿和复审" in first_round


def test_resume_dispatch_and_completion_markers():
    readme = read_text(TEMPLATE / "00_先读我.md")
    rows = parse_table(readme, ["本行检查点", "下一步及通过条件"])
    routes = {row["本行检查点"].strip("`"): row["下一步及通过条件"] for row in rows}
    assert len(routes) == len(rows) == 7
    assert "通用_复查.md" in routes["检查点：复查"]
    assert "阶段2_审稿.md" in routes["检查点：审稿"]
    assert "归档后自检" in routes["检查点：审稿"]
    assert "编剧确认当前分场表" in routes["检查点：分场"]
    assert "写作自检" in routes["检查点：写作"]
    assert "起点副本" in next(line for line in readme.splitlines() if line.startswith("- 严格审稿"))
    writers = {
        "阶段2_拼资料包.md": ["分场"],
        "阶段2_分场.md": ["写作"],
        "阶段2_写作.md": ["审稿", "待完成"],
        "阶段2_审稿.md": ["更新前情"],
        "阶段2_更新前情.md": ["待完成"],
        "通用_复查.md": ["待完成"],
    }
    for name, checkpoints in writers.items():
        done = sections(read_text(PROMPT_DIR / name))["完成后"]
        for checkpoint in checkpoints:
            marker = "检查点：" + checkpoint
            assert marker in done and marker in routes, (name, marker)


def test_recap_recheck_recover_from_scoped_journal():
    readme = read_text(TEMPLATE / "00_先读我.md")
    assert "原修订号" in readme and "目标修订号" in readme
    assert "进度表只留简短原因、路径和检查点" in readme
    for name in ("阶段2_更新前情.md", "通用_复查.md"):
        parts = sections(read_text(PROMPT_DIR / name))
        assert JOURNAL in parts["本步骤读什么"]
        assert "原清单" in parts["具体要求"]
        assert "修订号" in parts["完成前自检"]
    recap = sections(read_text(PROMPT_DIR / "阶段2_更新前情.md"))
    for column in ("实际知情（自第几集）", "实际揭晓集", "实际埋设集", "实际回收集"):
        assert column in recap["具体要求"]
    assert "首次实际知情集" in recap["具体要求"]
    assert "截至集：N" in recap["具体要求"]
    assert "history-info N" in recap["具体要求"] and "摘要依据：sha256:" in recap["具体要求"]
    assert recap["完成前自检"].index("check-receipt N --archived") < recap["完成前自检"].index("prepare-finish")
    assert "check-receipt N --archived" in recap["完成后"]


def test_all_rework_creators_use_same_numbering_rule():
    readme = read_text(TEMPLATE / "00_先读我.md")
    assert "已有最大序号加 1" in readme and "改-2-3" in readme
    for path in [*PROMPT_DIR.glob("阶段3_*.md"), PROMPT_DIR / "通用_复查.md"]:
        body = sections(read_text(path))["具体要求"]
        assert "回改任务编号" in body and "改-N-2" not in body, path.name


def test_finish_examples_use_the_reviewed_token():
    readme = read_text(TEMPLATE / "00_先读我.md")
    assert "studio.py prepare-finish" in readme and "原凭据" in readme
    for name, text in {**prompt_texts(), "00_先读我.md": readme}.items():
        for snippet in _BACKTICK_RE.findall(text):
            if re.search(r"(?:^| )finish\s", snippet):
                assert "--accept " in snippet, (name, snippet)


def test_pending_confirmation_starts_with_read_only_change_check():
    readme = read_text(TEMPLATE / "00_先读我.md")
    claim_steps = sections(readme)["每个对话的认领流程（八步）"]
    startup = claim_steps.split("\n2. ", 1)[0]
    pending, ordinary = startup.split("其余情况", 1)
    assert "待确认凭据" in pending and "进度.md" in pending
    assert "studio.py check-changes --dry-run`" in pending
    assert "studio.py check-changes`" not in pending
    assert "studio.py check-changes`" in ordinary


def test_scene_confirmation_uses_the_previously_presented_sheet():
    scene = sections(read_text(PROMPT_DIR / "阶段2_分场.md"))
    assert "studio.py scene-info N" in scene["具体要求"]
    assert SCENE_COPY in scene["本步骤读什么"] and SCENE_COPY in scene["具体要求"]
    assert "confirm-scene N --accept <该次凭据>" in scene["完成前自检"]
    assert "逐字核对" in scene["完成前自检"]
    assert "已确认快照" in scene["完成后"] and "检查点：写作" in scene["完成后"]


def test_commands_are_real_subcommands():
    sub = next(a for a in build_parser()._actions if isinstance(a, argparse._SubParsersAction))
    choices = set(sub.choices)
    texts = list(prompt_texts().values()) + [read_text(TEMPLATE / "00_先读我.md")]
    used = {cmd for text in texts for cmd in _COMMAND_RE.findall(text)}
    assert used, "提示词里没有任何 studio.py 命令"
    assert used <= choices, used - choices


def test_readme_rules():
    text = read_text(TEMPLATE / "00_先读我.md")
    for rule in README_RULES:
        assert rule in text, rule
    for name in PROMPTS:
        assert name in text, name


def test_readme_eight_steps():
    text = read_text(TEMPLATE / "00_先读我.md")
    title = next(h for h in headings(text) if "认领" in h)
    steps = [ln for ln in sections(text)[title].split("\n") if re.match(r"^\d+\. ", ln)]
    assert [s.split(".", 1)[0] for s in steps] == [str(i) for i in range(1, 9)]


def test_pointer_files():
    for name in ["CLAUDE.md", "GEMINI.md"]:
        assert read_text(TEMPLATE / name).strip() == POINTER, name
    # AGENTS.md also lists the official addresses after the pointer.
    assert read_text(TEMPLATE / "AGENTS.md").split("\n", 1)[0] == POINTER


def test_install_skill_command_routes_to_its_prompt():
    readme = read_text(TEMPLATE / "00_先读我.md")
    table = readme.split("## 口令表", 1)[1]
    row = next(line for line in table.splitlines() if "安装技能" in line)
    assert "`通用_安装技能.md`" in row and "不认领任务" in row
    assert "安装技能" in readme.split("## 每个对话的认领流程", 1)[0]


def test_install_skill_prompt_leaves_the_project_untouched():
    text = read_text(PROMPT_DIR / "通用_安装技能.md")
    produce = sections(text)["本步骤产出什么"]
    assert "不改项目里的任何文件" in produce
    assert "github.com/lucasnotfound59/script-studio" in text


HANDOFF = "结束时怎么告诉编剧"
HANDOFF_LABELS = ["【完成了】", "【可以看看】", "【下一步】", "【怎么继续】", "【整体进度】"]
# 每个阶段结束时，【下一步】里必须预告的内容。
NEXT_PREVIEW = {
    "P-SETUP": ["人物", "主角"],
    "P-CHAR": ["分集大纲", "梗概"],
    "P-OUTLINE": ["第1集", "分场表"],
    "P-WRITE": ["审第N集"],
    "P-RECAP": ["写第N+1集", "分场表", "收尾检查"],
    "P-CHECK-MAIN": ["伏笔"],
    "P-CHECK-FORE": ["人物"],
    "P-CHECK-CHAR": ["整部剧"],
    "P-REWORK": ["复查"],
    "P-RECHECK": ["继续"],
    "P-SKILL": ["继续"],
}


def test_readme_defines_the_handoff_format():
    readme = read_text(TEMPLATE / "00_先读我.md")
    section = readme.split(f"## {HANDOFF}", 1)[1].split("\n## ", 1)[0]
    for label in HANDOFF_LABELS:
        assert label in section, label
    assert "新开一个对话" in section and "这个剧本文件夹" in section
    step8 = next(line for line in readme.splitlines() if line.startswith("8. "))
    assert HANDOFF in step8


def test_every_prompt_ends_with_the_handoff_format():
    for name, text in prompt_texts().items():
        done = sections(text)["完成后"]
        assert HANDOFF in done and "【下一步】" in done, name


def test_handoff_previews_the_next_stage():
    by_id = {PROMPTS[name]: sections(text)["完成后"] for name, text in prompt_texts().items()}
    for prompt_id, words in NEXT_PREVIEW.items():
        for word in words:
            assert word in by_id[prompt_id], (prompt_id, word)

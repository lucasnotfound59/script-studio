"""写作、核读、编剧例外和验收归档的完整生命周期。"""
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import write_text
from studio_core.mdtools import StudioError, bump_revision, read_text
from studio_core.pack import build_pack, history_info, parse_manifest
from studio_core.project import Project
from studio_core.scene_approval import confirm_scene, scene_info
from studio_core.receipt import check_receipt, extract_receipt_codes, receipt_info

DRAFT = "正文/第004集.md"
PACK = "写作包/第004集.md"
SCENES = "分集大纲/第004集_分场.md"
REVIEW = "审稿/第004集.md"
BODY = "4-1 日 内 警局\n人物：李华\n李华：我找到了。\n"
HEADER = "【校验:TXT004-r1】\n"
START = "【本集读取回执】"
END = "【回执结束】"
MANIFEST = "## 本包校验码清单"


def _pack(project, n=4):
    result = build_pack(Project(project), n)
    write_text(project, f"写作包/第{n:03d}集.md", result.text)
    return result


def _scenes(project):
    write_text(project, SCENES, "【校验:SCENE004-r1】\n4-1 日 内 警局\n")
    pr = Project(project)
    confirm_scene(pr, 4, scene_info(pr, 4))


def _active(project, body=BODY):
    _pack(project)
    _scenes(project)
    fields = receipt_info(Project(project), 4)
    block = f"{START}\n{fields}\n本集必须遵守的3条约束：不泄密、接前场、保留伤势\n{END}"
    write_text(project, DRAFT, HEADER + block + "\n\n" + body)
    return block


def _review(block, decisions="", stamp=""):
    return (f"## 留给编剧决定的问题\n{decisions}\n\n## 编剧验收\n- 编剧已验收（2026-11-29）\n"
            f"{stamp}\n\n## 读取回执\n{block}\n")


def _move(project, block, decisions="", body=BODY):
    write_text(project, DRAFT, HEADER.replace("r1", "r2") + body)
    write_text(project, REVIEW, _review(block, decisions))


def _problems(project, archived=False):
    return "\n".join(check_receipt(Project(project), 4, archived=archived).problems)


def _replace(path: Path, old: str, new: str):
    text = read_text(path)
    assert old in text
    path.write_text(text.replace(old, new), encoding="utf-8")


def test_real_cli_fresh_waiver_survives_move_and_future_changes(project):
    cli = Path(__file__).resolve().parents[1] / "template" / "_工具" / "脚本" / "studio.py"

    def run(*args):
        command = [sys.executable, str(cli), "--root", str(project), *args]
        result = subprocess.run(command, cwd=project, capture_output=True, text=True, encoding="utf-8")
        assert not result.stderr, result.stderr
        return result.returncode, result.stdout.strip()

    assert run("pack", "4")[0] == 0
    _scenes(project)
    code, fields = run("receipt-info", "4")
    assert code == 0
    block = f"{START}\n{fields}\n{END}"
    write_text(project, DRAFT, HEADER + block + "\n\n" + BODY)
    assert run("check-receipt", "4")[0] == 0
    bump_revision(project / "人物/李华.md")
    code, warning = run("check-receipt", "4")
    assert code == 1 and "R-LIHUA-r2" in warning and "R-LIHUA-r3" in warning
    decision = next(line for line in warning.splitlines() if line.startswith("- 编剧决定"))
    write_text(project, REVIEW, "## 留给编剧决定的问题\n" + decision)
    assert run("check-receipt", "4")[0] == 0
    _move(project, block, decision)
    code, seal = run("receipt-info", "4", "--archive")
    assert code == 0 and seal.startswith("归档凭据：")
    write_text(project, REVIEW, _review(block, decision, seal))
    assert run("check-receipt", "4", "--archived")[0] == 0
    bump_revision(project / "人物/李华.md")
    bump_revision(project / "前情/全剧前情.md")
    assert run("pack", "4")[0] == 0
    (project / "审稿/分场确认/第004集.md").unlink()
    (project / SCENES).unlink()
    assert run("check-receipt", "4", "--archived")[0] == 0
    assert run("check-receipt", "4")[0] == 1
    _replace(project / DRAFT, "r2", "r3")
    assert run("check-receipt", "4", "--archived")[0] == 1


@pytest.mark.parametrize("edit", ["正文", "再次改同一来源", "改另一来源"])
def test_waiver_only_covers_exact_content_and_source_pair(project, edit):
    _active(project)
    rel = "人物/李华.md"
    bump_revision(project / rel)
    decision = next(line for line in _problems(project).splitlines() if line.startswith("- 编剧决定"))
    write_text(project, REVIEW, "## 留给编剧决定的问题\n" + decision)
    assert not _problems(project)
    if edit == "正文":
        _replace(project / DRAFT, "找到了", "弄错了")
    elif edit == "再次改同一来源":
        _replace(project / rel, "李华", "李小华")
    else:
        bump_revision(project / "人物/张明.md")
    assert "资料包已过期" in _problems(project)


@pytest.mark.parametrize("edit", ["升版", "同修订改内容"])
def test_scene_changed_after_writing_shows_old_and_new_identity(project, edit):
    block = _active(project)
    if edit == "升版":
        bump_revision(project / SCENES)
    else:
        _replace(project / SCENES, "警局", "码头")
    problem = _problems(project)
    old = re.search(r"分场表：([^\n]+)", block)[1]
    assert SCENES in problem and old in problem and "现为 SCENE004-" in problem


@pytest.mark.parametrize("damage,message", [
    ("empty", "清单为空"), ("fixed", "必需来源"), ("cast", "清单"), ("section", "章节"),
])
def test_refuse_to_issue_identity_for_unsubstantiated_pack(project, damage, message):
    result = _pack(project)
    _scenes(project)
    if damage == "empty":
        text = result.text.split(MANIFEST)[0] + MANIFEST
    elif damage in ("cast", "fixed"):
        rel = "人物/李华.md" if damage == "cast" else "文风/格式.md"
        row = next(e for e in result.manifest if e.rel == rel)
        text = result.text.replace(row.line() + "\n", "")
    else:
        text = result.text.replace("雾港夜里禁止出海", "雾港夜里必须出海")
    assert text != result.text
    write_text(project, PACK, text)
    with pytest.raises(StudioError, match=message):
        receipt_info(Project(project), 4)


def test_copying_another_episode_pack_and_receipt_fails(project):
    _active(project)
    write_text(project, "写作包/第003集.md", read_text(project / PACK))
    write_text(project, "正文/第003集.md", read_text(project / DRAFT))
    assert "包头不是第3集" in " ".join(check_receipt(Project(project), 3).problems)


def test_wrong_scene_episode_prevents_identity(project):
    _active(project)
    _replace(project / SCENES, "SCENE004", "SCENE003")
    with pytest.raises(StudioError, match="SCENE004"):
        receipt_info(Project(project), 4)


def test_repacking_after_same_revision_edit_invalidates_old_receipt(project):
    _active(project)
    _replace(project / "人物/李华.md", "先别急", "先别走")
    assert "资料包已过期" in _problems(project)
    _pack(project)
    assert "写作包指纹与回执不符" in _problems(project)


@pytest.mark.parametrize("damage,message", [
    ("R-ZHANG-r1 / ", "回执缺少：R-ZHANG-r1"), (" / P-WRITE-v1.0", "写作提示词"),
    (" / SCENE004-r1", "回执缺少：SCENE004-r1"),
])
def test_individual_missing_codes(project, damage, message):
    _active(project)
    _replace(project / DRAFT, damage, "")
    assert message in _problems(project)


@pytest.mark.parametrize("fragment", [
    START, END, START + "\n" + START + "\n" + END, START + "\n说明：" + END,
    START + "\n" + END + "\n" + START + "\n" + END,
])
def test_malformed_active_block_never_uses_archived_receipt(project, fragment):
    block = _active(project)
    write_text(project, REVIEW, _review(block))
    write_text(project, DRAFT, HEADER + fragment + "\n" + BODY)
    assert "回执" in _problems(project)
    assert _problems(project, archived=True)


def test_legacy_manual_and_missing_scene_fail_closed(project):
    _pack(project)
    with pytest.raises(StudioError, match="分场"):
        receipt_info(Project(project), 4)
    _scenes(project)
    short = f"{START}\n校验码：P-WRITE-v1.0\n{END}"
    write_text(project, DRAFT, HEADER + short + "\n" + BODY)
    assert "旧回执" in _problems(project)
    _move(project, short)
    assert "归档凭据" in _problems(project, archived=True)
    original = read_text(project / PACK)
    write_text(project, PACK, re.sub(r"（[0-9a-f]{12}）", "（手动）", original))
    assert "手动包" in _problems(project)


def test_accepted_hard_rule_is_scoped_and_does_not_hide_another_rule(project):
    body = "4-1 日 内 警局\n△停步。\n△转头。\n△抬手。\n"
    block = _active(project, body)
    _move(project, block, body=body)
    with pytest.raises(StudioError) as exc:
        receipt_info(Project(project), 4, archive=True)
    decisions = [line for line in str(exc.value).splitlines() if line.startswith("- 编剧接受硬规则例外：")]
    assert len(decisions) == 2
    ratio = next(line for line in decisions if "对白占比" in line)
    write_text(project, REVIEW, _review(block, ratio))
    with pytest.raises(StudioError, match="连续 3 行") as remaining:
        receipt_info(Project(project), 4, archive=True)
    assert "对白占比" not in str(remaining.value)
    approved = "\n".join(decisions)
    write_text(project, REVIEW, _review(block, approved))
    seal = receipt_info(Project(project), 4, archive=True)
    write_text(project, REVIEW, _review(block, approved, seal))
    assert not _problems(project, archived=True)
    _replace(project / DRAFT, "抬手", "放手")
    with pytest.raises(StudioError, match="对白占比"):
        receipt_info(Project(project), 4, archive=True)
    assert "归档凭据" in _problems(project, archived=True)


@pytest.mark.parametrize("rows", [
    "人物/李华.md：INVALID（0123456789ab）", "伏笔.md：FORE-r0（1）", "../文件.md：X-r2（手动）",
    "/目录/文件.md：X-r2（手动）", "C:\\目录\\文件.md：X-r2（手动）", "目录//文件.md：X-r2（手动）",
    "甲.md：X-r1（手动）\n- 甲.md：Y-r1（手动）", "甲.md：X-r1（手动）\n- 乙.md：X-r2（手动）",
    "甲.md：X-r1（手动）\n" + MANIFEST + "\n- 乙.md：Y-r1（手动）",
])
def test_malformed_manifest_reports_data_error(rows):
    with pytest.raises(StudioError):
        parse_manifest(MANIFEST + "\n- " + rows)


def test_missing_deleted_or_escaping_source_fails_closed(project, tmp_path):
    assert "未找到写作包" in _problems(project)
    _active(project)
    path = project / "人物/李华.md"
    path.unlink()
    assert "人物/李华.md" in _problems(project)
    outside = tmp_path / "项目外.md"
    outside.write_text("【校验:R-LIHUA-r2】\n机密", encoding="utf-8")
    path.symlink_to(outside)
    error = _problems(project)
    assert "项目" in error and "机密" not in error


def test_extract_codes_accepts_ascii_colon_and_ignores_inline_markers():
    assert extract_receipt_codes("李华：谁写的" + START + "？") is None
    assert extract_receipt_codes(f"{START}\n校验码:A-r1 / B-r2\n{END}") == ["A-r1", "B-r2"]


@pytest.mark.parametrize("n", [1, 2, 4])
def test_deliberate_historical_pack_and_numbered_fallback(project, n):
    if n > 1:
        basis = history_info(Project(project), n - 1)
        write_text(project, f"前情/截至第{n - 1:03d}集.md", f"【校验:HIST{n - 1:03d}-r1】\n截至集：{n - 1}\n{basis}\n已核前情")
    result = _pack(project, n)
    write_text(project, f"分集大纲/第{n:03d}集_分场.md", f"【校验:SCENE{n:03d}-r1】\n本集计划")
    pr = Project(project)
    confirm_scene(pr, n, scene_info(pr, n))
    info = receipt_info(pr, n)
    for entry in result.manifest:
        assert str(entry.checksum) in info
    block = f"{START}\n{info}\n{END}"
    write_text(project, f"正文/第{n:03d}集.md", f"【校验:TXT{n:03d}-r1】\n{block}\n{n}-1 夜 外 港口\n甲：回家。")
    assert check_receipt(Project(project), n).ok
    if n > 1:
        (project / f"前情/截至第{n - 1:03d}集.md").unlink()
        write_text(project, "前情/全剧前情.md", "【校验:PREV-r3】\n截至集：30\n后来发生的事")
        _pack(project, n)
        assert "写作包指纹" in " ".join(check_receipt(Project(project), n).problems)
        assert f"SUM{n - 1:03d}-r1" in receipt_info(Project(project), n)


def test_false_manual_and_other_scene_claims_rejected(project):
    _active(project)
    _replace(project / DRAFT, "P-WRITE-v1.0", "P-WRITE-v1.0" + " / SCENE002-r3")
    assert "混入" in _problems(project)
    _replace(project / DRAFT, "P-WRITE-v1.0" + " / SCENE002-r3", "P-WRITE-v1.0" + "\n核对方式：手动，仅校验码")
    assert "手动" in _problems(project)


@pytest.mark.parametrize("damage", ["审稿中的回执", "验收日期", "原包内容", "同版净稿"])
def test_archived_verification_requires_exact_evidence(project, damage):
    block = _active(project)
    _move(project, block)
    stamp = receipt_info(Project(project), 4, archive=True)
    write_text(project, REVIEW, _review(block, stamp=stamp))
    assert not _problems(project, archived=True)
    if damage == "审稿中的回执":
        _replace(project / REVIEW, "不泄密", "待考虑")
    elif damage == "验收日期":
        _replace(project / REVIEW, "11-29", "11-30")
    elif damage == "原包内容":
        saved = next((project / "审稿/验收快照/第004集").glob("*.json"))
        _replace(saved, "雾港夜里禁止出海", "雾港夜间可以出海")
    else:
        _replace(project / DRAFT, "找到了", "弄错了")
    assert _problems(project, archived=True)

def test_same_revision_between_scene_approval_and_first_use_is_not_approved(project):
    _pack(project)
    _scenes(project)
    _replace(project / SCENES, "警局", "码头")
    pr = Project(project)
    with pytest.raises(StudioError, match="当前分场表与编剧确认"):
        receipt_info(pr, 4)
    confirm_scene(pr, 4, scene_info(pr, 4))
    assert "SCENE004-r1" in receipt_info(pr, 4)


def test_scene_waiver_retains_approved_original_in_snapshot(project):
    block = _active(project)
    approved = read_text(project / SCENES)
    _replace(project / SCENES, "警局", "码头")
    decision = next(line for line in _problems(project).splitlines() if line.startswith("- 编剧决定"))
    _move(project, block, decision)
    stamp = receipt_info(Project(project), 4, archive=True)
    write_text(project, REVIEW, _review(block, decision, stamp))
    saved = next((project / "审稿/验收快照/第004集").glob("*.json"))
    data = json.loads(read_text(saved))
    assert data == {"写作包": read_text(project / PACK), "分场表": approved}
    assert receipt_info(Project(project), 4, archive=True) == stamp
    assert not _problems(project, archived=True)


def test_missing_confirmation_cannot_be_waived_by_author_decision(project):
    _active(project)
    _replace(project / SCENES, "警局", "码头")
    decision = next(line for line in _problems(project).splitlines() if line.startswith("- 编剧决定"))
    write_text(project, REVIEW, "## 留给编剧决定的问题\n" + decision)
    assert not _problems(project)
    for approval in (project / "审稿/分场确认").rglob("*.md"):
        approval.unlink()
    assert "分场" in _problems(project)
    with pytest.raises(StudioError, match="缺少编剧确认"):
        receipt_info(Project(project), 4)


def test_archive_never_falls_back_to_live_pack_or_another_snapshot(project):
    block = _active(project)
    _move(project, block)
    stamp = receipt_info(Project(project), 4, archive=True)
    write_text(project, REVIEW, _review(block, stamp=stamp))
    saved = next((project / "审稿/验收快照/第004集").glob("*.json"))
    _replace(saved, "雾港夜里禁止出海", "已经损坏")
    with pytest.raises(StudioError, match="已有验收快照内容冲突"):
        receipt_info(Project(project), 4, archive=True)
    assert "已经损坏" in read_text(saved)
    saved.rename(saved.with_name("别的快照.json"))
    assert "缺少验收快照" in _problems(project, archived=True)
    with pytest.raises(StudioError, match="缺少验收快照"):
        receipt_info(Project(project), 4, archive=True)


@pytest.mark.parametrize("compact_rel,code", [
    ("前情/截至第004集.md", "HIST004-r1"), ("前情/全剧前情.md", "PREV-r4"),
])
def test_episode_five_requires_every_source_of_compressed_history(project, compact_rel, code):
    pr = Project(project)
    with (project / "分集大纲/总览.md").open("a", encoding="utf-8") as stream:
        stream.write("| 5 | 到岸 | 李华 | — | 雾港 |\n")
    write_text(project, "分集大纲/第005集.md", "【校验:EP005-r1】\n李华到岸。")
    write_text(project, DRAFT, HEADER + BODY)
    write_text(project, "前情/第004集_摘要.md", "【校验:SUM004-r1】\n李华找到了资料。")
    write_text(project, compact_rel, f"【校验:{code}】\n截至集：4\n{history_info(pr, 4)}\n李华带着资料回港。")
    write_text(project, "分集大纲/第005集_分场.md", "【校验:SCENE005-r1】\n5-1 夜 外 雾港")
    confirm_scene(pr, 5, scene_info(pr, 5))
    result = _pack(project, 5)
    fields = receipt_info(pr, 5)
    assert {str(e.checksum) for e in result.manifest} >= {f"SUM{k:03d}-r1" for k in range(1, 5)} | {code}
    assert code in fields
    write_text(project, "正文/第005集.md", f"【校验:TXT005-r1】\n{START}\n{fields}\n{END}\n5-1 夜 外 雾港\n李华：到了。")
    assert check_receipt(pr, 5).ok
    omitted = next(e for e in result.manifest if str(e.checksum) == "SUM002-r1")
    write_text(project, "写作包/第005集.md", result.text.replace(omitted.line() + "\n", ""))
    with pytest.raises(StudioError, match="历史来源不完整"):
        receipt_info(pr, 5)


def test_receipt_cannot_substitute_unapproved_live_scene(project):
    from studio_core.mdtools import sha12_text

    _active(project)
    approved = read_text(project / SCENES)
    _replace(project / SCENES, "警局", "码头")
    unapproved = read_text(project / SCENES)
    _replace(project / DRAFT, f"SCENE004-r1（{sha12_text(approved)}）", f"SCENE004-r1（{sha12_text(unapproved)}）")
    assert "分场" in _problems(project)


def test_two_accepted_editions_retain_independent_snapshots(project):
    pr = Project(project)
    first = _active(project)
    _move(project, first)
    first_seal = receipt_info(pr, 4, archive=True)
    old_draft = read_text(project / DRAFT)
    old_review = _review(first, stamp=first_seal)
    write_text(project, REVIEW, old_review)
    assert not _problems(project, archived=True)

    bump_revision(project / "人物/张明.md")
    _pack(project)
    second = f"{START}\n{receipt_info(pr, 4)}\n{END}"
    new_draft = old_draft.replace("r2", "r4").replace("找到了", "带来了")
    write_text(project, DRAFT, new_draft)
    write_text(project, REVIEW, _review(second))
    second_seal = receipt_info(pr, 4, archive=True)
    write_text(project, REVIEW, _review(second, stamp=second_seal))
    assert first_seal != second_seal and not _problems(project, archived=True)
    assert len(list((project / "审稿/验收快照/第004集").glob("*.json"))) == 2
    write_text(project, REVIEW, old_review)
    assert _problems(project, archived=True)
    write_text(project, DRAFT, old_draft)
    assert not _problems(project, archived=True)


def test_extra_codes_must_come_from_actual_inputs_or_prompt(project):
    rel = "_工具_我的/提示词/阶段2_写作.md"
    write_text(project, rel, "在官方版基础上追加：只写短句。")
    block = _active(project)
    assert "我的:阶段2_写作.md" in block
    assert not _problems(project)
    _replace(project / DRAFT, "我的:阶段2_写作.md", "R-WANG-r2")
    problems = _problems(project)
    assert "缺少自定义" in problems and "混入" in problems
    _move(project, block)
    stamp = receipt_info(Project(project), 4, archive=True)
    write_text(project, REVIEW, _review(block, stamp=stamp))
    (project / rel).unlink()
    assert not _problems(project, archived=True)


def test_waiver_for_approved_scene_a_stays_valid_when_b_is_later_confirmed(project):
    pr = Project(project)
    block_a = _active(project)
    scene_a = read_text(project / SCENES)
    _replace(project / SCENES, "警局", "码头")
    bump_revision(project / SCENES)
    scene_b = read_text(project / SCENES)
    waiver = next(line for line in _problems(project).splitlines() if line.startswith("- 编剧决定"))
    write_text(project, REVIEW, "## 留给编剧决定的问题\n" + waiver)
    assert check_receipt(pr, 4).ok
    confirm_scene(pr, 4, scene_info(pr, 4))
    assert "SCENE004-r2" in receipt_info(pr, 4)
    assert check_receipt(pr, 4).ok
    _move(project, block_a, waiver)
    stamp = receipt_info(pr, 4, archive=True)
    saved = next((project / "审稿/验收快照/第004集").glob("*.json"))
    assert json.loads(read_text(saved))["分场表"] == scene_a != scene_b
    write_text(project, REVIEW, _review(block_a, waiver, stamp))
    assert check_receipt(pr, 4, archived=True).ok
    _replace(project / SCENES, "码头", "雾港")
    with pytest.raises(StudioError, match="资料包已过期"):
        receipt_info(pr, 4, archive=True)

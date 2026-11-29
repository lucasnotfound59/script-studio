import hashlib
from pathlib import Path

import pytest

from conftest import sections, write_text
from studio_core import StudioError
from studio_core.pack import build_pack, history_info, parse_manifest
from studio_core.project import Project


def test_pack_ep4_contents(project):
    r = build_pack(Project(project), 4)
    sec = sections(r.text)
    assert r.text.split("\n")[0] == "【写作包:第4集】"
    assert r.text.split("\n")[1].startswith("生成于 ")
    assert "### 李华" in sec["四、出场人物"] and "### 张明" in sec["四、出场人物"]
    assert "王芳" not in sec["四、出场人物"]
    assert "右臂受伤" in sec["四、出场人物"]
    assert "3-2 夜 外 码头" in sec["七、上一集最后一场"] and "3-1" not in sec["七、上一集最后一场"]
    assert "F01" in sec["八、关联伏笔"] and "F02" not in sec["八、关联伏笔"]
    assert "S02" in sec["九、本集禁区"] and "S01" not in sec["九、本集禁区"]
    assert "雾港夜里禁止出海" in sec["二、世界观硬规则"]
    assert {str(e.checksum) for e in r.manifest} >= {"STYLE-r1", "FORMAT-r1", "WORLD-r1", "OVERVIEW-r1", "EP004-r1",
        "R-LIHUA-r2", "R-ZHANG-r1", "SUM001-r1", "SUM003-r1", "SUM002-r1", "TXT003-r1", "FORESHADOW-r1", "SECRETS-r1"}


def test_retro_pack_ep2_has_no_future(project):
    r = build_pack(Project(project), 2)
    sec = sections(r.text)
    assert not any(e.checksum.id == "PREV" for e in r.manifest)
    assert "右臂受伤" not in sec["四、出场人物"]
    assert "死亡" not in sec["四、出场人物"]
    assert "S02" in sec["九、本集禁区"]


def test_pack_ep1_without_previous(project):
    sec = sections(build_pack(Project(project), 1).text)
    assert "（无：这是第1集）" in sec["六、前两集摘要"] and "（无：这是第1集）" in sec["七、上一集最后一场"]


def test_missing_character_card_fails(project):
    (project / "人物/张明.md").unlink()
    with pytest.raises(StudioError, match="张明"):
        build_pack(Project(project), 4)


def test_episode_not_in_overview_fails(project):
    with pytest.raises(StudioError, match="第9集"):
        build_pack(Project(project), 9)


def test_retro_missing_summary_fails(project):
    (project / "前情/第001集_摘要.md").unlink()
    with pytest.raises(StudioError, match="第001集_摘要"):
        build_pack(Project(project), 3)


def test_missing_previous_summary_fails(project):
    (project / "前情/第003集_摘要.md").unlink()
    with pytest.raises(StudioError, match="请先完成第3集的更新前情"):
        build_pack(Project(project), 4)


def test_previous_text_without_scene_fails(project):
    write_text(project, "正文/第003集.md", "【校验:TXT003-r2】\n没有场景头的内容\n")
    with pytest.raises(StudioError, match="第003集"):
        build_pack(Project(project), 4)


def test_source_without_checksum_fails(project):
    write_text(project, "文风/规范.md", "没有校验码\n")
    with pytest.raises(StudioError, match="规范.md"):
        build_pack(Project(project), 4)


def test_overlong_rolling_recap_falls_back_to_numbered_summaries(project):
    stamp = history_info(Project(project), 3)
    write_text(project, "前情/全剧前情.md", f"【校验:PREV-r4】\n截至集：3\n{stamp}\n" + "字" * 5001)
    result = build_pack(Project(project), 4)
    assert any("全剧前情" in w and "5000" in w for w in result.warnings)
    assert "第001集摘要" in sections(result.text)["五、前情"]
    assert "前情/全剧前情.md" not in [e.rel for e in result.manifest]


def test_overlong_summary_warns(project):
    write_text(project, "前情/第003集_摘要.md", "【校验:SUM003-r2】\n" + "字" * 801)
    assert any("第003集_摘要" in w for w in build_pack(Project(project), 4).warnings)


def test_manifest_roundtrip(project):
    r = build_pack(Project(project), 4)
    assert parse_manifest(r.text) == r.manifest


def test_embedded_headings_are_demoted(project):
    path = project / "分集大纲/第004集.md"
    path.write_text(path.read_text(encoding="utf-8") + "\n## 主线\n内容\n", encoding="utf-8")
    r = build_pack(Project(project), 4)
    assert "主线" not in sections(r.text)
    assert "#### 主线" in r.text


def test_heading_style_scene_format(project):
    write_text(project, "文风/格式.md", (project / "文风/格式.md").read_text(encoding="utf-8").replace(
        r"`^\d+-\d+ `", r"`^### \d+-\d+ `"))
    p3 = project / "正文/第003集.md"
    p3.write_text(p3.read_text(encoding="utf-8").replace("3-1 日", "### 3-1 日").replace("3-2 夜", "### 3-2 夜"),
                  encoding="utf-8")
    sec = sections(build_pack(Project(project), 4).text)
    assert "3-2 夜 外 码头" in sec["七、上一集最后一场"] and "3-1" not in sec["七、上一集最后一场"]


@pytest.mark.parametrize("rel", ["设定/秘密.md", "伏笔.md", "设定/世界观与主线.md"])
def test_missing_data_file_is_studio_error(project, rel):
    (project / rel).unlink()
    with pytest.raises(StudioError, match="找不到文件"):
        build_pack(Project(project), 4)


def test_manifest_not_hijacked_by_embedded_text(project):
    p = project / "文风/规范.md"
    p.write_text(p.read_text(encoding="utf-8") + "\n## 本包校验码清单\n写回执时照抄。\n", encoding="utf-8")
    r = build_pack(Project(project), 4)
    assert parse_manifest(r.text) == r.manifest


def test_manifest_accepts_hand_built_lines():
    text = "## 本包校验码清单\n\n- 人物/李华.md：R-LIHUA-r3（手动）\n- 伏笔.md：FORESHADOW-r1（51d19b41dbef）\n"
    entries = parse_manifest(text)
    assert [(e.rel, str(e.checksum), e.sha) for e in entries] == [
        ("人物/李华.md", "R-LIHUA-r3", "手动"),
        ("伏笔.md", "FORESHADOW-r1", "51d19b41dbef"),
    ]
    assert [e.line() for e in entries] == text.strip().split("\n")[2:]


@pytest.mark.parametrize("marker", ["", "截至集：3\n"])
def test_redo_after_text_renamed_filters_recap_and_later_knowledge(project, marker):
    (project / "正文/第003集.md").rename(project / "正文/_旧稿_第003集.md")
    write_text(project, "前情/全剧前情.md", "【校验:PREV-r1】\n" + marker + "第三集既成结局")
    path = project / "设定/秘密.md"
    path.write_text(path.read_text(encoding="utf-8").replace(
        "王芳(1)", "王芳(1)、当集才知(3)、下一集才知(4)"), encoding="utf-8")
    result = build_pack(Project(project), 3)
    sec = sections(result.text)
    assert "第三集既成结局" not in result.text
    assert "第002集摘要" in sec["五、前情"]
    assert "当集才知" not in sec["九、本集禁区"] and "下一集才知" not in sec["九、本集禁区"]
    assert "王芳(1)" in sec["九、本集禁区"] and "未确认" in sec["九、本集禁区"]
    assert "前情/全剧前情.md" not in [e.rel for e in result.manifest]


def test_dated_actuals_are_distinct_from_plans_and_undated_status(project):
    write_text(project, "伏笔.md", """【校验:FORESHADOW-r2】
| 编号 | 内容 | 埋设集 | 计划回收集 | 状态 | 实际埋设集 | 实际回收集 |
|---|---|---|---|---|---|---|
| F01 | 旧表 | 1 | 4 | 已回收 | 1 | 2 |
| F02 | 钥匙 | 2 | 6 | 已埋 | 3 | — |
""")
    write_text(project, "设定/秘密.md", """【校验:SECRETS-r2】
| 编号 | 内容 | 相关人物 | 知情（自第几集） | 计划揭晓集 | 实际知情（自第几集） | 实际揭晓集 |
|---|---|---|---|---|---|---|
| S01 | 身份 | 李华 | 甲(1)、乙(3) | 6 | 丁(1)、乙(2) | 2 |
""")
    sec = sections(build_pack(Project(project), 2).text)
    hist = sec["八、关联伏笔"]
    assert "已回收" not in hist and "已埋" in hist.split("\n")[0]
    assert "未确认" in hist.split("\n")[1] and "已埋" not in hist.split("\n")[1]
    ban = sec["九、本集禁区"]
    assert "丁(1)" in ban and "乙" not in ban and "S01" in ban
    assert "S01" not in sections(build_pack(Project(project), 3).text)["九、本集禁区"]
    assert "已回收" in sections(build_pack(Project(project), 4).text)["八、关联伏笔"]


def test_undated_foreshadow_has_no_actual_outcome(project):
    path = project / "伏笔.md"
    path.write_text(path.read_text(encoding="utf-8").replace("已埋", "已回收"), encoding="utf-8")
    section = sections(build_pack(Project(project), 4).text)["八、关联伏笔"]
    assert "计划" in section and "未确认" in section
    assert "已埋" not in section and "已回收" not in section


def test_late_rewrite_requires_bounded_dated_recap_and_keeps_recent_summaries(project):
    path = project / "分集大纲/总览.md"
    with path.open("a", encoding="utf-8") as f:
        f.write("| 50 | 夜归 | 李华 | — | 码头 |\n")
    write_text(project, "分集大纲/第050集.md", "【校验:EP050-r1】\n夜归")
    write_text(project, "正文/第049集.md", "【校验:TXT049-r1】\n49-1 夜 外 码头\n李华：回家。")
    for k in range(1, 50):
        write_text(project, f"前情/第{k:03d}集_摘要.md", f"【校验:SUM{k:03d}-r1】\n" + "字" * 800)
    with pytest.raises(StudioError, match=r"5000.*截至第049集.md"):
        build_pack(Project(project), 50)
    rel = "前情/截至第049集.md"
    write_text(project, rel, "【校验:HIST049-r1】\n截至集：50\n未来结局")
    with pytest.raises(StudioError, match="截至"):
        build_pack(Project(project), 50)
    stamp = history_info(Project(project), 49)
    write_text(project, rel, f"【校验:HIST049-r1】\n截至集：49\n{stamp}\n" + "史" * 5000)
    result = build_pack(Project(project), 50)
    assert sections(result.text)["五、前情"] == "史" * 5000
    assert {e.rel for e in result.manifest if e.rel.startswith("前情/")} == (
        {rel} | {f"前情/第{k:03d}集_摘要.md" for k in range(1, 50)}
    )
    write_text(project, "前情/第001集_摘要.md", "【校验:SUM001-r1】\n同修订号的回改")
    with pytest.raises(StudioError, match="5000.*history-info 49"):
        build_pack(Project(project), 50)


def test_fallback_budget_counts_internal_whitespace_and_headings(project):
    prefix = "### 第001集摘要\n\n#### 标题\n甲"
    spaces = " " * (5000 - len(prefix) - 1)
    rel = "前情/第001集_摘要.md"
    source = "【校验:SUM001-r1】\n## 标题\n甲" + spaces + "乙"
    write_text(project, rel, source)
    assert len(sections(build_pack(Project(project), 2).text)["五、前情"]) == 5000
    write_text(project, rel, source + "丙")
    with pytest.raises(StudioError, match="5000.*截至第001集.md"):
        build_pack(Project(project), 2)


def test_rolling_recap_requires_exact_as_of_even_on_first_episode(project):
    rel = "前情/全剧前情.md"
    stamp = history_info(Project(project), 3)
    write_text(project, rel, f"【校验:PREV-r4】\n截至集：3\n{stamp}\n第三集边界")
    result = build_pack(Project(project), 4)
    assert sections(result.text)["五、前情"] == "第三集边界"
    assert rel in [e.rel for e in result.manifest]
    assert "第三集边界" not in build_pack(Project(project), 1).text


@pytest.mark.parametrize("kind, wrong, expected", [
    ("text", 3, "TXT001"), ("outline", 4, "EP002"), ("summary", 3, "SUM001"),
])
def test_copied_episode_file_rejected_by_its_snapshot_id(project, kind, wrong, expected):
    pr = Project(project)
    destination = pr.ep_path(kind, 2 if kind == "outline" else 1)
    destination.write_bytes(pr.ep_path(kind, wrong).read_bytes())
    with pytest.raises(StudioError, match=destination.name + ".*" + expected):
        build_pack(pr, 2)


@pytest.mark.parametrize("rel, code", [("前情/截至第003集.md", "HIST003"), ("前情/全剧前情.md", "PREV")])
@pytest.mark.parametrize("change", ["同版手改", "只升修订号", "缺少依据"])
def test_compact_recap_rechecks_every_source(project, rel, code, change):
    pr = Project(project)
    stamp = history_info(pr, 3)
    head = f"【校验:{code}-r1】\n截至集：3\n"
    write_text(project, rel, head + stamp + "\n旧的压缩结局")
    fresh = build_pack(pr, 4)
    assert sections(fresh.text)["五、前情"] == "旧的压缩结局"
    assert {str(e.checksum) for e in fresh.manifest} >= {"SUM001-r1", "SUM002-r1", "SUM003-r1"}
    summary = pr.ep_path("summary", 1)
    original = summary.read_text(encoding="utf-8")
    if change == "同版手改":
        summary.write_text(original + "改写的结局", encoding="utf-8")
    elif change == "只升修订号":
        summary.write_text(original.replace("SUM001-r1", "SUM001-r2"), encoding="utf-8")
    else:
        write_text(project, rel, head + "旧的压缩结局")
    fallback = build_pack(pr, 4)
    assert "旧的压缩结局" not in fallback.text
    assert rel not in {e.rel for e in fallback.manifest}
    assert any("摘要依据" in warning for warning in fallback.warnings)
    assert "第001集摘要" in sections(fallback.text)["五、前情"]
    if change != "缺少依据":
        assert history_info(pr, 3) != stamp


def test_history_info_uses_only_requested_normalized_summaries(project, monkeypatch):
    pr = Project(project)
    paths = [pr.ep_path("summary", n) for n in (1, 2)]
    original = [p.read_text(encoding="utf-8") for p in paths]
    paths[0].write_bytes(b"\xef\xbb\xbf" + original[0].replace("\n", "\r\n").encode("utf-8"))
    read_bytes = Path.read_bytes
    reads = []

    def counted(path):
        reads.append(path)
        return read_bytes(path)

    monkeypatch.setattr(Path, "read_bytes", counted)
    full_hashes = b"".join(hashlib.sha256(s.encode("utf-8")).digest() for s in original)
    assert history_info(pr, 2) == "摘要依据：sha256:" + hashlib.sha256(full_hashes).hexdigest()
    assert reads == paths
    paths[1].unlink()
    with pytest.raises(StudioError, match="第002集_摘要.md"):
        history_info(pr, 2)


def test_compact_basis_and_recent_excerpt_share_a_snapshot(project, monkeypatch):
    pr = Project(project)
    stamp = history_info(pr, 3)
    write_text(project, "前情/截至第003集.md", f"【校验:HIST003-r1】\n截至集：3\n{stamp}\n原来前情")
    target = pr.ep_path("summary", 2)
    calls = []
    read_bytes = Path.read_bytes

    def read_then_edit(path):
        source = read_bytes(path)
        if path == target:
            calls.append(path)
            if len(calls) == 1:
                path.write_bytes(source + "回写后的情节".encode("utf-8"))
        return source

    monkeypatch.setattr(Path, "read_bytes", read_then_edit)
    first = sections(build_pack(pr, 4).text)
    assert first["五、前情"] == "原来前情" and "回写后的情节" not in first["六、前两集摘要"]
    assert calls == [target]
    assert "回写后的情节" in sections(build_pack(pr, 4).text)["五、前情"]


def test_archived_recap_accepts_only_the_requested_history_id(project):
    stamp = history_info(Project(project), 2)
    write_text(project, "前情/截至第002集.md", f"【校验:HIST003-r1】\n截至集：2\n{stamp}\n第三集")
    with pytest.raises(StudioError, match="截至第002集.md.*HIST002"):
        build_pack(Project(project), 3)


def test_repair_prompt_limits_sources_and_requires_a_clean_writing_handoff():
    path = Path(__file__).resolve().parents[1] / "template/_工具/提示词/阶段2_拼资料包.md"
    text = path.read_text(encoding="utf-8")
    repair = text.split("**前情超限修复（脚本、手动都适用）**", 1)[1].split("**不能运行脚本时", 1)[0]
    assert "在写历史文件、写作包、分场或正文前停下" in repair
    assert "第 1 集连续到第 K 集" in repair and "过期的压缩正文不能用作底稿" in repair
    assert "开始读摘要之前" in repair and "写入前" in repair and "history-info K" in repair
    assert "手动模式无法复算摘要指纹" in repair and "新对话开始" in repair


def test_contradictory_cutoffs_fail_before_rendering_later_history(project):
    write_text(project, "前情/全剧前情.md", "【校验:PREV-r4】\n截至集：3\n旧文\n截至集：4\n未来结局")
    with pytest.raises(StudioError, match="全剧前情.md.*截至集"):
        build_pack(Project(project), 4)


@pytest.mark.parametrize("bad", ["无日期", "旧友(1)、旧友(3)"])
def test_malformed_or_duplicate_knowledge_never_passes_through(project, bad):
    path = project / "设定/秘密.md"
    path.write_text(path.read_text(encoding="utf-8").replace("王芳(1)", bad), encoding="utf-8")
    with pytest.raises(StudioError, match=r"秘密.md.*S02.*知情"):
        build_pack(Project(project), 2)


def test_pack_cli_rejects_redirected_output_directory(project, tmp_path, capsys):
    from studio import main

    outside = tmp_path / "作品外"
    outside.mkdir()
    (project / "写作包").symlink_to(outside, target_is_directory=True)
    assert main(["--root", str(project), "pack", "4"]) == 2
    assert "项目" in capsys.readouterr().err
    assert not list(outside.iterdir())


def test_sources_parsed_and_hashed_from_same_read(project, monkeypatch):
    path = project / "人物/李华.md"
    first = path.read_text(encoding="utf-8").replace("先别急", "第一版")
    path.write_bytes(b"\xef\xbb\xbf" + first.replace("\n", "\r\n").encode("utf-8"))
    reads = {}
    read_bytes = Path.read_bytes

    def read_then_edit(p):
        data = read_bytes(p)
        reads[p] = reads.get(p, 0) + 1
        if p == path and reads[p] == 1:
            p.write_text(first.replace("第一版", "第二版"), encoding="utf-8")
        return data

    monkeypatch.setattr(Path, "read_bytes", read_then_edit)
    result = build_pack(Project(project), 4)
    assert "第一版" in sections(result.text)["四、出场人物"]
    entry = next(e for e in result.manifest if e.rel == "人物/李华.md")
    assert entry.sha == hashlib.sha256(first.encode("utf-8")).hexdigest()[:12]
    assert set(reads.values()) == {1}

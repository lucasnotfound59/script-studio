import pytest

from studio_core.mdtools import Checksum, StudioError
from studio_core.project import Project


def test_overview_parses_mixed_separators(project):
    ov = Project(project).overview()
    assert ov[2].cast == ["李华", "王芳"] and ov[2].foreshadow == ["F01", "F02"]
    assert ov[1].title == "雾起" and ov[1].scenes == ["码头"]


def test_character_log_and_sections(project):
    c = Project(project).character("李华")
    assert c.checksum == Checksum("R-LIHUA", "r2")
    assert c.log == [(1, "与张明结识"), (3, "右臂受伤")]
    assert "台词" not in c.fixed
    assert "先别急" in c.samples


def test_missing_characters_reported_together(project):
    with pytest.raises(StudioError) as e:
        Project(project).characters(["李华", "赵六", "孙七"])
    assert "赵六" in str(e.value) and "孙七" in str(e.value)


def test_missing_single_character_names_person(project):
    with pytest.raises(StudioError) as e:
        Project(project).character("赵六")
    assert "赵六" in str(e.value)


def test_template_files_skipped(project):
    assert "_人物卡模板" not in [p.stem for p in Project(project).character_files()]


def test_written_episodes_and_secrets(project):
    pr = Project(project)
    assert pr.written_episodes() == [1, 2, 3]
    assert [(s.id, s.related, s.reveal) for s in pr.secrets()] == [
        ("S01", ["张明", "李华"], 4),
        ("S02", ["王芳", "李华"], 6),
    ]


def test_foreshadows_config_rules_and_paths(project):
    pr = Project(project)
    f = pr.foreshadows()
    assert (f["F02"].planted, f["F02"].payoff, f["F02"].status) == (2, 6, "已埋")
    assert pr.config()["剧名"] == "雾港"
    assert "禁止出海" in pr.world_hard_rules() and "## " not in pr.world_hard_rules()
    assert pr.ep_path("scenes", 5) == project / "分集大纲" / "第005集_分场.md"
    assert pr.ep_path("summary", 12) == project / "前情" / "第012集_摘要.md"
    with pytest.raises(StudioError):
        pr.ep_path("bogus", 1)


def test_bad_number_raises_with_file_and_line(project):
    p = project / "伏笔.md"
    p.write_text(p.read_text(encoding="utf-8").replace("| 1 | 4 |", "| x | 4 |"), encoding="utf-8")
    with pytest.raises(StudioError) as e:
        Project(project).foreshadows()
    assert "伏笔.md" in str(e.value) and "x" in str(e.value)


def test_studio_error_reexported_from_package():
    import studio_core
    from studio_core import mdtools

    assert studio_core.StudioError is mdtools.StudioError


@pytest.mark.parametrize("rel, loader, header, duplicate", [
    ("分集大纲/总览.md", "overview", "出场人物", "1"),
    ("伏笔.md", "foreshadows", "埋设集", "F01"),
    ("设定/秘密.md", "secrets", "计划揭晓集", "S01"),
])
def test_tables_reject_missing_header_and_duplicate_key(project, rel, loader, header, duplicate):
    path = project / rel
    original = path.read_text(encoding="utf-8")
    load = getattr(Project(project), loader)
    path.write_text(original.replace(header, "误改"), encoding="utf-8")
    with pytest.raises(StudioError, match=path.name + ".*表头.*" + header):
        load()
    first = next(line for line in original.splitlines() if line.startswith(f"| {duplicate} |"))
    if loader == "overview":
        first = first.replace("| 1 |", "| 01 |", 1)
    path.write_text(original + first + "\n", encoding="utf-8")
    with pytest.raises(StudioError, match=path.name + ".*重复.*" + duplicate):
        load()


def test_data_row_with_lost_cell_fails_with_filename(project):
    path = project / "设定/秘密.md"
    path.write_text(path.read_text(encoding="utf-8").replace(" | 张明(1)", ""), encoding="utf-8")
    with pytest.raises(StudioError, match=r"秘密.md.*S01"):
        Project(project).secrets()


@pytest.mark.parametrize("rel, loader, first_key", [
    ("分集大纲/总览.md", "overview", "1"),
    ("伏笔.md", "foreshadows", "F01"),
    ("设定/秘密.md", "secrets", "S01"),
])
def test_detached_rows_cannot_turn_data_into_an_empty_table(project, rel, loader, first_key):
    path = project / rel
    header, row = path.read_text(encoding="utf-8").split(f"| {first_key} |", 1)
    load = getattr(Project(project), loader)
    path.write_text(header + "\n" + f"| {first_key} |" + row, encoding="utf-8")
    with pytest.raises(StudioError, match=path.name + ".*断开.*" + first_key):
        load()
    path.write_text(header + "\n表格尚待填写。\n", encoding="utf-8")
    assert not load()


def test_fenced_secret_table_ignored_but_real_detached_row_rejected(project):
    path = project / "设定/秘密.md"
    original = path.read_text(encoding="utf-8")
    intro, table = original.split("\n\n", 1)
    example = f"  ~~~~markdown\n{table}~~~\n| S01 | 示例行 |\n  ~~~~~"
    text = f"{intro}\n\n{example}\n\n{table}"
    path.write_text(text, encoding="utf-8")
    pr = Project(project)
    assert [secret.id for secret in pr.secrets()] == ["S01", "S02"]

    detached = "| S03 | 真正的断行 | 李华 | — | 8 |"
    path.write_text(text + "\n" + detached + "\n", encoding="utf-8")
    with pytest.raises(StudioError, match=rf"秘密.md 第{len(text.splitlines()) + 2}行与主表断开：.*S03"):
        pr.secrets()


@pytest.mark.parametrize("rel, heading", [("人物/李华.md", "状态日志"), ("设定/世界观与主线.md", "硬规则")])
def test_required_section_renamed_reports_path_and_heading(project, rel, heading):
    path = project / rel
    path.write_text(path.read_text(encoding="utf-8").replace("## " + heading, "## 改名"), encoding="utf-8")
    pr = Project(project)
    with pytest.raises(StudioError, match=path.name + ".*" + heading):
        if rel.startswith("人物"):
            pr.character("李华")
        else:
            pr.world_hard_rules()


def test_project_paths_reject_traversal_absolute_and_external_links(project, tmp_path):
    pr = Project(project)
    external = tmp_path / "外部"
    external.mkdir()
    (project / "写作包").symlink_to(external, target_is_directory=True)
    (project / "人物/外部.md").symlink_to(external / "不存在.md")
    for rel in ["../外部", str(external), "C:/外部", r"..\外部", "人物/外部.md"]:
        with pytest.raises(StudioError, match="项目"):
            pr.path(rel)
    with pytest.raises(StudioError, match="项目"):
        pr.ep_path("pack", 4)
    with pytest.raises(StudioError, match="项目"):
        pr.character("外部")


def test_project_paths_preserve_internal_symlink_spelling(project, monkeypatch):
    monkeypatch.chdir(project.parent)
    pr = Project(project.relative_to(project.parent))
    (project / "人物别名").symlink_to("人物", target_is_directory=True)
    path = pr.path("人物别名/李华.md")
    assert path.relative_to(pr.root).as_posix() == "人物别名/李华.md"
    assert path.is_file()

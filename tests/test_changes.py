import os
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import write_text
from studio_core import changes, fsops, mdtools
from studio_core.changes import Change, accept_changes, check_changes, preview_acceptance
from studio_core.mdtools import Checksum, StudioError, bump_revision, parse_checksum
from studio_core.project import Project


def test_first_run_records_all_as_new(project):
    ch = check_changes(Project(project))
    assert all(c.kind == "新文件" for c in ch) and len(ch) >= 15
    assert [c.rel for c in ch] == sorted(c.rel for c in ch)
    assert check_changes(Project(project)) == []


def test_manual_edit_bumps_and_flags(project):
    check_changes(Project(project))
    p = project / "人物/李华.md"
    p.write_text(p.read_text(encoding="utf-8") + "\n编剧手改\n", encoding="utf-8")
    ch = check_changes(Project(project))
    assert ch == [Change("人物/李华.md", "手动修改", True)]
    assert parse_checksum(p.read_text(encoding="utf-8")) == Checksum("R-LIHUA", "r3")
    assert check_changes(Project(project)) == []


def test_agent_edit_is_update(project):
    check_changes(Project(project))
    bump_revision(project / "伏笔.md")
    assert check_changes(Project(project)) == [Change("伏笔.md", "已更新", False)]


def test_dry_run_changes_nothing(project):
    check_changes(Project(project))
    p = project / "正文/第003集.md"
    p.write_text(p.read_text(encoding="utf-8") + "x", encoding="utf-8")
    before = p.read_text(encoding="utf-8")
    table = (project / "_工具/指纹.md").read_text(encoding="utf-8")
    assert check_changes(Project(project), dry_run=True)[0].kind == "手动修改"
    assert p.read_text(encoding="utf-8") == before
    assert (project / "_工具/指纹.md").read_text(encoding="utf-8") == table


def test_deleted_and_headerless(project):
    check_changes(Project(project))
    (project / "前情/第001集_摘要.md").unlink()
    write_text(project, "设定/草稿.md", "没有校验码")
    kinds = {c.rel: c.kind for c in check_changes(Project(project))}
    assert kinds == {"前情/第001集_摘要.md": "已删除", "设定/草稿.md": "缺少校验码"}
    assert "前情/第001集_摘要.md" not in (project / "_工具/指纹.md").read_text(encoding="utf-8")


def test_skips_template_and_readme(project):
    write_text(project, "正文/说明.md", "说明")
    write_text(project, "人物/_模板.md", "模板")
    assert not any("说明" in c.rel or "_模板" in c.rel for c in check_changes(Project(project)))


def test_keeps_text_above_table_and_creates_missing_file(project):
    f = project / "_工具/指纹.md"
    f.write_text("# 指纹\n\n" + f.read_text(encoding="utf-8"), encoding="utf-8")
    check_changes(Project(project))
    assert f.read_text(encoding="utf-8").startswith("# 指纹\n\n| 文件 | 校验码 | 哈希 |")
    f.unlink()
    check_changes(Project(project))
    assert f.read_text(encoding="utf-8").startswith("| 文件 | 校验码 | 哈希 |")


CARD = "人物/李华.md"
SCRIPT = Path(changes.__file__).resolve().parents[1] / "studio.py"


def edit(project, rel=CARD):
    path = project / rel
    with path.open("ab") as stream:
        stream.write("\n编剧手改\n".encode())
    return path.read_bytes()


def revision_backups(path):
    return sorted((path.parent / "_升版备份" / path.name).glob("*.bak"))


def test_validates_all_inputs_before_first_write(project):
    pr = Project(project)
    check_changes(pr)
    table = project / changes.FINGERPRINT_REL
    baseline = table.read_bytes()
    card = edit(project)
    late = project / "设定/项目配置.md"
    valid = late.read_bytes()
    late.write_bytes(valid.decode().encode("gb18030"))
    with pytest.raises(StudioError, match="项目配置.md.*UTF-8"):
        check_changes(pr)
    assert (project / CARD).read_bytes() == card
    assert table.read_bytes() == baseline
    late.write_bytes(valid)
    assert check_changes(pr) == [Change(CARD, "手动修改", True)]


@pytest.mark.parametrize("failure_at", [1, 2, 3, 4])
def test_retry_each_atomic_write_reports_both_human_edits(project, monkeypatch, failure_at):
    pr = Project(project)
    check_changes(pr)
    rels = [CARD, "正文/第003集.md"]
    expected = [Change(rel, "手动修改", True) for rel in rels]
    originals = {rel: edit(project, rel) for rel in rels}
    queue = (project / "进度.md").read_bytes()
    writes = []

    def fail_replace(tmp, dest, expected):
        writes.append(dest)
        if len(writes) == failure_at:
            raise OSError("模拟替换失败")
        tmp.replace(dest)

    with monkeypatch.context() as patch:
        patch.setattr(fsops, "_replace", fail_replace)
        with pytest.raises(StudioError, match="无法写入"):
            check_changes(pr)
    assert len(writes) == failure_at
    assert not list(project.rglob("*.tmp"))
    snapshot = {rel: (project / rel).read_bytes() for rel in [*rels, changes.FINGERPRINT_REL]}
    assert check_changes(pr, dry_run=True) == expected
    assert snapshot == {rel: (project / rel).read_bytes() for rel in snapshot}
    assert check_changes(pr) == expected
    for rel, raw in originals.items():
        checksum = parse_checksum(raw.decode())
        next_revision = f"r{int(checksum.rev[1:]) + 1}".encode()
        assert (project / rel).read_bytes() == raw.replace(checksum.rev.encode(), next_revision, 1)
    assert (project / "进度.md").read_bytes() == queue
    assert check_changes(pr) == []


def test_process_exit_then_more_edits_and_concurrent_retries(project):
    pr = Project(project)
    check_changes(pr)
    edit(project)
    # 真正退出时跳过 Python 的 finally，锁及磁盘上的恢复记录仍然可用。
    code = """
import os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from studio_core import changes, mdtools
from studio_core.project import Project
link = os.link
def interrupt(source, dest, **kwargs):
    link(source, dest, **kwargs)
    if dest.name == '李华.md' and source.name == '修订稿':
        os._exit(37)
mdtools.os.link = interrupt
changes.check_changes(Project(Path(sys.argv[2])))
"""
    crashed = subprocess.run([sys.executable, "-c", code, str(SCRIPT.parent), str(project)], timeout=10)
    assert crashed.returncode == 37
    after_crash = edit(project)
    assert "R-LIHUA-r3" in after_crash.decode()
    cmd = [sys.executable, str(SCRIPT), "--root", str(project), "check-changes"]
    workers = [subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(4)]
    outputs = [p.communicate(timeout=10) for p in workers]
    assert all(p.returncode == 0 for p in workers), outputs
    assert sum(out.decode().count("手动修改：" + CARD) for out, _ in outputs) == 1
    assert (project / CARD).read_bytes() == after_crash.replace(b"R-LIHUA-r3", b"R-LIHUA-r4", 1)
    assert check_changes(pr) == []


def test_edit_while_preparing_writes_is_retained_on_retry(project, monkeypatch):
    pr = Project(project)
    check_changes(pr)
    first = edit(project)
    latest = first + "又补了一句。".encode()
    card = project / CARD
    write = changes.atomic_write

    def edit_after_prepare(path, data):
        write(path, data)
        if path == project / changes.FINGERPRINT_REL:
            card.write_bytes(latest)

    with monkeypatch.context() as patch:
        patch.setattr(changes, "atomic_write", edit_after_prepare)
        with pytest.raises(StudioError, match="已被修改"):
            check_changes(pr)
    assert card.read_bytes() == latest
    assert check_changes(pr) == [Change(CARD, "手动修改", True)]
    assert card.read_bytes() == latest.replace(b"R-LIHUA-r2", b"R-LIHUA-r3", 1)


def test_table_selection_and_surrounding_bytes(project):
    table = project / changes.FINGERPRINT_REL
    before = (
        "\ufeff# 登记\r\n\r\n| 备注 | 作者 |\r\n|---|---|\r\n| 保留 | 编剧 |\r\n\r\n"
        "~~~markdown\r\n| 文件 | 校验码 | 哈希 |\r\n|---|---|---|\r\n~~~\r\n\r\n"
    ).encode()
    after = "\r\n| 其他 |\r\n|---|\r\n| 原样保留 |".encode()
    table.write_bytes(before + table.read_bytes().replace(b"\n", b"\r\n") + after)
    check_changes(Project(project))
    edit(project)
    assert check_changes(Project(project)) == [Change(CARD, "手动修改", True)]
    assert table.read_bytes().startswith(before + "| 文件 | 校验码 | 哈希 |\r\n".encode())
    assert table.read_bytes().endswith(after)


@pytest.mark.parametrize("rel", [CARD, "人物/外部目录", changes.FINGERPRINT_REL])
def test_rejects_external_symlinks_before_writing(project, tmp_path, rel):
    check_changes(Project(project))
    edited = edit(project)
    link = project / rel
    outside = tmp_path / "外部"
    if link.exists():
        outside.write_bytes(link.read_bytes())
        link.unlink()
    else:
        outside.mkdir()
        (outside / "其他.md").write_bytes(edited)
    link.symlink_to(outside, target_is_directory=outside.is_dir())
    before = outside.read_bytes() if outside.is_file() else None
    with pytest.raises(StudioError, match="项目目录外|符号链接"):
        check_changes(Project(project))
    assert (project / CARD).read_bytes() == edited
    if before is not None:
        assert outside.read_bytes() == before
    assert link.is_symlink()


def test_fingerprint_symlink_cannot_replace_queue(project):
    table = project / changes.FINGERPRINT_REL
    queue = project / "进度.md"
    before = queue.read_bytes()
    table.unlink()
    table.symlink_to(queue)
    with pytest.raises(StudioError, match="重定向|符号链接"):
        check_changes(Project(project))
    assert table.is_symlink() and queue.read_bytes() == before


def test_duplicate_or_damaged_fingerprints_do_not_replace_baseline(project):
    pr = Project(project)
    check_changes(pr)
    table = project / changes.FINGERPRINT_REL
    valid = table.read_text(encoding="utf-8")
    card = edit(project)
    for invalid in (valid + valid.splitlines()[-1] + "\n", valid.replace("校验码", "修订号", 1)):
        table.write_text(invalid, encoding="utf-8")
        with pytest.raises(StudioError, match="指纹.md"):
            check_changes(pr)
        assert table.read_text(encoding="utf-8") == invalid
        assert (project / CARD).read_bytes() == card


@pytest.mark.parametrize("separator", ["|", "\n", "\r", "\v", "\f", "\x1c", "\x1d", "\x1e", "\x85", "\u2028", "\u2029"])
def test_unrepresentable_filename_rejected_before_any_write(project, separator):
    write_text(project, "人物/错误" + separator + "姓名.md", "【校验:R-X-r1】\n")
    baseline = (project / changes.FINGERPRINT_REL).read_bytes()
    files = set(project.rglob("*"))
    with pytest.raises(StudioError, match="文件名无法写入指纹表"):
        check_changes(Project(project))
    assert set(project.rglob("*")) == files
    assert (project / changes.FINGERPRINT_REL).read_bytes() == baseline


@pytest.mark.parametrize("when", ["领取之前", "领取之后"])
def test_writer_saving_at_claim_or_publish_never_loses_bytes(project, monkeypatch, when):
    pr = Project(project)
    check_changes(pr)
    card = project / CARD
    original = edit(project)
    latest = original + "这次保存必须留下。".encode()
    native_rename = mdtools.os.rename
    native_link = mdtools.os.link

    def rename(src, dst):
        if when == "领取之前" and src == card:
            card.write_bytes(latest)
        return native_rename(src, dst)

    def link(src, dst, **kwargs):
        if when == "领取之后" and src.name == "修订稿" and dst == card:
            card.write_bytes(latest)
        return native_link(src, dst, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(mdtools.os, "rename", rename)
        patch.setattr(mdtools.os, "link", link)
        with pytest.raises(StudioError, match="修改|另存"):
            check_changes(pr)
    assert card.read_bytes() == latest
    if when == "领取之后":
        assert [p.read_bytes() for p in revision_backups(card)] == [original]
    assert check_changes(pr) == [Change(CARD, "手动修改", True)]
    assert card.read_bytes() == latest.replace(b"R-LIHUA-r2", b"R-LIHUA-r3", 1)


def test_process_exit_after_claim_is_read_only_until_explicit_recovery(project):
    pr = Project(project)
    check_changes(pr)
    original = edit(project)
    code = """
import os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from studio_core import changes
from studio_core.project import Project
rename = os.rename
def interrupt(src, dest):
    rename(src, dest)
    if dest.name == '原稿':
        os._exit(37)
os.rename = interrupt
changes.check_changes(Project(Path(sys.argv[2])))
"""
    result = subprocess.run([sys.executable, "-c", code, str(SCRIPT.parent), str(project)], timeout=10)
    assert result.returncode == 37 and not (project / CARD).exists()
    found, token = preview_acceptance(pr)
    assert found == [Change(CARD, "手动修改", True)]
    for _ in range(2):
        with pytest.raises(StudioError, match="手动修改"):
            accept_changes(pr, token)
        assert not (project / CARD).exists()
    assert check_changes(pr) == found
    assert (project / CARD).read_bytes() == original.replace(b"R-LIHUA-r2", b"R-LIHUA-r3", 1)
    assert not list(project.rglob(".studio-revision-*"))


def test_acceptance_token_rejects_stale_preview_and_only_accepts_seen_content(project):
    pr = Project(project)
    table = project / changes.FINGERPRINT_REL
    baseline = table.read_bytes()
    paths = set(project.rglob("*"))
    new, first = preview_acceptance(pr)
    assert new and len(first) == 64
    with pytest.raises(StudioError, match="令牌"):
        accept_changes(pr, None)
    edit(project)
    with pytest.raises(StudioError, match="预览已过期"):
        accept_changes(pr, first)
    assert table.read_bytes() == baseline and set(project.rglob("*")) == paths
    _, current = preview_acceptance(pr)
    assert current != first
    accept_changes(pr, current)
    assert preview_acceptance(pr)[0] == []
    bump_revision(project / CARD)
    _, revision = preview_acceptance(pr)
    edit(project)
    with pytest.raises(StudioError, match="预览已过期"):
        accept_changes(pr, revision)
    assert preview_acceptance(pr)[0] == [Change(CARD, "已更新", False)]


def test_rejected_acceptance_preserves_all_findings_until_explicit_check(project):
    pr = Project(project)
    check_changes(pr)
    edited = edit(project)
    deleted = "前情/第001集_摘要.md"
    (project / deleted).unlink()
    write_text(project, "设定/草稿.md", "缺少校验码")
    baseline = (project / changes.FINGERPRINT_REL).read_bytes()
    findings, token = preview_acceptance(pr)
    assert {x.kind for x in findings} == {"手动修改", "已删除", "缺少校验码"}
    for supplied in (None, token, token):
        with pytest.raises(StudioError, match="手动修改"):
            accept_changes(pr, supplied)
        assert preview_acceptance(pr) == (findings, token)
        assert (project / CARD).read_bytes() == edited
        assert (project / changes.FINGERPRINT_REL).read_bytes() == baseline
    assert check_changes(pr) == findings


def test_accepted_baseline_comes_from_verified_snapshot(project, monkeypatch):
    pr = Project(project)
    _, token = preview_acceptance(pr)
    publish = changes.atomic_write

    def writer_at_publish(path, data):
        edit(project)
        publish(path, data)

    monkeypatch.setattr(changes, "atomic_write", writer_at_publish)
    accept_changes(pr, token)
    assert preview_acceptance(pr)[0] == [Change(CARD, "手动修改", True)]


def test_save_through_already_open_handle_during_publish_is_preserved(project, monkeypatch):
    pr = Project(project)
    check_changes(pr)
    card = project / CARD
    original = edit(project)
    addition = "编辑器仍持有原稿，追加了这一句。".encode()
    link = mdtools.os.link
    with card.open("ab") as editor:
        def save_then_publish(src, dst, **kwargs):
            if src.name == "修订稿" and dst == card:
                editor.write(addition)
                editor.flush()
            return link(src, dst, **kwargs)

        monkeypatch.setattr(mdtools.os, "link", save_then_publish)
        with pytest.raises(StudioError, match="两份内容均已保留"):
            check_changes(pr)
    assert [p.read_bytes() for p in revision_backups(card)] == [original + addition]


def test_late_save_to_original_inode_survives_successful_scans(project):
    pr = Project(project)
    check_changes(pr)
    card = project / CARD
    original = edit(project)
    with card.open("ab") as editor:
        assert check_changes(pr) == [Change(CARD, "手动修改", True)]
        first, = revision_backups(card)
        assert first.name.startswith("r2-")
        assert os.path.samestat(first.stat(), os.fstat(editor.fileno()))
        assert card.read_bytes() == original.replace(b"R-LIHUA-r2", b"R-LIHUA-r3", 1)
        later = edit(project)
        assert check_changes(pr) == [Change(CARD, "手动修改", True)]
        addition = "很久以后才保存的台词。".encode()
        editor.write(addition)
        editor.flush()
        assert first.read_bytes() == original + addition
    second, = [p for p in revision_backups(card) if p != first]
    assert second.name.startswith("r3-") and second.read_bytes() == later
    assert check_changes(pr) == []
    assert first.read_bytes() == original + addition


def test_staging_and_backup_directories_are_excluded_from_tracked_walk(project):
    pr = Project(project)
    check_changes(pr)
    for folder in (mdtools.revision_dir(project / "人物/临时.md"), project / "人物/_升版备份"):
        folder.mkdir()
        (folder / "不可读|原稿.md").write_bytes(b"\xff")
    assert check_changes(pr) == []
    assert preview_acceptance(pr)[0] == []


def test_archive_redirection_is_rejected_without_disclosing_paths(project, tmp_path):
    pr = Project(project)
    check_changes(pr)
    original = edit(project)
    outside = tmp_path / "外部目录"
    outside.mkdir()
    (project / "人物/_升版备份").symlink_to(outside, target_is_directory=True)
    with pytest.raises(StudioError, match="符号链接") as error:
        check_changes(pr)
    assert str(tmp_path) not in str(error.value)
    assert original == (project / CARD).read_bytes()
    assert not list(outside.iterdir())


def test_finish_retry_after_queue_conflict_uses_same_reviewed_token(project):
    from datetime import datetime
    from studio_core import queue

    pr = Project(project)
    queue.claim(pr, "2-4", datetime.now())
    found, reviewed = preview_acceptance(pr)
    assert found
    queue_path = project / "进度.md"
    extra = "\n编剧补充的备注\n".encode()

    def accept_then_edit_queue():
        accept_changes(pr, reviewed)
        with queue_path.open("ab") as editor:
            editor.write(extra)

    def finish(token):
        return queue.finish(pr, "2-4", "继续", before_finish=lambda: accept_changes(pr, token))

    with pytest.raises(StudioError, match="已被修改"):
        queue.finish(pr, "2-4", "继续", before_finish=accept_then_edit_queue)
    assert preview_acceptance(pr) == ([], reviewed)
    before_retry = queue_path.read_bytes()
    with pytest.raises(StudioError, match="验收令牌"):
        finish(None)
    assert queue_path.read_bytes() == before_retry
    assert finish(reviewed).status == queue.STATUS_DONE
    assert extra in queue_path.read_bytes()

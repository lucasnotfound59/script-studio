from pathlib import Path

import pytest

from studio_core.mdtools import (
    Checksum,
    StudioError,
    body_chars,
    bump_revision,
    parse_checksum,
    parse_kv_list,
    parse_table,
    read_text,
    sha12,
    split_names,
)

SAMPLE = Path(__file__).resolve().parent / "fixtures" / "sample_project"


def test_read_text_strips_bom_and_crlf(tmp_path):
    p = tmp_path / "a.md"; p.write_bytes("﻿【校验:R-A-r1】\r\n正文\r\n".encode("utf-8"))
    assert read_text(p) == "【校验:R-A-r1】\n正文\n"


def test_read_text_non_utf8_is_user_error(tmp_path):
    p = tmp_path / "gbk.md"; p.write_bytes("【校验:R-A-r1】\n中文正文".encode("gbk"))
    with pytest.raises(StudioError) as exc:
        read_text(p)
    assert "gbk.md" in str(exc.value) and "UTF-8" in str(exc.value)
    assert str(tmp_path) not in str(exc.value)


def test_parse_checksum_variants():
    assert parse_checksum("【校验:R-LIHUA-r3】\n...") == Checksum("R-LIHUA", "r3")
    assert parse_checksum("【校验:P-WRITE-v1.0】") == Checksum("P-WRITE", "v1.0")
    assert parse_checksum("没有校验码") is None


def test_checksum_str():
    assert str(Checksum("R-A", "r3")) == "R-A-r3"


def test_parse_checksum_only_first_line():
    assert parse_checksum("正文\n【校验:R-A-r1】") is None


def test_bump_revision(tmp_path):
    p = tmp_path / "a.md"; p.write_text("【校验:R-A-r3】\n内容\n", encoding="utf-8")
    assert bump_revision(p) == Checksum("R-A", "r4")
    assert p.read_text(encoding="utf-8") == "【校验:R-A-r4】\n内容\n"


def test_atomic_revision_keeps_original_bytes_on_failure(tmp_path, monkeypatch):
    from studio_core import fsops

    path = tmp_path / "修订.md"
    raw = "\ufeff【校验:R-A-r3】  \r\n内容\r\n  【校验:R-A-r3】".encode()
    path.write_bytes(raw)

    def fail_replace(tmp, dest, expected):
        assert dest.name == "修订稿" and dest.parent.parent == tmp_path
        assert tmp.read_bytes() == raw.replace(b"r3", b"r4", 1)
        raise OSError("模拟写入失败")

    with monkeypatch.context() as patch:
        patch.setattr(fsops, "_replace", fail_replace)
        with pytest.raises(StudioError, match="无法写入"):
            bump_revision(path)
    assert list(tmp_path.iterdir()) == [path] and path.read_bytes() == raw
    assert bump_revision(path) == Checksum("R-A", "r4")
    assert path.read_bytes() == raw.replace(b"r3", b"r4", 1)


def test_bump_revision_without_header_raises(tmp_path):
    p = tmp_path / "a.md"; p.write_text("内容", encoding="utf-8")
    with pytest.raises(StudioError): bump_revision(p)


def test_bump_revision_rejects_prompt_version(tmp_path):
    p = tmp_path / "a.md"; p.write_text("【校验:P-WRITE-v1.0】\n", encoding="utf-8")
    with pytest.raises(StudioError): bump_revision(p)


def test_parse_table_and_split_names():
    rows = parse_table(read_text(SAMPLE / "分集大纲/总览.md"), ["集", "标题", "出场人物", "关联伏笔", "场景"])
    assert [r["集"] for r in rows] == ["1", "2", "3", "4"]
    assert split_names(rows[1]["出场人物"]) == ["李华", "王芳"]
    assert split_names("李华, 张明／王芳") == ["李华", "张明", "王芳"]
    assert split_names("—") == []
    assert split_names("") == []


def test_parse_table_skips_other_tables_and_missing():
    text = "| a | b |\n|---|---|\n| 1 | 2 |\n\n| 集 | 标题 |\n|---|---|\n| 1 |  雾起 |\n"
    assert parse_table(text, ["集", "标题"]) == [{"集": "1", "标题": "雾起"}]
    assert parse_table(text, ["x"]) == []


def test_parse_kv_list_both_colons():
    assert parse_kv_list("- 剧名：雾港\n- 集数: 6\n- 严格模式：\n") == {"剧名": "雾港", "集数": "6", "严格模式": ""}


def test_sha12_ignores_bom_and_crlf(tmp_path):
    a = tmp_path / "a.md"; b = tmp_path / "b.md"
    a.write_bytes("x\ny\n".encode()); b.write_bytes("﻿x\r\ny\r\n".encode())
    assert sha12(a) == sha12(b) and len(sha12(a)) == 12


def test_body_chars_skips_checksum_line_and_whitespace():
    assert body_chars("【校验:R-A-r1】\n你 好\n\n世界\n") == 4
    assert body_chars("无校验码 ab") == 6


def test_sample_project_basics():
    cfg = parse_kv_list(read_text(SAMPLE / "设定/项目配置.md"))
    assert cfg["剧名"] == "雾港" and cfg["导入批次大小"] == "2"
    assert parse_checksum(read_text(SAMPLE / "人物/李华.md")) == Checksum("R-LIHUA", "r2")
    assert parse_checksum(read_text(SAMPLE / "进度.md")) is None

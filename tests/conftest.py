import shutil
from pathlib import Path

import pytest

SAMPLE = Path(__file__).resolve().parent / "fixtures" / "sample_project"


@pytest.fixture
def project(tmp_path) -> Path:
    dest = tmp_path / "proj"
    shutil.copytree(SAMPLE, dest)
    return dest


def write_text(project: Path, rel: str, s: str) -> None:
    """在项目里写一个 UTF-8 文件，自动建父目录。"""
    path = Path(project) / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(s, encoding="utf-8")


def sections(text: str) -> dict:
    """按 `## ` 标题拆分，键是去掉 `## ` 后的标题文字。"""
    result: dict = {}
    current = None
    for line in text.split("\n"):
        if line.startswith("## "):
            current = line[3:].strip()
            result[current] = []
        elif current is not None:
            result[current].append(line)
    return {k: "\n".join(v).strip() for k, v in result.items()}

"""First contact: the writer can tell the assistant has the project folder, and knows what to say."""
import re
from pathlib import Path

from studio_core.mdtools import read_text

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "template"
GUIDE = TEMPLATE / "00_编剧先看这里.txt"
SIGNAL = "【剧本工作台已连接"
NO_SKILL = "不要新建技能"


def opener(text: str) -> str:
    return next(line.strip() for line in text.splitlines() if line.strip().startswith("开始。请先读"))


def test_entry_rules_require_the_connection_line_first():
    rules = read_text(TEMPLATE / "00_先读我.md")
    section = rules.split("## 每个新对话的第一句", 1)[1].split("\n## ", 1)[0]
    assert "`【剧本工作台已连接｜<剧本文件夹的名字>｜工具 <版本号>】`" in section
    assert "`_工具/版本.md`" in section
    assert "不要把剧本内容写进技能" in section
    # It comes before the claim procedure, so it applies to every conversation.
    assert rules.index("## 每个新对话的第一句") < rules.index("## 每个对话的认领流程")
    handoff = rules.split("## 结束时怎么告诉编剧", 1)[1].split("\n## ", 1)[0]
    assert SIGNAL in handoff


def test_writer_guide_ships_in_the_folder_and_matches_readme():
    guide = GUIDE.read_text(encoding="utf-8")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert opener(guide) == opener(readme)
    words = opener(guide)
    for phrase in ("00_先读我.md", "看不到这个文件", "选中文件夹", NO_SKILL, "上传或粘贴"):
        assert phrase in words, phrase
    for text in (guide, readme):
        assert SIGNAL in text and "继续" in text
    for platform in ("Claude", "ChatGPT", "Gemini"):
        assert platform in guide
    assert "不是\"技能\"" in guide


def test_writer_guide_stays_plain_text_without_tool_talk():
    guide = GUIDE.read_text(encoding="utf-8")
    assert not re.search(r"python|studio\.py|命令行|终端", guide, re.IGNORECASE)


def test_upgrader_delivers_the_writer_guide():
    upgrader = (ROOT / "skill/scripts/update_project.py").read_text(encoding="utf-8")
    assert 'WRITER_GUIDE = "00_编剧先看这里.txt"' in upgrader
    assert "key in (WRITER_GUIDE, VERSION)" in upgrader


def test_skill_tells_the_writer_which_folder_to_select_next_time():
    skill = (ROOT / "skill/SKILL.md").read_text(encoding="utf-8")
    assert "不要自己新建或改写技能" in skill
    assert "以后每次写这部剧" in skill and "这部剧自己的文件夹" in skill and SIGNAL in skill


def test_install_paths_say_how_to_start_and_forbid_homemade_skills():
    prompt = read_text(TEMPLATE / "_工具/提示词/通用_安装技能.md")
    assert "不要自己新建、改写或拼凑一个技能" in prompt
    assert "那部剧自己的文件夹" in prompt and SIGNAL in prompt
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "装好以后怎么开始" in readme
    assert "不要自己新建、改写或拼凑技能" in readme


REPO = "https://github.com/lucasnotfound59/script-studio"
NPM = "https://www.npmjs.com/package/script-studio-workbench"


def test_both_zips_carry_the_official_repo_and_npm_addresses(tmp_path):
    import subprocess
    import sys
    import zipfile
    blank, skill = tmp_path / "blank.zip", tmp_path / "skill.zip"
    subprocess.run([sys.executable, "scripts/build_blank.py", "--output", str(blank)], cwd=ROOT, check=True)
    subprocess.run([sys.executable, "scripts/build_skill.py", "--output", str(skill)], cwd=ROOT, check=True)
    with zipfile.ZipFile(blank) as archive:
        guide = archive.read("空白剧本/00_编剧先看这里.txt").decode("utf-8")
    with zipfile.ZipFile(skill) as archive:
        entry = archive.read("script-studio/SKILL.md").decode("utf-8")
        bundled = archive.read("script-studio/assets/template/00_编剧先看这里.txt").decode("utf-8")
    for text in (guide, entry, bundled):
        assert REPO in text and NPM in text


def test_agents_pointer_carries_the_official_addresses():
    text = (TEMPLATE / "AGENTS.md").read_text(encoding="utf-8")
    assert text.startswith("先读 00_先读我.md")
    assert REPO in text and NPM in text


BLANK = REPO + "/releases/latest/download/script-studio-blank.zip"


def test_repo_agents_file_is_a_complete_setup_guide():
    text = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert opener(text) == opener(readme)
    for address in (REPO, BLANK, REPO + "/releases/latest/download/script-studio.zip", NPM):
        assert address in text, address
    for part in ("### 空白剧本", "### 安装技能", "### 升级", "### 不要做的事", "## 维护这个仓库"):
        assert part in text, part
    assert SIGNAL in text and "不要自己新建、改写或拼凑" in text and "RELEASE_MANIFESTS" in text


def test_project_agents_file_defers_to_the_entry_rules():
    text = (TEMPLATE / "AGENTS.md").read_text(encoding="utf-8")
    assert "以它为准" in text and SIGNAL in text and BLANK in text
    assert "不要自己新建、改写或拼凑技能" in text

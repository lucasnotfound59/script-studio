# 剧本工作台 内核 实施计划（计划 1/4）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做出可用的项目模板文件夹 `template/`：数据文件格式、任务队列、资料包拼装、回执、文风和改动检查脚本，以及第 1–3 阶段的全部提示词。任何 agent 只要拿到这份模板的副本，就能按流程写长集连续剧。

**Architecture:** 模板就是产品本身。脚本放在 `template/_工具/脚本/` 里，只用 Python 标准库。入口是一个命令行文件 `studio.py`，下面分若干子命令，逻辑写在 `studio_core/` 包中。提示词是 Markdown 文件，由一个 lint 测试检查结构完整。开发期用 pytest 测试，测试里用 `tests/fixtures/sample_project/` 这个固定的小项目当样本。

**Tech Stack:** Python ≥3.9（运行时只用标准库），pytest（仅开发期使用），Markdown。

**Spec:** `docs/specs/2026-11-29-script-studio-design.md`

### 整体分为 4 份计划（本文是计划 1）

| 计划 | 内容 | 依赖 |
|---|---|---|
| **1 内核（本文）** | 模板、数据格式、队列、资料包、回执、文风和改动检查、第 1–3 阶段提示词 | — |
| 2 Word 与导入 | docx 导出（修订模式、只读、页眉、说明框）、回收 Word 修改、全剧阅读本、导入的切分、提取、汇总脚本和提示词、Word 和阅读本的过期检测 | 1 |
| 3 skill 与插件 | skill 安装器（新建、导入、升级、迁移、`清单.md` 自检）、Claude 插件（命令、子助手、hooks）、发版打包脚本 | 1、2 |
| 4 示例、测试集与文档 | 示例连续剧、15 集陷阱测试集、导入测试剧本、快速上手、出问题怎么办、按设计文档第 20 节验证各平台、跨平台验收跑测；如果实测发现需要，再加入分段模式（上下半集任务和下半集资料包） | 1–3 |

## Global Constraints

- 运行时只能用 Python 3.9+ 标准库，不得引入任何第三方包。pytest 只用于开发测试。
- 所有文件按 UTF-8 读写。读取时要容忍 BOM 和 `\r\n` 换行。
- 代码、文档和模板里不得出现绝对路径。脚本默认把 `Path(__file__).resolve().parents[2]` 当作项目根目录，也可以用 `--root` 指定。
- 文件和目录名使用设计文档第 7 节的中文名。集号统一写成三位数：`第012集`。
- 作品数据文件的第一行是 `【校验:<ID>-r<修订号>】`，提示词文件的第一行是 `【校验:P-<ID>-v<主>.<次>】`。
- 退出码：0 表示通过，1 表示检查未通过，2 表示数据或用法错误。错误提示用中文，不要直接把异常堆栈抛给用户。
- 以 `_` 开头的文件（例如 `_人物卡模板.md`）和名为 `说明.md` 的文件不算作品数据，所有加载器和扫描都要跳过它们。
- 字数上限：每集摘要 ≤800 字，全剧前情 ≤5000 字（设计文档 7.1）。超出时给警告，不报错。
- `进度.md` 和 `_工具/指纹.md` 由工具维护，不加校验码。

## Review Focus

1. 总览里列了某个出场人物，但 `人物/` 里没有这个人的卡 → 拼包要报错，并列出缺卡的人名，不能悄悄跳过（Task 4）。
2. 编剧在 Windows 记事本或 Word 里另存的文件带 BOM 或 `\r\n` → 所有解析结果都要和普通文件一致（Task 1）。
3. 人名、伏笔编号的分隔符混用（`、`、`，`、`,`、`/`），冒号混用全角和半角 → 都要能正确解析（Task 1）。
4. 拼第 1 集的资料包时，没有前两集摘要和上一集的最后一场 → 对应小节写"（无：这是第1集）"，不能报错（Task 4）。
5. 两个对话同时认领同一个任务 → 第二次 `claim` 要失败，并说明该任务正在进行中（Task 7）。

---

## 文件结构

```
script-studio/
├── pyproject.toml                      仅声明 pytest 配置（testpaths、pythonpath）
├── tests/
│   ├── conftest.py                     fixture：project（复制样本到 tmp_path）
│   ├── fixtures/sample_project/        样本项目（Task 1 定义内容）
│   ├── test_mdtools.py  test_project.py  test_style.py  test_pack.py
│   ├── test_receipt.py  test_changes.py  test_queue.py  test_cli.py
│   ├── test_template.py                模板可被加载器解析
│   └── test_prompts.py                 提示词 lint
└── template/                           交付给编剧的项目骨架
    ├── 00_先读我.md  进度.md  AGENTS.md  CLAUDE.md  GEMINI.md
    ├── 设定/ 人物/ 分集大纲/ 文风/ 前情/ 伏笔.md
    ├── 写作包/ 正文/ 审稿/ Word审阅稿/ 导入原件/   （各放一个 说明.md）
    ├── _工具/
    │   ├── 版本.md  指纹.md
    │   ├── 提示词/*.md
    │   └── 脚本/
    │       ├── studio.py               命令行入口
    │       └── studio_core/
    │           ├── __init__.py         StudioError
    │           ├── mdtools.py          文本、校验码、表格、键值、人名拆分、哈希
    │           ├── project.py          各类数据文件的加载器
    │           ├── fmt.py              剧本格式识别、分场
    │           ├── style.py            文风硬规则检查
    │           ├── pack.py             资料包拼装
    │           ├── receipt.py          回执核对
    │           ├── changes.py          改动指纹
    │           └── queue.py            进度队列
    └── _工具_我的/ 提示词/说明.md  补充规则.md
```

`pyproject.toml` 设置 `pythonpath = ["template/_工具/脚本"]`，测试里直接 `import studio_core`。

---

### Task 1: 文本工具与样本项目

**Files:**
- Create: `pyproject.toml`、`template/_工具/脚本/studio_core/__init__.py`、`template/_工具/脚本/studio_core/mdtools.py`
- Create: `tests/conftest.py`、`tests/fixtures/sample_project/**`
- Test: `tests/test_mdtools.py`

**Interfaces:**
- Produces:
  - `class StudioError(Exception)`：message 是给用户看的中文
  - `read_text(path: Path) -> str`：去掉 BOM，把 `\r\n` 换成 `\n`
  - `@dataclass(frozen=True) Checksum(id: str, rev: str)`，`str()` 返回 `f"{id}-{rev}"`。rev 形如 `r3` 或 `v1.0`
  - `parse_checksum(text: str) -> Checksum | None`：只看第一行，正则为 `^【校验:(?P<id>[A-Z0-9-]+?)-(?P<rev>r\d+|v\d+\.\d+)】\s*$`
  - `bump_revision(path: Path) -> Checksum`：把 `rN` 改成 `rN+1` 并写回；没有校验码时抛 StudioError
  - `parse_table(text: str, columns: list[str]) -> list[dict[str, str]]`：在文本里找表头单元格恰好等于 columns 的第一张 Markdown 表，跳过 `|---|` 分隔行，单元格去掉首尾空白
  - `parse_kv_list(text: str) -> dict[str, str]`：解析 `- 键：值` 和 `- 键: 值` 两种行，值可以为空
  - `split_names(cell: str) -> list[str]`：按 `、，,/／` 和空白拆分，去掉空项。`—` 或空串返回 `[]`
  - `sha12(path: Path) -> str`：对 `read_text` 的结果按 UTF-8 编码后取 sha256 前 12 位（这样 BOM 和换行差异不算改动）
  - `body_chars(text: str) -> int`：去掉第一行校验码后，统计非空白字符数

**样本项目**（`tests/fixtures/sample_project/`，剧名"雾港"，计划 6 集，已写第 1–3 集）。下面是测试依赖的确切内容，其余正文由实现者自行编写，但必须符合下面的格式：
- `设定/项目配置.md`：`【校验:CONFIG-r1】`，键值包括 剧名：雾港 / 剧种：长集连续剧 / 集数：6 / 单集时长：40分钟 / 严格模式：关 / 分段模式：关 / 阅读本自动生成间隔：5 / 导入批次大小：2
- `设定/世界观与主线.md`：`【校验:WORLD-r1】`，`## 硬规则` 下写 2 条，包含"雾港夜里禁止出海"；另有 `## 主线`
- `设定/秘密.md`：`【校验:SECRETS-r1】`，表头 `| 编号 | 内容 | 相关人物 | 知情（自第几集） | 计划揭晓集 |`，两行：`S01｜张明是卧底｜张明、李华｜张明(1)｜4` 和 `S02｜王芳留下了遗书｜王芳、李华｜王芳(1)｜6`
- `人物/李华.md`：`【校验:R-LIHUA-r2】`；`人物/张明.md`：`R-ZHANG-r1`；`人物/王芳.md`：`R-WANG-r1`。每张卡都有 `## 固定设定`、`## 台词样例`、`## 状态日志` 三节
  - 李华的日志：`- 第1集：与张明结识`、`- 第3集：右臂受伤`
  - 王芳的日志：`- 第2集：死亡`
- `人物/_人物卡模板.md`：用来验证加载器会跳过 `_` 开头的文件
- `分集大纲/总览.md`：`【校验:OVERVIEW-r1】`，表头 `| 集 | 标题 | 出场人物 | 关联伏笔 | 场景 |`，四行：
  - `1｜雾起｜李华、张明、王芳｜F01｜码头`
  - `2｜落水｜李华，王芳｜F01、F02｜码头`（故意混用分隔符）
  - `3｜余波｜李华、张明｜F02｜警局`
  - `4｜暗线｜李华、张明｜F01｜警局、码头`
- `分集大纲/第001集.md` 到 `第004集.md`：`EP001-r1` 到 `EP004-r1`
- `文风/规范.md`：`【校验:STYLE-r1】`，`## 硬规则` 下三行：`- 对白占比下限：70%`、`- 单段动作最多行数：2`、`- 每场必须有场景头：是`
- `文风/格式.md`：`【校验:FORMAT-r1】`，四行：
  - ``- 场景头：`^\d+-\d+ ` ``
  - ``- 人物行：`^人物[：:]` ``
  - ``- 动作行：`^△` ``
  - ``- 台词行：`^[^\s△：:]{1,12}[：:]` ``
- `前情/全剧前情.md`：`PREV-r3`；`前情/第001集_摘要.md` 到 `第003集_摘要.md`：`SUM001-r1` 到 `SUM003-r1`
- `伏笔.md`：`【校验:FORESHADOW-r1】`，表头 `| 编号 | 内容 | 埋设集 | 计划回收集 | 状态 |`，两行：`F01｜码头的旧怀表｜1｜4｜已埋` 和 `F02｜王芳的钥匙｜2｜6｜已埋`
- `正文/第001集.md` 到 `第003集.md`：`TXT001-r1` 到 `TXT003-r1`。第 3 集有两场，场景头分别是 `3-1 日 内 警局` 和 `3-2 夜 外 码头`。第 3 集要能通过文风硬规则检查
- `进度.md`：没有校验码。开头一行是 `下一步：请新开一个对话，说"继续"`，然后是表头 `| 任务 | 状态 | 前置 | 备注 |`，各行：
  - 1-1 立项与设定｜已完成｜—
  - 1-2 人物小传｜已完成｜1-1
  - 1-3 分集大纲｜已完成｜1-2
  - 2-1 第1集｜已完成｜1-3
  - 2-2 第2集｜已完成｜2-1
  - 2-3 第3集｜已完成｜2-2
  - 2-4 第4集｜待做｜2-3
  - 2-5 第5集｜待做｜2-4
  - 3-1 主线检查｜待做｜全部第2阶段
- `_工具/指纹.md`：只有表头 `| 文件 | 校验码 | 哈希 |`

`tests/conftest.py` 提供 fixture `project(tmp_path) -> Path`，把样本复制到 `tmp_path / "proj"` 后返回这个路径。

- [ ] **Step 1: 写失败的测试** `tests/test_mdtools.py`

```python
def test_read_text_strips_bom_and_crlf(tmp_path):
    p = tmp_path / "a.md"; p.write_bytes("﻿【校验:R-A-r1】\r\n正文\r\n".encode("utf-8"))
    assert read_text(p) == "【校验:R-A-r1】\n正文\n"

def test_parse_checksum_variants():
    assert parse_checksum("【校验:R-LIHUA-r3】\n...") == Checksum("R-LIHUA", "r3")
    assert parse_checksum("【校验:P-WRITE-v1.0】") == Checksum("P-WRITE", "v1.0")
    assert parse_checksum("没有校验码") is None

def test_bump_revision(tmp_path):
    p = tmp_path / "a.md"; p.write_text("【校验:R-A-r3】\n内容\n", encoding="utf-8")
    assert bump_revision(p) == Checksum("R-A", "r4")
    assert p.read_text(encoding="utf-8") == "【校验:R-A-r4】\n内容\n"

def test_bump_revision_without_header_raises(tmp_path):
    p = tmp_path / "a.md"; p.write_text("内容", encoding="utf-8")
    with pytest.raises(StudioError): bump_revision(p)

def test_parse_table_and_split_names():
    rows = parse_table(read_text(SAMPLE / "分集大纲/总览.md"), ["集", "标题", "出场人物", "关联伏笔", "场景"])
    assert [r["集"] for r in rows] == ["1", "2", "3", "4"]
    assert split_names(rows[1]["出场人物"]) == ["李华", "王芳"]
    assert split_names("李华, 张明／王芳") == ["李华", "张明", "王芳"]
    assert split_names("—") == []

def test_parse_kv_list_both_colons():
    assert parse_kv_list("- 剧名：雾港\n- 集数: 6\n- 严格模式：\n") == {"剧名": "雾港", "集数": "6", "严格模式": ""}

def test_sha12_ignores_bom_and_crlf(tmp_path):
    a = tmp_path / "a.md"; b = tmp_path / "b.md"
    a.write_bytes("x\ny\n".encode()); b.write_bytes("﻿x\r\ny\r\n".encode())
    assert sha12(a) == sha12(b) and len(sha12(a)) == 12
```

- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_mdtools.py -v`。预期结果：FAIL（ImportError）
- [ ] **Step 3: 实现 `mdtools.py` 和 `StudioError`，按上面的规格建好样本项目**
- [ ] **Step 4: 运行，确认测试通过**：`python3 -m pytest tests/test_mdtools.py -v`。预期结果：全部 PASS
- [ ] **Step 5: 提交**：`git add pyproject.toml template tests && git commit -m "feat(core): add markdown tools and sample project"`

---

### Task 2: 数据加载器

**Files:**
- Create: `template/_工具/脚本/studio_core/project.py`
- Test: `tests/test_project.py`

**Interfaces:**
- Consumes：Task 1 的全部接口
- Produces：
  - `@dataclass OverviewRow(ep: int, title: str, cast: list[str], foreshadow: list[str], scenes: list[str])`
  - `@dataclass Character(name: str, path: Path, checksum: Checksum, fixed: str, samples: str, log: list[tuple[int, str]])`：`fixed` 和 `samples` 是对应小节的原文；`log` 由 `- 第N集：…` 行解析而来
  - `@dataclass Foreshadow(id: str, content: str, planted: int, payoff: int, status: str)`
  - `@dataclass Secret(id: str, content: str, related: list[str], known: str, reveal: int)`
  - `class Project(root: Path)`，方法：
    - `path(rel: str) -> Path`
    - `ep_path(kind: str, n: int) -> Path`：kind 取 `"outline"` 时对应 `分集大纲/第{n:03d}集.md`；`"scenes"` 对应 `分集大纲/第{n:03d}集_分场.md`；`"summary"` 对应 `前情/第{n:03d}集_摘要.md`；`"text"` 对应 `正文/第{n:03d}集.md`；`"pack"` 对应 `写作包/第{n:03d}集.md`；`"review"` 对应 `审稿/第{n:03d}集.md`
    - `config() -> dict[str, str]`
    - `overview() -> dict[int, OverviewRow]`
    - `character(name: str) -> Character`：找不到时抛 StudioError，提示里带上人名
    - `characters(names: list[str]) -> list[Character]`：一次性收集所有缺失的人名，合并成一条 StudioError
    - `foreshadows() -> dict[str, Foreshadow]`
    - `secrets() -> list[Secret]`
    - `written_episodes() -> list[int]`：根据 `正文/` 里存在的 `第NNN集.md` 判断，升序返回
    - `world_hard_rules() -> str`：`## 硬规则` 小节的原文

- [ ] **Step 1: 写失败的测试**

```python
def test_overview_parses_mixed_separators(project):
    ov = Project(project).overview()
    assert ov[2].cast == ["李华", "王芳"] and ov[2].foreshadow == ["F01", "F02"]

def test_character_log_and_sections(project):
    c = Project(project).character("李华")
    assert c.checksum == Checksum("R-LIHUA", "r2")
    assert c.log == [(1, "与张明结识"), (3, "右臂受伤")]
    assert "台词" not in c.fixed  # 各小节分开存放

def test_missing_characters_reported_together(project):
    with pytest.raises(StudioError) as e: Project(project).characters(["李华", "赵六", "孙七"])
    assert "赵六" in str(e.value) and "孙七" in str(e.value)

def test_template_files_skipped(project):
    assert "_人物卡模板" not in [p.stem for p in Project(project).character_files()]

def test_written_episodes_and_secrets(project):
    pr = Project(project)
    assert pr.written_episodes() == [1, 2, 3]
    assert [(s.id, s.related, s.reveal) for s in pr.secrets()] == [("S01", ["张明", "李华"], 4), ("S02", ["王芳", "李华"], 6)]
```

另外，`Project.character_files() -> list[Path]` 列出 `人物/*.md`，跳过 `_` 开头的文件和 `说明.md`。

- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_project.py -v`。预期结果：FAIL
- [ ] **Step 3: 实现 `project.py`**：小节按 `## ` 标题切分；日志行用正则 `^- 第(\d+)集[：:]\s*(.+)$` 解析；集号和计划回收集等数字字段解析失败时抛 StudioError，提示里写明文件和行内容
- [ ] **Step 4: 运行，确认测试通过**：同上命令。预期结果：PASS
- [ ] **Step 5: 提交**：`git commit -am "feat(core): add project data loaders"`（新文件需要先 `git add`）

---

### Task 3: 剧本格式识别与文风检查

**Files:**
- Create: `template/_工具/脚本/studio_core/fmt.py`、`template/_工具/脚本/studio_core/style.py`
- Test: `tests/test_style.py`

**Interfaces:**
- Consumes：`Project`、`read_text`、`parse_kv_list`
- Produces：
  - `@dataclass Format(scene: re.Pattern, cast: re.Pattern, action: re.Pattern, dialogue: re.Pattern)`
  - `load_format(project: Project) -> Format`：从 `文风/格式.md` 的 `- 名称：`正则`` 行读取。四项缺任何一项都抛 StudioError
  - `classify(line: str, fmt: Format) -> str`：按 场景头 → 人物行 → 动作行 → 台词行 的顺序匹配，依次返回 `"scene"`、`"cast"`、`"action"`、`"dialogue"`；都不匹配返回 `"other"`；空行返回 `"blank"`
  - `script_body(text: str) -> str`：去掉第一行校验码，以及从 `【本集读取回执】` 到 `【回执结束】`（含这两行）之间的回执块
  - `split_scenes(text: str, fmt: Format) -> list[str]`：在 `script_body` 上按场景头切分，每段以场景头开始
  - `@dataclass StyleReport(dialogue_ratio: float, violations: list[str])`，带 `ok` 属性（violations 为空即为 True）
  - `check_style(project: Project, n: int) -> StyleReport`：读取 `正文/第NNN集.md`，规则来自 `文风/规范.md` 的 `## 硬规则`：
    - 对白占比 = 台词行字数 ÷（台词行字数 + 动作行字数），低于下限时记一条违规
    - 连续动作行数超过上限时，每处记一条，写明场景头和行数
    - "每场必须有场景头：是"时，第一个场景头之前如果有非空内容，就记一条违规

- [ ] **Step 1: 写失败的测试**

```python
def test_sample_episode_passes(project):
    r = check_style(Project(project), 3)
    assert r.ok and r.dialogue_ratio >= 0.70

def test_low_dialogue_ratio_fails(project):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n4-1 日 内 警局\n△" + "长描写" * 50 + "\n李华：嗯。\n")
    r = check_style(Project(project), 4)
    assert not r.ok and any("对白占比" in v for v in r.violations)

def test_three_action_lines_fail(project):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n4-1 日 内 警局\n△一\n△二\n△三\n" + "李华：台词很长很长很长很长。\n" * 10)
    r = check_style(Project(project), 4)
    assert any("4-1" in v and "3" in v for v in r.violations)

def test_content_before_first_scene_fails(project):
    write_text(project, "正文/第004集.md", "【校验:TXT004-r1】\n李华：开场白。\n4-1 日 内 警局\n李华：好。\n")
    assert any("场景头" in v for v in check_style(Project(project), 4).violations)

def test_receipt_block_ignored(project):
    body = script_body("【校验:TXT004-r1】\n【本集读取回执】\n校验码：X\n【回执结束】\n4-1 日 内 警局\n")
    assert body.strip() == "4-1 日 内 警局"

def test_split_scenes_last_scene(project):
    pr = Project(project)
    scenes = split_scenes(read_text(pr.ep_path("text", 3)), load_format(pr))
    assert scenes[-1].startswith("3-2 夜 外 码头") and len(scenes) == 2
```

`write_text(project, rel, s)` 是放在 `tests/conftest.py` 里的辅助函数。

- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_style.py -v`。预期结果：FAIL
- [ ] **Step 3: 实现 `fmt.py` 和 `style.py`**：正则取自反引号内的内容；字数统计用 `len(line.strip())`
- [ ] **Step 4: 运行，确认测试通过**：同上命令。预期结果：PASS
- [ ] **Step 5: 提交**：`git commit -m "feat(core): add script format parsing and style checks"`

---

### Task 4: 资料包拼装

**Files:**
- Create: `template/_工具/脚本/studio_core/pack.py`
- Test: `tests/test_pack.py`

**Interfaces:**
- Consumes：Task 1–3 的接口
- Produces：
  - `@dataclass ManifestEntry(rel: str, checksum: Checksum, sha: str)`，`line()` 返回 `f"- {rel}：{checksum}（{sha}）"`
  - `@dataclass PackResult(text: str, manifest: list[ManifestEntry], warnings: list[str])`
  - `build_pack(project: Project, n: int) -> PackResult`
  - `parse_manifest(text: str) -> list[ManifestEntry]`：解析 `## 本包校验码清单` 之后的各行，供 Task 5 使用

**拼装规则**（来自设计文档 10.1；标题文字要原样使用，测试会按标题检查）：
- 第一行写 `【写作包:第N集】`，第二行写 `生成于 <YYYY-MM-DD HH:MM>`
- `## 一、文风规范与剧本格式`：放 `文风/规范.md` 和 `文风/格式.md` 全文
- `## 二、世界观硬规则`：放 `world_hard_rules()`
- `## 三、本集大纲`：放总览里第 N 行（渲染成一行文字）和 `分集大纲/第NNN集.md` 全文。总览里没有第 N 行时，抛 StudioError："总览中没有第N集"
- `## 四、出场人物`：每个出场人物放 `### 名字`、固定设定、台词样例，以及**集号小于 N 的**日志条目
- `## 五、前情`：
  - 如果 N 大于 `max(written_episodes(), default=0)`，放 `前情/全剧前情.md`
  - 否则属于回写旧集，放第 1 到 N-1 集的摘要原文，按集号升序。**脚本不做压缩**（计划层决定：保持确定性，也不会泄露后面的剧情）
  - 回写时缺任何一集摘要，都抛 StudioError，列出缺失的文件名
- `## 六、前两集摘要`：放第 N-1 和 N-2 集的摘要（存在多少放多少，N=1 时写 `（无：这是第1集）`）。N≥2 时缺 N-1 集的摘要，抛 StudioError，提示"请先完成第N-1集的更新前情"
- `## 七、上一集最后一场`：放 `split_scenes(正文第N-1集)[-1]`。N=1 时写 `（无：这是第1集）`
- `## 八、关联伏笔`：放总览里列出的伏笔编号对应的条目
- `## 九、本集禁区`：列出满足以下两个条件的秘密：`reveal > N`，且 `related` 和出场人物有交集。每条写明：内容、谁知道（`known` 原文）、"本集不可揭晓，也不可暗示，除非细纲明确要求"
- `## 本包校验码清单`：每份被读取的来源文件各一条 ManifestEntry，按读取顺序排列
- warnings：全剧前情的 `body_chars` 超过 5000，或某集摘要超过 800 时，各记一条

- [ ] **Step 1: 写失败的测试**

```python
def test_pack_ep4_contents(project):
    r = build_pack(Project(project), 4)
    sec = sections(r.text)  # 辅助函数：按 "## " 标题拆成 dict
    assert "### 李华" in sec["四、出场人物"] and "### 张明" in sec["四、出场人物"]
    assert "王芳" not in sec["四、出场人物"]
    assert "右臂受伤" in sec["四、出场人物"]
    assert "3-2 夜 外 码头" in sec["七、上一集最后一场"] and "3-1" not in sec["七、上一集最后一场"]
    assert "F01" in sec["八、关联伏笔"] and "F02" not in sec["八、关联伏笔"]
    assert "S02" in sec["九、本集禁区"] and "S01" not in sec["九、本集禁区"]
    assert "雾港夜里禁止出海" in sec["二、世界观硬规则"]
    assert {str(e.checksum) for e in r.manifest} >= {"STYLE-r1", "FORMAT-r1", "WORLD-r1", "OVERVIEW-r1", "EP004-r1",
        "R-LIHUA-r2", "R-ZHANG-r1", "PREV-r3", "SUM003-r1", "SUM002-r1", "TXT003-r1", "FORESHADOW-r1", "SECRETS-r1"}

def test_retro_pack_ep2_has_no_future(project):
    r = build_pack(Project(project), 2); sec = sections(r.text)
    assert not any(e.checksum.id == "PREV" for e in r.manifest)  # 回写时不使用全剧前情
    assert "右臂受伤" not in sec["四、出场人物"]    # 第3集的日志不能出现
    assert "死亡" not in sec["四、出场人物"]        # 第2集本集的日志也不能出现
    assert "S02" in sec["九、本集禁区"]

def test_pack_ep1_without_previous(project):
    sec = sections(build_pack(Project(project), 1).text)
    assert "（无：这是第1集）" in sec["六、前两集摘要"] and "（无：这是第1集）" in sec["七、上一集最后一场"]

def test_missing_character_card_fails(project):
    (project / "人物/张明.md").unlink()
    with pytest.raises(StudioError, match="张明"): build_pack(Project(project), 4)

def test_episode_not_in_overview_fails(project):
    with pytest.raises(StudioError, match="第9集"): build_pack(Project(project), 9)

def test_retro_missing_summary_fails(project):
    (project / "前情/第001集_摘要.md").unlink()
    with pytest.raises(StudioError, match="第001集_摘要"): build_pack(Project(project), 3)

def test_overlong_recap_warns(project):
    write_text(project, "前情/全剧前情.md", "【校验:PREV-r4】\n" + "字" * 5001)
    assert any("全剧前情" in w for w in build_pack(Project(project), 4).warnings)

def test_manifest_roundtrip(project):
    r = build_pack(Project(project), 4)
    assert parse_manifest(r.text) == r.manifest
```

`sections(text) -> dict[str, str]` 放在 `tests/conftest.py` 里：按 `## ` 标题拆分，键是去掉 `## ` 后的标题文字。

- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_pack.py -v`。预期结果：FAIL
- [ ] **Step 3: 实现 `pack.py`**
- [ ] **Step 4: 运行，确认测试通过**：同上命令。预期结果：PASS
- [ ] **Step 5: 提交**：`git commit -m "feat(core): assemble per-episode writing packs"`

---

### Task 5: 回执核对

**Files:**
- Create: `template/_工具/脚本/studio_core/receipt.py`
- Test: `tests/test_receipt.py`

**Interfaces:**
- Consumes：`build_pack`、`parse_manifest`、`parse_checksum`、`sha12`、`Project.ep_path`
- Produces：
  - `@dataclass ReceiptReport(problems: list[str])`，带 `ok` 属性
  - `extract_receipt_codes(text: str) -> list[str] | None`：在 `【本集读取回执】` 到 `【回执结束】` 之间，找 `校验码：` 开头的行，按 ` / ` 或 `/` 拆分。没有回执块时返回 None
  - `check_receipt(project: Project, n: int) -> ReceiptReport`：按 `正文/第NNN集.md`、`审稿/第NNN集.md` 的顺序查找回执，并对比 `写作包/第NNN集.md`

**会产生的问题提示**（测试会做子串匹配）：
- 找不到写作包：`未找到写作包`
- 找不到回执：`未找到读取回执`
- 清单里有、回执里没有的码：`回执缺少：<码>`
- 回执里没有 `P-WRITE-v` 开头的码：`回执缺少写作提示词校验码`
- 来源文件当前的校验码和清单不一致：`资料包已过期：<rel> 现为 <当前码>，包内为 <包内码>`
- 校验码相同但哈希不同：`<rel> 在拼包后被修改过（校验码未变）`

- [ ] **Step 1: 写失败的测试**：每个用例先用 `build_pack` 生成包，写入 `写作包/第004集.md`，再在 `正文/第004集.md` 里写回执
  - `test_valid_receipt_ok`：回执包含清单里的全部码和 `P-WRITE-v1.0`，预期 `ok`
  - `test_missing_code_reported`：回执去掉 `R-ZHANG-r1`，预期出现"回执缺少：R-ZHANG-r1"
  - `test_missing_prompt_code`：去掉 P-WRITE，预期出现"回执缺少写作提示词校验码"
  - `test_stale_pack_detected`：拼包后对 `人物/李华.md` 执行 `bump_revision`，预期出现"资料包已过期：人物/李华.md 现为 R-LIHUA-r3"
  - `test_silent_edit_detected`：拼包后往李华卡末尾追加一行，但不改修订号，预期出现"人物/李华.md 在拼包后被修改过"
  - `test_receipt_found_in_review_file`：回执只放在 `审稿/第004集.md` 里，预期 `ok`
  - `test_no_receipt`：预期出现"未找到读取回执"
- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_receipt.py -v`。预期结果：FAIL
- [ ] **Step 3: 实现 `receipt.py`**
- [ ] **Step 4: 运行，确认测试通过**：同上命令。预期结果：PASS
- [ ] **Step 5: 提交**：`git commit -m "feat(core): verify reading receipts against packs"`

---

### Task 6: 改动指纹（检测编剧手改）

**Files:**
- Create: `template/_工具/脚本/studio_core/changes.py`
- Test: `tests/test_changes.py`

**Interfaces:**
- Consumes：`sha12`、`parse_checksum`、`bump_revision`、`parse_table`
- Produces：
  - `TRACKED_DIRS = ["设定", "人物", "分集大纲", "文风", "前情", "正文"]`，`TRACKED_FILES = ["伏笔.md"]`
  - `@dataclass Change(rel: str, kind: str, needs_rework: bool)`：kind 取 `"新文件"`、`"已更新"`、`"手动修改"`、`"已删除"`、`"缺少校验码"` 之一
  - `check_changes(project: Project, dry_run: bool = False) -> list[Change]`
  - 指纹表 `_工具/指纹.md` 的格式：表头 `| 文件 | 校验码 | 哈希 |`，按 rel 排序写回

**规则**（设计文档 11.4）：
- 新文件：记录下来，kind 为 `新文件`
- 哈希不变：跳过
- 哈希变了、校验码也变了：说明是 agent 改的，kind 为 `已更新`，更新指纹记录
- 哈希变了、校验码没变：说明是编剧手改的，kind 为 `手动修改`。非 dry_run 时对文件执行 `bump_revision`，并按改后的内容记录指纹。rel 以 `正文/`、`人物/`、`分集大纲/` 开头的，`needs_rework=True`
- 指纹里有记录、文件已不存在：kind 为 `已删除`，并删除这条记录
- 没有校验码的文件：kind 为 `缺少校验码`，不记录指纹
- `dry_run=True` 时只报告，不改任何文件

- [ ] **Step 1: 写失败的测试**

```python
def test_first_run_records_all_as_new(project):
    ch = check_changes(Project(project))
    assert all(c.kind == "新文件" for c in ch) and len(ch) >= 15
    assert check_changes(Project(project)) == []

def test_manual_edit_bumps_and_flags(project):
    check_changes(Project(project))
    p = project / "人物/李华.md"; p.write_text(p.read_text(encoding="utf-8") + "\n编剧手改\n", encoding="utf-8")
    ch = check_changes(Project(project))
    assert ch == [Change("人物/李华.md", "手动修改", True)]
    assert parse_checksum(p.read_text(encoding="utf-8")) == Checksum("R-LIHUA", "r3")
    assert check_changes(Project(project)) == []

def test_agent_edit_is_update(project):
    check_changes(Project(project)); bump_revision(project / "伏笔.md")
    assert check_changes(Project(project)) == [Change("伏笔.md", "已更新", False)]

def test_dry_run_changes_nothing(project):
    check_changes(Project(project))
    p = project / "正文/第003集.md"; p.write_text(p.read_text(encoding="utf-8") + "x", encoding="utf-8")
    before = p.read_text(encoding="utf-8")
    assert check_changes(Project(project), dry_run=True)[0].kind == "手动修改"
    assert p.read_text(encoding="utf-8") == before

def test_deleted_and_headerless(project):
    check_changes(Project(project)); (project / "前情/第001集_摘要.md").unlink()
    write_text(project, "设定/草稿.md", "没有校验码")
    kinds = {c.rel: c.kind for c in check_changes(Project(project))}
    assert kinds == {"前情/第001集_摘要.md": "已删除", "设定/草稿.md": "缺少校验码"}

def test_skips_template_and_readme(project):
    write_text(project, "正文/说明.md", "说明"); write_text(project, "人物/_模板.md", "模板")
    assert not any("说明" in c.rel or "_模板" in c.rel for c in check_changes(Project(project)))
```

- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_changes.py -v`。预期结果：FAIL
- [ ] **Step 3: 实现 `changes.py`**：返回的列表按 rel 排序
- [ ] **Step 4: 运行，确认测试通过**：同上命令。预期结果：PASS
- [ ] **Step 5: 提交**：`git commit -m "feat(core): fingerprint data files to catch manual edits"`

---

### Task 7: 进度队列

**Files:**
- Create: `template/_工具/脚本/studio_core/queue.py`
- Test: `tests/test_queue.py`

**Interfaces:**
- Consumes：`parse_table`、`read_text`
- Produces：
  - `@dataclass Task(id: str, name: str, status: str, prereqs: list[str], note: str)`：id 是"任务"单元格的第一个词（例如 `2-4`），name 是其余部分
  - `load_queue(project: Project) -> list[Task]`
  - `resolve_prereqs(task: Task, tasks: list[Task]) -> list[str]`：`—` 或空表示没有前置；`全部第K阶段` 展开为所有 id 以 `K-` 开头的任务；其他情况按 `split_names` 拆分
  - `@dataclass NextResult(task: Task | None, blocked_by: list[str], in_progress: list[Task])`
  - `next_task(tasks: list[Task], requested: str | None = None) -> NextResult`：
    - 点名任务时：该任务正在进行中，就把它放进 in_progress；前置未完成，就把这些前置放进 blocked_by
    - 没点名时：取第一个状态是 `待做` 或 `需复查`、且前置全部为 `已完成` 的任务
    - 无论哪种情况，in_progress 都要列出所有状态以 `进行中` 开头的任务
  - `claim(project: Project, task_id: str, now: datetime) -> Task`：把状态改成 `进行中 YYYY-MM-DD HH:MM`。任务已在进行中、或前置未完成时，抛 StudioError，提示里写明原因
  - `finish(project: Project, task_id: str, next_hint: str) -> Task`：只允许从 `进行中…` 或 `待编剧确认` 改成 `已完成`，并把 `下一步：` 那一行改写为 `下一步：请新开一个对话，说"{next_hint}"`
  - `add_episode_tasks(project: Project, count: int, strict: bool = False) -> int`：按 `2-1` 到 `2-count` 追加"第N集"任务（第一集的前置是 1-3，之后每集的前置是上一集），再追加 `3-1 主线检查`、`3-2 暗线伏笔检查`、`3-3 人物一致性检查`（前置都是 `全部第2阶段`）。`strict=True`（严格模式，设计文档 9.1）时，每集拆成两个任务：`2-N 第N集写作` 和 `2-N审 第N集审稿`，后者的前置是前者，下一集的前置是上一集的审稿任务。已经存在的 id 跳过，返回新增的行数
  - 写回文件时，只替换被改动的表格行，其他文字一字不动

- [ ] **Step 1: 写失败的测试**
  - `test_next_is_ep4`：`next_task(load_queue(p)).task.id == "2-4"`
  - `test_requested_blocked`：点名 `2-5`，预期 `blocked_by == ["2-4"]`
  - `test_stage3_waits_for_all_stage2`：点名 `3-1`，预期 `"2-4" in blocked_by and "2-5" in blocked_by`
  - `test_claim_then_second_claim_fails`：`claim(p, "2-4", datetime(2026,11,29,14,20))` 后，状态为 `"进行中 2026-11-29 14:20"`；再次 claim 抛 StudioError，提示里包含"进行中"；随后 `next_task` 的 in_progress 里有 2-4
  - `test_claim_unmet_prereq_fails`：claim `2-5`，提示里包含"2-4"
  - `test_finish_updates_next_line`：claim 再 finish `2-4`，传入 hint `继续`，文件中出现 `下一步：请新开一个对话，说"继续"`，并且 2-4 为 `已完成`
  - `test_finish_requires_in_progress`：直接 finish `2-5`，抛 StudioError
  - `test_add_episode_tasks_idempotent`：`add_episode_tasks(p, 6)` 返回 3（新增 2-6、3-2、3-3）；再调用一次返回 0；2-6 的前置是 `2-5`
  - `test_add_episode_tasks_strict`：在只有 1-1 到 1-3 的队列上调用 `add_episode_tasks(p, 2, strict=True)`，生成的 id 依次为 `2-1`、`2-1审`、`2-2`、`2-2审`、`3-1`、`3-2`、`3-3`；`2-2` 的前置是 `2-1审`
  - `test_other_text_preserved`：在 `进度.md` 末尾加一段备注文字，claim 之后这段文字仍然原样存在
- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_queue.py -v`。预期结果：FAIL
- [ ] **Step 3: 实现 `queue.py`**
- [ ] **Step 4: 运行，确认测试通过**：同上命令。预期结果：PASS
- [ ] **Step 5: 提交**：`git commit -m "feat(core): add progress queue with claim and finish"`

---

### Task 8: 命令行入口 studio.py

**Files:**
- Create: `template/_工具/脚本/studio.py`
- Test: `tests/test_cli.py`

**Interfaces:**
- Consumes：Task 2–7 的全部公开函数
- Produces：命令格式为 `python3 _工具/脚本/studio.py [--root DIR] <子命令>`

| 子命令 | 行为 | 退出码 |
|---|---|---|
| `status [任务号]` | 输出下一个任务，或阻塞原因，以及正在进行中的任务 | 0 |
| `claim <任务号>` | 用当前时间认领任务 | 0 / 2 |
| `finish <任务号> --next <口令>` | 标记完成并改写"下一步" | 0 / 2 |
| `init-episodes` | 按 `项目配置.md` 里的"集数"调用 `add_episode_tasks`，"严格模式：开"时传入 `strict=True` | 0 / 2 |
| `pack <集>` | 写出 `写作包/第NNN集.md`，输出路径和警告 | 0 / 2 |
| `check-style <集>` | 输出对白占比和违规项 | 0 / 1 |
| `check-receipt <集>` | 输出问题列表 | 0 / 1 |
| `check-changes [--dry-run]` | 按类型输出改动，`needs_rework` 的条目单独提示"建议按回改流程处理" | 0 |

- StudioError：输出 `错误：<消息>` 到 stderr，退出码 2。不输出异常堆栈
- 默认根目录：`Path(__file__).resolve().parents[2]`

- [ ] **Step 1: 写失败的测试**：用 `subprocess.run([sys.executable, SCRIPT, "--root", str(project), ...])` 调用
  - `test_status_cli`：stdout 包含 `2-4`，returncode 为 0
  - `test_pack_cli_writes_file`：运行 `pack 4` 后 `写作包/第004集.md` 存在，returncode 为 0
  - `test_pack_cli_error_exit2`：运行 `pack 9`，returncode 为 2，stderr 以 `错误：` 开头，且不包含 `Traceback`
  - `test_check_style_cli_exit_codes`：`check-style 3` 返回 0；写入一份违规的第 4 集后，`check-style 4` 返回 1
  - `test_default_root_is_project`：把 `template/_工具/脚本` 复制进样本项目的 `_工具/脚本`，不加 `--root` 运行 `status`，stdout 包含 `2-4`
- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_cli.py -v`。预期结果：FAIL
- [ ] **Step 3: 用 argparse 实现 `studio.py`**
- [ ] **Step 4: 运行全部测试**：`python3 -m pytest -v`。预期结果：全部 PASS
- [ ] **Step 5: 提交**：`git commit -m "feat(core): add studio command line entry"`

---

### Task 9: 模板数据文件

**Files:**
- Create：`template/` 下除提示词以外的全部文件：`进度.md`、`设定/项目配置.md`、`设定/世界观与主线.md`、`设定/秘密.md`、`人物/_人物卡模板.md`、`分集大纲/总览.md`、`分集大纲/_细纲模板.md`、`分集大纲/_分场模板.md`、`文风/规范.md`、`文风/格式.md`、`前情/全剧前情.md`、`前情/_摘要模板.md`、`伏笔.md`、`_工具/版本.md`、`_工具/指纹.md`、`_工具_我的/补充规则.md`、`_工具_我的/提示词/说明.md`，以及 `写作包/`、`正文/`、`审稿/`、`Word审阅稿/`、`导入原件/` 各自的 `说明.md`
- Test: `tests/test_template.py`

**内容要求：**
- 格式与样本项目完全一致：表头、键名、小节标题、日志行写法都相同。值留空，但写一行说明，例如 `（在 1-1 阶段填写）`
- 除 `进度.md`、`_工具/指纹.md`、`说明.md` 和 `_` 开头的模板文件外，每个数据文件的第一行都写 `-r1` 校验码，ID 与样本相同（CONFIG、WORLD、SECRETS、OVERVIEW、STYLE、FORMAT、PREV、FORESHADOW）
- `文风/格式.md` 写好设计文档 7.1 规定的默认中文电视剧格式，四个正则与样本相同。`文风/规范.md` 的硬规则先给出默认值（70% / 2 / 是），并注明可以在 1-1 阶段修改
- 摘要模板包含四节：`## 剧情摘要`、`## 状态变化`、`## 伏笔变动`、`## 秘密变动`。人物卡模板包含 `## 固定设定`、`## 台词样例`、`## 状态日志`，日志示例写成 `- 第N集：…`
- `进度.md` 里只有 1-1、1-2、1-3 三行，`下一步：` 那一行写 `下一步：请新开一个对话，说"开始"`
- `_工具/版本.md` 写 `- 工具版本：1.0.0` 和 `- 数据格式版本：1`

- [ ] **Step 1: 写失败的测试**
  - `test_template_loads`：`Project(TEMPLATE)` 能读取 `config()`、`overview()`（返回空 dict）、`foreshadows()`（返回空）、`secrets()`（返回空），`load_format` 也能成功
  - `test_template_next_task_is_1_1`：`next_task(load_queue(...)).task.id == "1-1"`
  - `test_template_has_all_folders`：设计文档第 7 节列出的目录和文件都存在
  - `test_template_change_scan_clean`：把模板复制到 tmp 目录后运行 `check_changes`，不出现任何 `缺少校验码` 的条目
- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_template.py -v`。预期结果：FAIL
- [ ] **Step 3: 创建模板文件**
- [ ] **Step 4: 运行，确认测试通过**：`python3 -m pytest -v`。预期结果：全部 PASS
- [ ] **Step 5: 提交**：`git commit -m "feat(template): add project data templates"`

---

### Task 10: 提示词与入口文件

**Files:**
- Create：`template/00_先读我.md`、`template/AGENTS.md`、`template/CLAUDE.md`、`template/GEMINI.md`，以及 `template/_工具/提示词/` 下的下列文件
- Test: `tests/test_prompts.py`

| 文件 | 校验 ID | 读什么（写进"本步骤读什么"） | 产出 |
|---|---|---|---|
| 阶段1_立项与设定.md | P-SETUP | `设定/项目配置.md`、编剧提供的参考剧本 | `设定/*`、`文风/规范.md`、`文风/格式.md` |
| 阶段1_人物小传.md | P-CHAR | `设定/*`、`人物/_人物卡模板.md` | `人物/<名字>.md` |
| 阶段1_分集大纲.md | P-OUTLINE | `设定/*`、`人物/*`、编剧的梗概 | `分集大纲/总览.md`、`分集大纲/第NNN集.md`、`伏笔.md`、`设定/秘密.md`；运行 `init-episodes` |
| 阶段2_拼资料包.md | P-PACK | 设计文档 10.1 列出的来源文件 | `写作包/第NNN集.md` |
| 阶段2_分场.md | P-SCENE | `写作包/第NNN集.md` | `分集大纲/第NNN集_分场.md` |
| 阶段2_写作.md | P-WRITE | `写作包/第NNN集.md`、`分集大纲/第NNN集_分场.md` | `正文/第NNN集.md` |
| 阶段2_审稿.md | P-REVIEW | `写作包/第NNN集.md`、`正文/第NNN集.md` | `审稿/第NNN集.md` |
| 阶段2_更新前情.md | P-RECAP | `写作包/第NNN集.md`、`正文/第NNN集.md` | `前情/第NNN集_摘要.md`、`前情/全剧前情.md`、`人物/<名字>.md` 的状态日志、`伏笔.md`、`设定/秘密.md` |
| 阶段3_主线检查.md | P-CHECK-MAIN | `前情/*` | 写回 `进度.md` 的问题任务 |
| 阶段3_伏笔检查.md | P-CHECK-FORE | `伏笔.md`、`设定/秘密.md`、`前情/*` | 同上 |
| 阶段3_人物检查.md | P-CHECK-CHAR | `人物/*`、`前情/*` | 同上 |
| 通用_回改.md | P-REWORK | 被改的那一集的 `正文`、`写作包`；后续各集的摘要 | 重写摘要、追加日志、把后续集标为 `需复查` |
| 通用_复查.md | P-RECHECK | 本集摘要、前一集摘要、相关人物卡 | 修正摘要和状态，或标为无需修改 |

**每份提示词都必须写到的内容：**
- 第一行是 `【校验:<ID>-v1.0】`，然后按顺序包含 `## 本步骤读什么`、`## 本步骤产出什么`、`## 具体要求`、`## 完成前自检`、`## 完成后`
- "本步骤读什么"里要写"只读这些文件"
- 凡是有脚本可用的步骤，都写两条路径：先尝试运行对应的 `studio.py` 子命令；失败时按手动步骤做。P-PACK 的手动步骤要逐条列出设计文档 10.1 的拼装规则，以及抄写校验码的方法
- P-WRITE：按分场表分段写，每次 3–5 场，追加到文件里；开头附上设计文档 11.1 格式的回执，并以 `【回执结束】` 结束
- P-REVIEW：逐条对照设计文档 11.2 的清单；运行 `check-style` 和 `check-receipt`；最多两轮修改；编剧验收后，把回执从正文移到 `审稿/`
- "完成后"一节：调用 `finish`（或手动修改 `进度.md`），告诉编剧下一句该说什么，然后写明"停止，不要开始下一个任务"

**`00_先读我.md` 必须包含的内容**（lint 会按字符串检查）：
- "只做一个任务"
- "做完必须停"
- 认领流程（设计文档 8.2 的八步）
- "先运行 `python3 _工具/脚本/studio.py check-changes`"（不能运行就跳过）
- 提示词覆盖规则：同名时用 `_工具_我的/提示词/` 里的版本，开头写"在官方版基础上追加："时两个都读
- "还要读 `_工具_我的/补充规则.md`"
- 禁止读取的范围："写作和审稿阶段不得读取 `正文/`、`导入原件/`、`Word审阅稿/`、全剧阅读本"

`AGENTS.md`、`CLAUDE.md`、`GEMINI.md` 的内容都只有一句：`先读 00_先读我.md，并严格照做。`

- [ ] **Step 1: 写失败的测试** `tests/test_prompts.py`
  - `test_prompt_headers_and_sections`：对每份提示词，`parse_checksum` 的结果 id 以 `P-` 开头、rev 为 `v1.0`；五个小节标题都在，且顺序正确
  - `test_prompt_ids_unique`：各提示词的校验 ID 不重复，并且与上表完全一致
  - `test_prompt_stops`："## 完成后"一节里包含"停止"
  - `test_prompt_read_paths_exist`："本步骤读什么"里反引号中的路径，去掉 `第NNN集` 和 `<名字>` 这类占位后，对应的目录或文件在 `template/` 里存在
  - `test_readme_rules`：`00_先读我.md` 包含上面列出的每一个必需字符串
  - `test_pointer_files`：三个引导文件的内容都等于那一句话
- [ ] **Step 2: 运行，确认测试失败**：`python3 -m pytest tests/test_prompts.py -v`。预期结果：FAIL
- [ ] **Step 3: 编写入口文件和全部提示词**：措辞由实现者决定（设计文档第 19 节）
- [ ] **Step 4: 运行全部测试**：`python3 -m pytest -v`。预期结果：全部 PASS；然后运行 `guard check`，预期没有警告
- [ ] **Step 5: 提交**：`git commit -m "feat(template): add stage prompts and entry rules"`

---

## 计划 1 完成标准

- `python3 -m pytest -v` 全部通过，`guard check` 没有警告。
- 手动冒烟：把 `template/` 复制到一个临时文件夹，在 Claude Cowork 里打开，说"开始"，能走完 1-1 的认领和自检；在样本项目里说"写第4集"，能产出资料包、带回执的正文，并且 `check-receipt` 通过。这一步由作者或执行者手动完成，结果记进 `docs/` 里的冒烟记录。

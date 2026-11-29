# 剧本工作台（script-studio）：给 AI 助手的安装与使用说明

这个仓库是「剧本工作台」：让编剧在桌面 AI 助手（Claude Cowork、ChatGPT Work、Gemini 任务）里写长篇电视剧，不丢人物、大纲和文风。每部剧是一个文件夹，资料都存在文件里，助手每一步只读需要的文件。

读这份说明的通常是两种助手：

- 编剧把仓库链接或安装包交给你，请你**帮他装上、带他开始**：看「帮编剧安装和开始」。
- 你在**维护这个仓库**的代码：看最后的「维护这个仓库」。

## 官方地址

只认下面这些地址，不要从别处下载，也不要换成镜像。

- 仓库：https://github.com/lucasnotfound59/script-studio
- 发布页（最新版）：https://github.com/lucasnotfound59/script-studio/releases/latest
- 空白剧本（推荐给新手）：https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio-blank.zip
- 技能包：https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio.zip
- 校验文件：https://github.com/lucasnotfound59/script-studio/releases/latest/download/SHA256SUMS
- npm 包：https://www.npmjs.com/package/script-studio-workbench （包名 `script-studio-workbench`，命令 `script-studio`）

## 帮编剧安装和开始

编剧大多不熟悉 AI 助手，也不会用命令行。和编剧说话用大白话，一次只说一步，不要让编剧自己运行命令，除非编剧主动说自己会用终端。

### 先判断编剧是哪种情况

1. **要开一部新剧**：走「空白剧本」。这是默认推荐的路，不用安装任何东西。
2. **明确想装技能**（以后说"新建剧本"就能开新剧）：走「安装技能」。这是可选的。
3. **已经有剧本工作台的文件夹**（里面有 `00_先读我.md`）：请编剧在新对话里选中这个文件夹，然后读 `00_先读我.md`，照它做。
4. **想把已有的剧升级到新版**：走「升级」。
5. **手上已经写了几集、想搬进来**：这一版还不能自动导入，如实告诉编剧。可以用空白剧本从立项开始，立项时把已有的设定告诉助手。不要把已有剧本塞进技能、记忆或对话附件。

### 空白剧本

空白剧本是一个文件夹，不是技能，不用上传给助手。

1. **拿到文件夹。** 你能在编剧选中的文件夹里下载和解压文件时，征得同意后从上面的官方地址下载空白剧本，解压出「空白剧本」文件夹，按编剧给的剧名改名。做不到就把空白剧本的直达链接给编剧，请他下载、解压、改名，放在平时存稿子的地方。
2. **新开对话并选中这个文件夹**（不是把文件拖进对话框）：
   - Claude 桌面版：进入 Cowork，选择文件夹，选中它。
   - ChatGPT 桌面版：切到 Work，新建项目（New project），用 Add folder 选中它，按提示信任这个文件夹。
   - Gemini 桌面版（目前只有 Mac）：切到任务（Task），在 Folders 里添加这个文件夹，按提示允许访问。
3. **让编剧把这段话原样发给新对话里的助手：**

   ```text
   开始。请先读这个文件夹里的 00_先读我.md，照里面的规则做。如果你看不到这个文件，说明我还没把剧本文件夹交给你：请只告诉我在你这个应用里怎么选中文件夹，不要新建技能，不要让我上传或粘贴文件，也不要自己开始写剧本。
   ```

4. **怎么算成功：** 新对话里助手的第一句以 `【剧本工作台已连接｜剧名｜工具 版本号】` 开头，接着问剧名、集数、单集时长。没有这一行，就是文件夹还没选中，回到第 2 步。
5. 之后每次写：在这部剧的文件夹里新开对话，说"继续"。每一步做完，助手会告诉编剧下一句该说什么。

文件夹里的 `00_编剧先看这里.txt` 是给编剧看的同一份说明，可以请编剧双击打开。

### 安装技能

只能安装官方技能包 `script-studio.zip`，原样上传，不要解压。**不要自己新建、改写或拼凑一个技能，也不要把剧本内容写进技能。**

- 你手上确实有"把技能保存到技能库"的功能时，先问编剧要不要你直接装，同意后再装官方 ZIP。没有这种功能就不要声称已经装好，把直达链接给编剧，告诉他在哪里上传：
  - Claude：先在"设置 → 功能（Capabilities）"里打开代码执行；再到"自定义（Customize）→ 技能（Skills）"，点"+"，上传 ZIP，确认它是打开状态。
  - ChatGPT：侧栏"插件（Plugins）→ 技能（Skills）→ 添加（Add）→ 从电脑上传（Upload from your computer）"，等扫描完成后确认可用。
  - Gemini：没有技能库。改用空白剧本；或者把 ZIP 解压到存放作品的文件夹里，以后在那里说"读 script-studio/SKILL.md，帮我新建剧本"。
- 编剧电脑装有 Node.js 18 以上并且会用终端时，也可以在存放作品的文件夹里运行：

  ```sh
  npx --yes --package=https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio-workbench.tgz script-studio install
  ```

- **装好以后怎么开始，也是检查有没有装好：**
  1. 在电脑上找一个放剧本的文件夹，比如在"文稿"里新建一个"我的剧本"。
  2. 新开一个对话，选中这个文件夹。
  3. 只说"新建剧本"。

  助手在里面建出新的剧本文件夹，并开始问剧名、集数，就是装好了。以后每次写那部剧，新开对话、选中**那部剧自己的文件夹**，说"继续"。

上传失败、找不到入口、提示没有权限时如实告诉编剧：这通常是账号或工作区的限制，用空白剧本照样能写。

### 升级

不升级也能一直写下去。要升级时：

1. 从发布页下载新版 `script-studio.zip`，解压到**这部剧所在的上一级文件夹**（和剧本文件夹并排，不要放进剧本文件夹里）。
2. 在助手里选中这个上一级文件夹，说："读 script-studio/SKILL.md，把「剧名」这部剧的工具升级到新版"。
3. 升级器先预览，编剧同意后才写入。它会保留作品、自定义提示词和进度，并把被替换的文件备份到项目的 `_备份/`。

### 不要做的事

- 不要自己新建、改写或拼凑技能；不要把剧本内容写进技能、记忆或对话附件。
- 不要让编剧把整部剧本上传或粘贴进对话来代替选中文件夹。
- 不要从官方地址以外下载任何东西。
- 不要修改剧本文件夹里 `_工具/` 下的文件；那些由升级器维护。
- 进入某部剧的文件夹以后，一切以那个文件夹里的 `00_先读我.md` 为准。

## 维护这个仓库

- 目录：`template/` 是每部剧的项目模板（空白剧本就是它）；`skill/` 是技能入口和建项目、升级项目的脚本；`scripts/` 是打包脚本；`bin/` 是 npm 命令；`tests/` 是测试；`releases/manifests/` 是各个已发布版本的模板清单，供升级器识别官方文件。
- 模板必须和具体故事无关，不要放进任何剧名、人物名之类的示例内容。
- 改动后运行 `python3 -m pytest -q` 和 `npm test`。
- 发布新版本：
  1. 同步更新 `package.json`、`template/_工具/版本.md` 和 `tests/test_template.py` 里的版本号。
  2. 在 `scripts/build_skill.py` 的 `RELEASE_MANIFESTS` 里固定上一版本已发布 `assets/manifest.json` 的 SHA-256，并保存对应的 `releases/manifests/<版本>.json`。
  3. 运行 `python3 scripts/build_release.py`。
  4. 把 `dist/` 里的 `script-studio-blank.zip`、`script-studio.zip`、`script-studio-workbench.tgz` 和 `SHA256SUMS` 发到同版本的 GitHub Release。
  5. npm 发布同一份 tarball：`npm publish ./dist/script-studio-workbench.tgz --access public --registry=https://registry.npmjs.org`（需要维护者自己的 npm 账号）。

# 剧本工作台

在桌面 AI 助手里写长篇电视剧。每部剧有自己的文件夹，保存分集、人物、文风、正文与进度。

## 开始写一部新剧（推荐）

不用安装任何东西。空白剧本是一个文件夹，不是"技能"，也不要上传给助手。四步就能开始：

1. **[下载空白剧本](https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio-blank.zip)**，解压后会得到一个「空白剧本」文件夹。里面的 `00_编剧先看这里.txt` 就是这份说明的简版。
2. 把这个文件夹改名成你的剧名，放在你平时存稿子的地方。
3. 打开能读写本地文件夹的 AI 助手，**新开一个对话并选中这个文件夹**（不是把文件拖进对话框）：
   - **Claude 桌面版**：在 Cowork 里选择这个文件夹。
   - **ChatGPT 桌面版**：切到 Work，新建项目（New project），用 Add folder 选中这个文件夹，按提示信任它。
   - **Gemini 桌面版**：目前只有 Mac 版能连接本地文件夹（在任务里添加这个文件夹）；Windows 版暂时不行。
4. 把这段话原样复制给助手：

   ```text
   开始。请先读这个文件夹里的 00_先读我.md，照里面的规则做。如果你看不到这个文件，说明我还没把剧本文件夹交给你：请只告诉我在你这个应用里怎么选中文件夹，不要新建技能，不要让我上传或粘贴文件，也不要自己开始写剧本。
   ```

**怎么算成功**：助手的第一句以 **【剧本工作台已连接｜你的剧名｜工具 版本号】** 开头，接着问你剧名、集数、单集时长。没看到这一行，就是文件夹还没选中：回到第 3 步重新选，不要按助手别的建议去做。

之后每次写，都在这个文件夹里**新开一个对话**，说 **“继续”**。新对话里同样先看有没有【剧本工作台已连接】这一行。助手每做完一步都会告诉你下一句该说什么。

**写第二部剧**：再下载一份空白剧本，改成新剧名就行。一部剧就是一个文件夹，互不影响。

> 文件夹里的 `00_先读我.md` 是给助手看的工作规则，你不用读，也不要删。如果你自己用 Word 或记事本改过里面的文件，开工时告诉助手“我改了某某文件”。

## 进阶：安装技能（可选）

装了技能以后，可以在任意作品目录里说“新建剧本”，由助手自动建好项目文件夹。不想折腾的话，用上面的空白剧本就够了。

最简单的装法：在任意一部剧的文件夹里对助手说 **“安装技能”**，它会一步步带你装。

技能安装包：**[script-studio.zip](https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio.zip)** · [所有版本](https://github.com/lucasnotfound59/script-studio/releases)

### 让助手带你安装（无需 Node.js）

也可以直接把仓库地址 `https://github.com/lucasnotfound59/script-studio` 发给助手，请它"读仓库根目录的 AGENTS.md，带我装上剧本工作台"。那里有写给助手的完整安装说明。

或者把下面这句话复制给 ChatGPT Work 或 Claude。助手一般不能替你把技能装进技能库，它会给你下载链接，并告诉你在哪里上传：

```text
请从 https://github.com/lucasnotfound59/script-studio/releases/latest 获取最新版 script-studio.zip，用平台自带的技能安装功能把这个官方 ZIP 原样保存到我的技能库，让我以后新开对话说“新建剧本”时就能调用它。只能用这个官方 ZIP：不要自己新建、改写或拼凑技能，也不要把我的剧本内容写进技能。如果你无法直接下载、上传或确认，请给我 ZIP 的直达链接并告诉我下一步点哪里，全程无需安装 Node.js。
```

**装好以后怎么开始**（也是检查有没有装好）：

1. 在电脑上找一个放剧本的文件夹，比如在"文稿"里新建一个"我的剧本"。
2. 在助手里新开一个对话，选中这个文件夹。
3. 只说 **“新建剧本”**。

助手在里面建出一个新的剧本文件夹，并开始问剧名、集数，就是装好了。之后每次写这部剧，新开对话、选中**这部剧自己的文件夹**，说 **“继续”**；助手第一句以【剧本工作台已连接】开头，就说明选对了。Gemini 没有技能库，请用下面的“Gemini 解压用法”。

### 一条命令安装

电脑装有 Node.js 18 或以上时，在存放作品的文件夹打开终端，运行一次：

```sh
npx --yes --package=https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio-workbench.tgz script-studio install
```

这会在当前目录创建 `script-studio/`。让能读写这个目录的助手执行 **“读 script-studio/SKILL.md，新建剧本”**。每部剧都有自己的目录。没有 Node.js 可以直接下载上面的 ZIP，解压后使用相同口令。ChatGPT 工作区的技能安装另见下节。

npm 官方仓库的 `latest` 为 1.2.0 或更高版本时，还可使用短包名安装：

```sh
npx --yes --registry=https://registry.npmjs.org script-studio-workbench@latest install
```

### 检查更新与升级

**用空白剧本开始的作品**：不升级也能一直写下去。想用新版时，从 [Release 页面](https://github.com/lucasnotfound59/script-studio/releases/latest) 下载新版 script-studio.zip，解压到**这部剧所在的上一级文件夹**（和剧本文件夹并排，不要放进剧本文件夹里）。然后在助手里选中这个上一级文件夹，说 **“读 script-studio/SKILL.md，把「剧名」这部剧的工具升级到新版”**。升级会先预览，并保留你的作品、自定义提示词和进度。升级完以后，照常在剧本文件夹里新开对话继续写。

在助手里说 **“检查剧本工作台更新”** 查看版本，说 **“更新剧本工作台”** 更新本地安装；需要同步某部剧时，再说 **“把这部剧的工具升级到新版”**。默认按口令检查，避免打断写作。网络不可用仍可使用本地已装版本。

**通过 npm 命令安装的用户**，也可以在原作品父目录手动执行：

```sh
npx --yes --registry=https://registry.npmjs.org script-studio-workbench@latest check-update
npx --yes --registry=https://registry.npmjs.org script-studio-workbench@latest update
```

通过 GitHub Release 安装时，同一条安装命令也支持把末尾的 `install` 换成 `update`，获取 GitHub 标记的最新稳定版。

**直接解压 ZIP 的用户**，请在 [Release 页面](https://github.com/lucasnotfound59/script-studio/releases/latest) 查看稳定版。下载同一 Release 的 ZIP 与 SHA256SUMS，核对 SHA-256 后解压到新的空目录，并让助手读取新版的 SKILL.md。

更新本地安装后，新建剧自动使用新版模板。已有剧本可以单独升级，先预览，再更新官方规则与脚本，保留作品数据、自定义提示词和运行进度。

### ChatGPT Work

1. 在 ChatGPT 侧栏打开 **Plugins → Skills → Add → Upload from your computer**，选择上面的 ZIP。等扫描完成，确认技能可用。这一步每个工作区只需做一次。
2. 在桌面 **Work** 打开新任务，选择允许保存作品的文件夹，说 **“新建剧本”**。
3. 看到新项目文件夹，且助手开始问你集数、单集时长，就可以开始立项了。以后写这部剧，在它的文件夹里新开任务，说 **“继续”**。

要验证只装一次，在同一个作品目录新开另一个 Work 任务，说 **“新建剧本”**。应当多出独立的项目文件夹。指定一个已经用过的剧名时，助手应提示同名。

技能上传取决于账号和工作区权限。如果没有 Skills 或 Upload 入口，请检查工作区设置。[OpenAI 的技能安装说明](https://help.openai.com/en/articles/20001066-skills-in-chatgpt) · [Work 使用本地文件夹](https://learn.chatgpt.com/docs/get-started-with-work)

**发给同一工作区的编剧**：由维护者上传一次，在 Skills 中找到剧本工作台，打开 **⋯ → Share**，授权给编剧并复制分享链接。编剧打开链接安装，也可在 **Skills → Shared with me** 找到它并点 **Install**。之后在 Work 里选择作品文件夹，说“新建剧本”。

### Gemini 解压用法

把同一个 ZIP 解压到作品目录中，保留里面的 `script-studio` 文件夹。在能读写该作品目录的桌面任务里说：

> 读 script-studio/SKILL.md，帮我新建剧本。

新剧会与解压出的工具目录并列保存。下次新建另一部剧，可以继续使用这个工具目录。

### 维护者

改动模板或 skill 后，同步更新 `package.json` 和 `template/_工具/版本.md` 的工具版本。运行 `python3 -m pytest -q` 和 `npm test`，再运行 `python3 scripts/build_release.py`。发布 `dist/script-studio-blank.zip`、`dist/script-studio.zip`、`dist/script-studio-workbench.tgz` 和 `dist/SHA256SUMS` 到与版本对应的 GitHub Release，用 `npm publish ./dist/script-studio-workbench.tgz --access public --registry=https://registry.npmjs.org` 发布同一份 tarball。Work 公开插件单独构建并送审，见 [提交准备](docs/work-plugin.md)。

制作下一版本时，在 `scripts/build_skill.py` 的 `RELEASE_MANIFESTS` 中固定上一版本已发布 `assets/manifest.json` 的 SHA-256，保留对应的 `releases/manifests/<版本>.json`。项目升级器以这些发布记录识别被本地修改过的官方文件。

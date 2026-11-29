# 剧本工作台

在桌面 AI 助手里写长篇电视剧。每部剧有自己的文件夹，保存分集、人物、文风、正文与进度。

**[下载最新安装包](https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio.zip)** · [所有版本](https://github.com/lucasnotfound59/script-studio/releases)

## 一句话安装（无需 Node.js）

把下面这句话复制到 ChatGPT Work 或 Gemini：

```text
请从 https://github.com/lucasnotfound59/script-studio/releases/latest 获取最新版 script-studio.zip，用平台自带的技能安装功能把完整的「剧本工作台」保存到我的技能库，让我以后新开对话说“新建剧本”时就能调用它；如果你无法直接下载、上传或确认，请给我 ZIP 的直达链接并告诉我下一步点哪里，全程无需安装 Node.js。
```

如果助手提示需要你上传，点上方的“下载最新安装包”，把 ZIP 上传到当前平台的技能库并启用。完成后，新开一个能读写作品文件夹的对话，只说 **“新建剧本”**，看看助手是否创建了一个独立的空白项目。

### 一条命令安装

电脑装有 Node.js 18 或以上时，在存放作品的文件夹打开终端，运行一次：

```sh
npx --yes --package=https://github.com/lucasnotfound59/script-studio/releases/latest/download/script-studio-workbench.tgz script-studio install
```

这会在当前目录创建 `script-studio/`。让能读写这个目录的助手执行 **“读 script-studio/SKILL.md，新建剧本”**。每部剧都有自己的目录。没有 Node.js 可以直接下载上面的 ZIP，解压后使用相同口令。ChatGPT 工作区的技能安装另见下节。

npm 官方仓库的 `latest` 为 1.2.0 或更高版本时，还可使用短包名安装（首次公开发行需要维护者批准）：

```sh
npx --yes --registry=https://registry.npmjs.org script-studio-workbench@latest install
```

### 检查更新与升级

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

改动模板或 skill 后，同步更新 `package.json` 和 `template/_工具/版本.md` 的工具版本。运行 `python3 -m pytest -q` 和 `npm test`，再运行 `python3 scripts/build_release.py`。发布 `dist/script-studio.zip`、`dist/script-studio-workbench.tgz` 和 `dist/SHA256SUMS` 到与版本对应的 GitHub Release，用 `npm publish ./dist/script-studio-workbench.tgz --access public --registry=https://registry.npmjs.org` 发布同一份 tarball。Work 公开插件单独构建并送审，见 [提交准备](docs/work-plugin.md)。

制作下一版本时，在 `scripts/build_skill.py` 的 `RELEASE_MANIFESTS` 中固定上一版本已发布 `assets/manifest.json` 的 SHA-256，保留对应的 `releases/manifests/<版本>.json`。项目升级器以这些发布记录识别被本地修改过的官方文件。

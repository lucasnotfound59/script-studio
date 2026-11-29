# Script Studio 的 ChatGPT Work 公开插件草稿

此草稿供后续公开目录提交使用。发布负责人准备好本次发布的 `package.json` 和 `dist/script-studio.zip` 后，在仓库根目录运行以下命令即可生成并检查最终文件。

```sh
python3 scripts/build_work_plugin.py
python3 -m zipfile -l dist/script-studio-work-plugin.zip
python3 -m pytest -q tests/test_work_plugin.py
```

构建器从 `package.json` 读取 SemVer 版本，与技能 ZIP 的 `_工具/版本.md` 核对。版本不一致时，请先重新生成本次发布的技能 ZIP。插件名固定为 `script-studio`。ZIP 根目录的 `plugin.json` 使用 Agent Plugins 1.0 格式。唯一技能位于 `skills/script-studio/SKILL.md`，同目录中的安装和更新脚本、模板及 SHA-256 清单均来自独立技能 ZIP。需要试打包时，可用 `--output` 指定临时文件。

## 本次打包的目录信息

| 字段 | 草稿内容 |
| --- | --- |
| 显示名和分类 | Script Studio · Creativity |
| 开场提示 | “新建剧本。”、“在我选的作品目录里新建剧本《雾港》，从集数和单集时长开始立项。”、“检查更新，告诉我当前剧本项目的工具版本。” |
| 网站 | [Script Studio 仓库](https://github.com/lucasnotfound59/script-studio) |
| 支持 | [Script Studio Issues](https://github.com/lucasnotfound59/script-studio/issues) |

这两条 GitHub 地址由发布负责人提供并负责开通，公开访问和支持入口尚待验证。

## 提交前待办

1. **确认发布者与四个公开网址。** 选择已验证的个人或组织身份，确认所需的域名验证。仓库公开后，用未登录浏览器确认首页能识别插件、用途及发布者，Issues 页面有可用的求助渠道。另行发布与实际数据处理及使用方式一致的隐私政策和服务条款，再将已核实的地址写入 `interface.privacyPolicyURL` 和 `interface.termsOfServiceURL`。目录字段均位于 `extensions["com.openai"]` 下。
2. **补齐英文简介与图标。** `interface.shortDescription` 可用 “Start a TV writing project”（最多 30 个字符）。`interface.longDescription` 可用 “Create a Chinese-language TV writing project in a folder you choose. Start with a working title, then plan the episode count and runtime. Each project keeps its own outlines, characters, drafts, and progress.” 确认文案后，将方形 PNG 加入插件根目录下的 `assets/`，并在 `interface.logo` 和 `interface.composerIcon` 引用。目录图标至少 256 × 256，输入框图标至少 48 × 48，每张上限 5 MiB。两处可共用一张图。
3. **确认发布范围与说明。** 发布负责人确认国家或地区、是否涉及付费，以及所需翻译。随后填写适用的 `publication.countries`、`review.commerce`、付费详情及 `publication.translations`。显式空国家列表会取消地区限制。核对本版变更后可将 “Packages the Script Studio project template and setup skill for ChatGPT Work.” 用作 `publication.release_notes`。
4. **检查最终 ZIP，再办理提交。** 补齐以上材料后重新打包，检查版本、图标引用和完整文件清单。用包内的命名示例在具备目录写权限的 Work 环境试用，核对新目录、剧名和立项提问。该技能包适用技能审核流程，可免 MCP 测试用例、演示视频及审核账号。获得单独授权后，由发布负责人在提交门户创建草稿、核对导入的元数据、完成所需扫描和声明，再提交审核。审核通过后由发布负责人决定何时公开。

格式依据为本地 OpenAI Plugin Creator 的 `create-plugin/references/plugin-packages.md`、`zip-requirements.md`，以及 `prepare-plugin-submission/references/listing.md`、`review-materials.md`。

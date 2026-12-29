# 维护 Inkwell 的 Mac 版本

写作者只需要打开 Inkwell.app，见[使用说明](../README.md)。以下命令均在仓库的 `inkwell/` 目录运行。制作本地应用和安装介质不会发布文件，也不会更新任何现有安装。

## 构建条件

- 使用搭载 Apple M 系列芯片的 Mac 和 Apple 命令行开发工具，包括 Swift、Clang、lipo、otool 和 codesign。面向 macOS 14.0 及以上的通用 arm64 指令集编译，所有 M 系列机型使用同一份安装包。
- 使用包含 arm64 的 Node.js 24.22.3 和 python.org CPython 3.14 框架。当前测试用的是 3.14.3。构建时只将 arm64 部分放入应用，保留本机已安装的运行时原件。构建器核对 Node 版本和许可文件摘要。首次构建会从 Node 的官方 GitHub 仓库读取对应的 LICENSE，缓存到 `.runtime/packaging/`。
- 编译本地向量助手需 CMake 3.22 以上和 Ninja。构建脚本从 [llama.cpp](https://github.com/ggml-org/llama.cpp/tree/7b923e60af99239b876f33c192b736623ab573cf) 的官方仓库取得固定源码包并核对 SHA-256。只构建原生 arm64 计算助手和内嵌的 Metal 着色器，随应用一起签名。不会打包 GGUF 权重、作品或数据库。
- 保留同级仓库文件 `../dist/script-studio.zip` 和 `../template/`。只将已经固定摘要的空白工作台清单中的文件放进应用，并逐项核对模板内容。升级模板时应先审查清单，禁止直接把本机作品目录打包进去。
- 以下磁盘映像制作流程另用 uv 和 Python 3.11 隔离打包工具。运行应用不依赖这些工具。

```sh
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org
npm run build:mac
npm run test:mac
uv venv .runtime/packager --no-project --python 3.11
uv pip install --python .runtime/packager/bin/python -r macos/tools/requirements.txt --default-index https://pypi.org/simple --only-binary :all:
npm run package:mac
(cd artifacts && shasum -a 256 -c SHA256SUMS)
```

首次输出到 `artifacts/`。构建器遇到已有应用或同名安装包会停止。要保留先前的候选版本，可以指定一个新的项目内子目录。

```sh
npm run build:mac -- --dest .runtime/next-mac
python3 -B tests/packaged_mac.py .runtime/next-mac/Inkwell.app
npm run package:mac -- --dest .runtime/next-mac
```

打包脚本先验证签名、标识、版本和架构，再生成带「应用程序」快捷方式的 DMG 和单独的 ZIP。文件名以 `-macOS-arm64` 标识架构。在只读挂载和解压后再次逐项检查主程序、助手工具和动态库，任何多架构文件都会让打包检查停止。校验值写入 SHA256SUMS，可用于发现传输损坏。

## 窗口与数据

- `launcher/App.swift` 使用 AppKit、WKWebView、系统菜单及文件选择器。主进程启动专用回环服务，父子管道传递每次启动生成的窗口认证信息和文件夹选择结果。外部网页无法直接使用应用端口。关闭窗口触发保存检查，父进程退出时服务随之结束。
- 主窗口在用户偏好里记下首次选用的端口，以保留同一来源的草稿和对话。若端口已占用，应用会提示重试，不会接管其他窗口或重新分配一个空白存储空间。
- `launcher/Studio.c` 仅加载随包提供的 CPython 库。剧本脚本来自已核实的模板与应用自身的工作流模块。PDF 由系统 PDFKit 读取。随包许可见「帮助 → 开源组件许可」。
- 正文留在作者选择的目录里。默认应用数据存放在用户资源库的 `Application Support/Inkwell`。本机窗口和浏览器的 Web 存储分开。导出对话只应保存在本人可访问的地方。
- 不打包 Codex、Google 账号、服务密钥、开发机设置、浏览器资料和个人稿件。测试时必须使用独立项目。

## 复测

运行 `npm run test:updates` 可离线检查版本排序、工作台标签隔离、自动检查间隔、地址与摘要限制、下载后篡改和重试。以下两条命令用于实际联网核对。第二条在临时目录运行应用的更新客户端，用旧版本号触发可用更新提示，再按当前版本检查不会重复更新。测试会下载并比对公开的安装盘，不会替换用户应用。

```sh
npm run test:updates -- --live
npm run test:updates -- --verify-published artifacts/0.10.0-local/Inkwell-0.10.0-macOS-arm64.dmg --from-app artifacts/0.9.0-local/Inkwell.app --from-app artifacts/0.8.2-local/Inkwell.app
```

第二条命令以 0.10.0 的构建目录为例。`--from-app` 可重复传入，先核对每个旧包的签名和应用标识，再读取版本。每个版本分别通过正式 Swift 客户端查询公开更新源。首个版本继续实际下载、校验、复核隔离标记并比对安装包字节。不会启动或替换旧应用。没有留存旧应用时省略这组参数，测试将以 0.5.0 作为起始版本。

`npm run test:mac` 在独立目录中启动发行包里的服务，检查跨来源请求、窗口认证、新书、剧本流程、PDF 提取和本机 HTTP 测试接口。默认不会调用任何模型。

以下命令使用独立应用标识编译带自检功能的窗口，连续启动两次验证输入、存盘和恢复。不要把 QA 应用作为发行包。

```sh
python3 -I -B macos/tools/build_app.py --dest .runtime/window-check --qa
python3 -B tests/mac_window.py '.runtime/window-check/Inkwell QA.app'
```

以下命令使用本机 Chrome 与 Playwright 测试两份隔离配置之间的对话导入导出、四步教程及剧本队列。剧本导入默认使用本地协议测试服务，检查限流、续读和原稿保护。测试中的界面截图用于生成两页中文 PDF、离线指南和一份可独立打开的介绍页，输出位于 `output/`。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install playwright==1.66.0
.venv/bin/python -B tests/desktop_web.py artifacts/Inkwell.app
.venv/bin/python -B tests/desktop_import.py artifacts/Inkwell.app
.venv/bin/python -B macos/tools/quick_start.py
.venv/bin/python -B macos/tools/preview.py
```

以下两条独立命令各会使用一轮已登录的 Codex 订阅额度。第一条核对选区、流式增量、并行输入、接受与撤销。第二条用新建的两集 DOCX 验证阅读、定位、预览和建项目。测试只会发送临时示例，运行时不要用原稿替换它。

```sh
VERIFY_CODEX=1 .venv/bin/python -B tests/packaged_live.py artifacts/Inkwell.app
VERIFY_CODEX=1 .venv/bin/python -B tests/desktop_import.py artifacts/Inkwell.app
```

## 作品记忆验证

开发者可以额外构建独立安装的测试版。它使用独立的应用标识和配置，不含 QA 接口。

```sh
python3 -I -B macos/tools/build_app.py --dest artifacts/preview --preview
```

可复现的测试稿、题目与执行命令在 [记忆系统验收](../docs/记忆系统验收.md)。正式安装包与测试版使用相同的服务及向量助手。源码 Web 版需要执行 `python3 -B macos/tools/build_embedding.py` 后才能使用标准模式。轻量检索不需要编译向量助手。

### 本地源码包

完成验收记录后，在 `inkwell/` 内运行 `python3 -B macos/tools/source_bundle.py`。输出位于 `artifacts/版本号-source/`，包含 Inkwell 源码、锁文件、测试、文档、同级空白工作台模板和用于核对清单的原工作台 ZIP。解压时保留顶层目录结构。脚本会核对每份模板文件的摘要，并跳过安装包、缓存、依赖目录、模型权重和个人数据库。源码包只供本机交付，不属于 GitHub 发布附件。

## GitHub 应用发布

Mac 应用读取 `lucasnotfound59/script-studio` 的公开 Releases 列表。应用只识别 `inkwell-v主版本.次版本.修订号` 格式的正式标签和完全匹配的 `Inkwell-版本-macOS-arm64.dmg` 资源。未发布的草稿、GitHub 预发布、工作台标签、没有有效 SHA-256 的新包都不会被提供给用户安装。仓库的 Latest 专供原剧本工作台，应用不依赖这个别名。

每次发布先更新应用版本和构建号，准备对应的 `macos/releases/inkwell-v版本.md`，完成上述构建、验收和中文指南生成。如构建在子目录，可传入 `npm run prepare:github -- --dest artifacts/0.10.0-local`，默认目录为 `artifacts/`。命令在 `.runtime/github-版本/` 核验并单独备好 DMG、ZIP、PDF 和 SHA256SUMS。这一步不会上传任何文件。

得到发布授权后，在 GitHub 建立同名独立草稿，用 `--latest=false` 明确保留工作台的 Latest。仅上传已核验的四个文件。公开前逐个比对 GitHub 的附件大小和摘要，并确认说明、目标提交和标签。发布草稿时显式设置 `make_latest` 为字符串 `false`。发布后核实原 Latest 的 ID、标签和附件摘要不变，再用上面的联网检查核对下载。详细参数见 [GitHub Releases API](https://docs.github.com/en/rest/releases/releases)。

## 正式发布前

本地默认使用临时签名。要公开分发，先取得发布授权和有效的 Developer ID Application 签名身份。构建器可通过 `--identity` 使用获准的签名身份和强化运行时。应按 [Apple 公证说明](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) 完成相应的签名、公证和票据附加，再核对最终产物的摘要，并在未安装过该应用的 Mac 上测试下载和首次打开。此仓库的本地打包步骤不会自动提交公证、购买服务、上传或公开发布。

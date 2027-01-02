# 在 Windows 和 macOS 上安装照片工作台

[上手练习](../README.md#第一次使用) · [使用指南](USAGE.md) · [设计思路](DESIGN.md)

第一次试用可以只看内置的海边样片。你不需要先准备私人照片，也不需要把模型密钥填进插件。

## 使用市场预构建包

在 DSH 插件页选择「添加插件」，粘贴下方完整地址。安装完成后启用「照片工作台」。如果之前使用本地目录安装，继续使用原来的方式更新即可，无需重复安装。

```text
https://github.com/ImShaoJun/dsh-photo-studio/releases/latest/download/dsh-plugin-photograph.tgz
```

这个包从同一版本的三个原生 ZIP 组装，包含 Windows x64、macOS arm64 和 macOS x64 所需的预编译依赖。直接安装仓库源码可能触发 pnpm 的构建脚本限制。建议使用上面的预构建包，也可以按下文安装单平台 ZIP。两种方式均不含可选的 Chinese-CLIP 权重与 ART。

## 1. 准备环境

| 项目 | 要求 |
| --- | --- |
| 宿主 | DeepSeek Harness 桌面版，插件 0.32.4 声明支持 `>=0.2.2-rc.5 <0.5.0-0` |
| 离线包 | Windows x64、macOS arm64 或 x64，包含插件运行依赖。接收者无需安装 Git、Node.js 或 npm |
| 源码安装 | Windows 或 macOS、Node.js 24.4 以上的 24.x 版本、随 Node.js 安装的 npm。用 Git 获取源码时还需要 Git |
| 照片 | 示例图库随插件提供。可选择电脑或外接硬盘上的照片文件夹 |
| 模型 | 本地浏览、筛选、手动选片无需模型。AI 选片使用 DSH 默认模型，附图需要模型支持图像输入 |
| 精修（可选） | 已安装 [ART](https://artraweditor.github.io/) 时可直接使用本机 ART-cli。不使用 ART 也能用 JPEG 快速预览、手动调整和导出 |

### 本地搜图模型

插件包包含对应平台的 ONNX Runtime，模型单独安装。Windows x64、Apple 芯片 Mac 和 Intel Mac 使用相同的权重与词表。请先开启工作台本地缓存。约需 720 MiB 存放模型，重装时还需要相同大小的临时空间。

- **在线安装**　在工作台点「本地搜图 → 下载并启用」。下载器只访问固定的 Hugging Face 模型资源及其分发地址，遵循宿主进程的 HTTP_PROXY、HTTPS_PROXY 和 NO_PROXY 环境设置。不会发送照片、文件路径或搜索词。下载过程中可以关闭弹窗继续浏览，或点「取消安装」。
- **离线安装**　把下表三个文件按原名放在同一文件夹。点「导入本地模型」选中该文件夹，也可以粘贴绝对路径。下载和导入都会检查大小和 SHA-256。工作台只复制这三个文件到当前配置的模型目录。请使用表中对应的版本，其他同名文件无法通过检查。

| 文件 | SHA-256 |
| --- | --- |
| [cn_clip_vision.onnx](https://huggingface.co/felixdu/chinese-clip-vit-base-patch16-onnx/resolve/47080d16c631d8416d2e6b155c59f8fd2c322e98/cn_clip_vision.onnx) | `980020bf226e528a202de26c6a6186df125b74c612b09cfcd797a082e046b628` |
| [cn_clip_text.onnx](https://huggingface.co/felixdu/chinese-clip-vit-base-patch16-onnx/resolve/47080d16c631d8416d2e6b155c59f8fd2c322e98/cn_clip_text.onnx) | `5ddc2d8971b09acda8063048003d18cca9b587f089a1c0a4df7d35624bd0fcea` |
| [vocab.txt](https://huggingface.co/OFA-Sys/chinese-clip-vit-base-patch16/resolve/36e679e65c2a2fead755ae21162091293ad37834/vocab.txt) | `45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c` |

图文模型来自 [OFA-Sys Chinese-CLIP](https://huggingface.co/OFA-Sys/chinese-clip-vit-base-patch16)，使用 [felixdu 的 ONNX 转换版](https://huggingface.co/felixdu/chinese-clip-vit-base-patch16-onnx)。存放位置随配置区分，位于 Windows 的 `%LOCALAPPDATA%\DSH-Photograph` 或 macOS 的 `~/Library/Caches/DSH-Photograph` 下。系统清理本地缓存文件后可能需要重新导入。

开发验证可运行 `npm run test:semantic -- "/模型目录的绝对路径"`。显式传 `--download` 代替路径时会下载一次模型。测试在临时目录中用海岸样片验证编码、排序、重启、清理，不读取用户图库。在原生机器运行 `npm run package:offline` 时，设置 `PHOTOGRAPH_TEST_CLIP` 为绝对路径或 `--download` 可在解压后的包中运行相同测试。手动触发 GitHub Actions 时可勾选 `test_clip`。

### 使用 ART

**只想选片或使用 JPEG 快速修图，可以跳过这一步。** ART 单独安装。工作台从 v0.26.1 起支持安装后直接重新检测。

1. 打开真实目录中的 RAW 或 RAW＋JPEG 照片，点「修图」。未检测到 ART 时，画面上方会显示「启用 RAW 精修」。
2. 核对显示的平台，点「下载 ART」。系统浏览器会打开对应的官方安装包，工作台不会自动安装，也不会把照片传出去。Windows 和 Apple 芯片 Mac 使用 [ART 1.26.12](https://github.com/artraweditor/ART/releases/tag/1.26.12)，Intel Mac 使用 [ART 1.26.11](https://github.com/artraweditor/ART/releases/tag/1.26.11)。若版本与系统不兼容，可在 [ART 下载页](https://artraweditor.github.io/Downloads.html) 找到其他版本。
3. 按下方说明安装。回到原来的修图页，点「重新检测」。检测到 ART 后，未调整的照片自动进入 RAW 显影。若已有 JPEG 调整，工作台会保留当前效果，可在「显影方式」中切换到 RAW。
4. 想稍后安装，点「继续使用 JPEG 预览」。在当前图库中提示会收起，点修图栏的「启用 RAW 精修」即可重新展开。没有 JPEG 预览的 RAW 不提供此选项。示例图库和纯 JPEG 照片不显示安装提示。

从旧版升级插件时需要完全退出并重开 DSH 一次，以加载新版后台。已在使用新版时，单独安装 ART 后可直接检测。

**macOS** 可从 [ART 官方下载页](https://artraweditor.github.io/Downloads.html) 找到适合系统与芯片的版本。将 `ART.app` 放在 `/Applications` 或 `~/Applications`，先正常打开一次，再回工作台点「重新检测」。插件按上述顺序检查 [官方应用包](https://github.com/artraweditor/ART/blob/1.26.12/tools/osx/bundle_ART.py) 的标识、1.26 以上的 1.x 版本和 `Contents/MacOS/ART-cli`。只识别标准应用目录，不接受从照片目录指定可执行文件。未找到适合本机的 ART 时仍可使用 JPEG 快速预览，不能使用依赖 ART 的显影和逐步复查。ART 1.26.12 的 [发布附件](https://github.com/artraweditor/ART/releases/expanded_assets/1.26.12) 中只有 arm64 版 macOS 安装包。

**Windows** 插件启动时按版本从高到低查找 `%ProgramFiles%\ART\版本号\ART-cli.exe`，支持形如 `1.26.5` 的 1.x 版本（1.26 起，实测 1.26.5）。离线包不含 ART。安装到默认目录后点「重新检测」，不需要另配 MCP、模型密钥或 Lightroom。可在 PowerShell 中检查安装目录。

```powershell
Get-ChildItem -Path "$env:ProgramFiles\ART\*\ART-cli.exe"
```

检测成功后也可以打开示例图库，进入已有任务点「修图」。右上角应显示「JPEG · 标准」，切到「手动调整」，拖动曝光应看到实时预览。松手等「高清预览已更新」出现后，点「对比前后」。实际 RAW 测试需打开自己的目录，检查右上角是否显示「RAW · 标准」或「RAW · 参考机内」。工作台识别出松下 RW2 的内嵌预览时，默认优先「RAW · 参考机内」。点画面上方的「对比机内」检查色调。已有保存版保留原显影方式。遇到相机格式不支持或超出大小限制时，有 JPEG 预览的照片可切换到「机内 JPEG」或「快速预览 · JPEG」。

「先看方案」还需要 DSH 的图像附件服务和支持看图的默认模型。进入「修图 → AI 对话」，将「AI 查看」选为「当前效果」，再将输入框下的「直接调整」切换成「先看方案」，输入「提亮海面，保留灯塔周围的雾」。点「生成方案」会调用一次模型并发送当前预览的缩略图。看完计划，点「只做这一步」可验证一次渲染和复查。若未出现入口，先检查是否正在使用 ART 引擎，更新插件后完全退出并重新打开 DSH。

## 2. 准备插件目录

在 [最新版本](https://github.com/ImShaoJun/dsh-photo-studio/releases/latest) 的 Assets 中下载对应平台的 ZIP 和同名 `.sha256` 文件。解压后的目录名为 `dsh-plugin-photograph`。GitHub 自动生成的 Source code 包不含依赖。

### 在 Mac 上安装

1. 按 DSH 运行架构选包。Apple 芯片原生运行选 `darwin-arm64`，Intel 芯片或通过 Rosetta 运行的 x64 宿主选 `darwin-x64`。文件名有 `preview` 时，表示在其他系统交叉打包，只完成静态检查。
2. 将 ZIP 和同名 `.sha256` 放在同一目录。在终端进入该目录后运行 `shasum -a 256 -c "实际文件名.zip.sha256"`，确认结果为 OK 后解压。建议将整个插件文件夹放入 `~/Applications` 下的固定位置。不要混用 Windows 包或从旧目录覆盖 node_modules。
3. 在 Finder 中选中含 `package.json` 和 `node_modules` 的文件夹，按 Option + Command + C 复制完整路径，再按第 3 节安装。
4. 先用示例图库验证选片、调色和导出。打开真实照片时，可用系统选择器、粘贴完整路径或输入 `~/Pictures/旅行`。外接硬盘示例为 `/Volumes/照片盘/旅行`。存在访问限制时，请检查「系统设置 → 隐私与安全性 → 文件与文件夹」中的相关权限。不要将照片目录当作插件安装目录。
5. 从源码安装时在 Mac 上进入源码目录，用与 DSH 架构一致的 Node.js 运行 `npm ci --ignore-scripts --include=optional`、`npm run check` 和 `npm test`，然后复制 `pwd` 显示的路径。

### 在 Windows x64 上安装

选择文件名以 `-win32-x64.zip` 结尾的安装包。

1. 将 ZIP 和校验文件放在同一目录。建议在该目录的 PowerShell 里执行下方命令，按实际版本修改文件名。如果校验失败，请重新获取同一批附件。
2. 将 ZIP 完整解压到固定位置，例如 `D:\Plugins`。进入解压出的 `dsh-plugin-photograph` 文件夹，确认能看到 `package.json`、`cordis.patch.yml` 和 `node_modules`。
3. 复制这个文件夹的完整路径，例如 `D:\Plugins\dsh-plugin-photograph`，直接去第 3 步。不需要运行 npm。安装后也请保留整个文件夹。

```powershell
$zip = 'dsh-plugin-photograph-0.32.4-win32-x64.zip'
$expected = (Get-Content -LiteralPath "$zip.sha256" -TotalCount 1).Split(' ')[0]
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) { throw '校验失败' }
'校验通过'
```

离线包只包含插件和运行依赖。DSH 桌面端需提前安装。浏览和手动选片可以离线使用，调用远程模型仍需要网络。

### 从源码安装

在 Windows 的 PowerShell 里运行 `node --version` 和 `npm --version`。如果系统找不到命令，安装 Node.js 后重新打开终端。如果 PowerShell 阻止了 `npm.ps1`，下面的 `npm` 可改用 `npm.cmd`。

**已经有源码**，在资源管理器打开包含 `package.json`、`package-lock.json`、`client.js` 和 `cordis.patch.yml` 的目录，右键选择「在终端中打开」。解压 ZIP 后也按这个方法定位目录。插件可以放在照片目录之外。

在准备存放插件的目录中运行以下命令。

```powershell
git clone https://github.com/ImShaoJun/dsh-photo-studio.git dsh-plugin-photograph
Set-Location -LiteralPath .\dsh-plugin-photograph
```

在插件根目录安装依赖并检查文件。首次安装通常需要联网。若这个目录已经链接给正在运行的 DSH，请先完全退出 DSH，`npm ci` 会重建 `node_modules`。

```powershell
npm ci --ignore-scripts
npm run check
(Get-Location).Path
```

检查通过会看到以 `PASS` 开头的提示。最后一行输出的是插件绝对路径，例如 `D:\Plugins\dsh-plugin-photograph`。复制这条路径，下一步会用到。仓库包含生成好的客户端，正常安装无需再次构建。

## 3. 在 DSH 里启用

1. 打开桌面版左侧的「插件」，点「添加插件」。如果出现来源菜单，选「安装第三方插件」。
2. 在「包名或地址」中粘贴上一步的完整目录路径，不加引号。不要选照片文件夹、上一级目录或单个 JS 文件。
3. 点「安装」。完成后选「立即启用」。如果刚才直接关闭了对话框，可以到「已安装」中打开「照片工作台」的开关。
4. 如果提示重启，等其他任务结束，从「应用 → 退出」完全退出桌面端，再打开 DSH。左侧或「更多」中应出现「照片工作台」。

本地目录安装会链接到插件目录，运行时也会使用其中的依赖。请保留该目录和 `node_modules`。打包与本地链接机制可查阅 [DSH 官方插件安装文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md)，界面说明见 [DSH 插件管理器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-plugin-manager/README.zh.md)。

## 4. 用样片验证

点「打开样片」进入示例图库。首次使用会看到 6 张海岸照片和 3 个预设任务。可以先[用灯塔和帆船练习换片](../README.md#第一次使用)，也可以自己新建一组。以下步骤无需模型。

1. 点「自己选片」，将任务名改为「海边明信片」，数量选 2。直接按顺序点两张照片，想看大图可以点文件名，再点「选入这组」。
2. 点「保存这一版」，检查顺序后点「确认 2 张」。切换到另一个任务再回来，确认结果应仍然可见。
3. 选中一张，点「修图」，在「手动调整」里稍微降低高光。对比效果后点「保存到任务」。
4. 点「导出整组 · 2 张」进入预览，核对后点「下载 2 张 JPEG · ZIP」。解压后应看到按顺序编号的两张照片。

**可选的 AI 验证。** 在 DSH 中选好支持图片的默认模型。锁定第一张，选中第二张，点「继续讨论」。输入「换一张有浪花的近景」，核对缩略图张数后点「换第 2 张」。比较两版，第一张应留在原位，之前的确认清单应保持不变，直到你再次确认。即使使用样片，调用模型也可能计费。

## 5. 打开自己的照片

在「选择目录」里选择直接存放照片的子目录，例如 `D:\Pictures\Coast`，检查界面上的路径，再点「授权并打开」。不要选择盘符根目录、网络共享路径或通过符号链接、目录联接跳转的路径。

- 「工作台首页」列出最近打开的 5 个目录和其中最近更新的 12 个任务。重启后在任务旁选择「继续选片」或「继续修图」，核对路径并授权即可恢复。清空最近列表会隐藏首页记录，任务仍保存在本机。可在「选择目录」右侧下拉菜单中清除历史、清空缓存，或关闭磁盘缓存。卸载前如不想保留缓存，请先在此清理。
- 只扫描当前层，支持的文件按文件名配对后分批载入，不设总数上限。同名 RAW 和 JPEG 显示为一张。若升级后仍提示只载入部分文件，请完全退出并重启 DSH，再重新打开目录。
- 授权后，DSH 助手可以通过插件工具查询当前路径、索引、标记、建议和单张缩略图。切到示例图库不会自动撤回此前的真实目录授权。完全退出 DSH 可结束当前授权。
- 建议先用默认的快速选片。超过 36 张时由本地选出候选。精细选片会额外发送最多 24 张较大的缩略图，包括可能已经分析过的照片。全面审阅对选定范围分批处理。
- 点击输入框左下角的照片数量可以调整范围，旁边的下拉菜单可以切换选片方式。核对输入框下方的发送提示，再点「AI 选片」。展开「选片设置」可关闭「允许 AI 查看照片」。关闭后仍会发送问题、文件名和相关元数据。详见 [AI 能看到什么](USAGE.md#ai-能看到什么)。

## 验证跨任务复用

在同一目录、同一 DSH 配置和模型下，保持默认设置，用快速选片提交一个小范围选片要求。回到「目录概览」，用相同范围再建一个任务，检查是否显示「AI 会参考已有分析，这次不发送图片」。此时仍需文字调用。也可以进「全部照片」，按已有描述中的词语搜索，不调用模型。真实目录关闭后要重新授权。示例图库的描述只留在本次插件会话中。

要删除本机已有的 AI 描述，在「选择目录」旁的下拉菜单点「清除全部 AI 描述」。该操作覆盖这个 DSH 配置下所有图库和模型的画面描述，保留任务与已确认清单。清空或关闭磁盘缓存也会清除这些描述。上述操作不清除 DSH 附件或已发送的数据。

## 更新、停用和卸载

**更新离线包**时，先校验新包并完全退出 DSH。将旧插件目录改名留作备份，再解压新版，让含 `package.json` 的文件夹路径与原来一致。重新打开 DSH 验证。不要混用两版的 `node_modules`，也无需运行 npm。

**更新同一个 Git 目录**，先完全退出 DSH，再在插件根目录执行以下命令。若有本地修改，先保存好改动。只有当前分支已关联上游时才执行第一行。

```powershell
git pull --ff-only
npm ci --ignore-scripts
npm run check
```

重新打开 DSH，重新授权原来的目录。使用源码 ZIP 的用户可在退出 DSH 后更新原目录中的源码，再执行后两行。若更换安装位置或来源，在「插件 → 已安装」卸载旧条目，按上面的步骤重新添加。

**临时停用**可以关掉插件开关。要移除链接，在「已安装」打开插件详情，点「卸载」并确认。任务、标记和建议保存在 DSH 的本地存储中，卸载插件后仍可能保留。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| GitHub 显示 404，或克隆得到空目录 | 核对仓库地址和 `main` 分支。也可以从上方的最新版本链接下载离线包。 |
| 安装提示找不到插件或版本不兼容 | 检查路径是否直接包含 `package.json`，核对 DSH 版本及 `npm run check` 的输出 |
| 升级 DSH 后提示版本不兼容 | DSH 0.4.0-rc.1 请使用照片工作台 0.10.2 或更新版本。开发目录已链接时，从「应用 → 退出」完全退出后重新打开。离线安装请按上文更新，保留原安装路径和 DSH 用户数据。 |
| 左侧没有「照片工作台」 | 检查「已安装」里的启用开关。界面提示需重启时完全退出再打开 |
| 打开目录时出现 `/api/photograph.dispatch: HTTP 400` | 旧版插件和 DSH 0.3.0-rc.1 的认证接口不兼容。升级到 0.10.1 或更新版本，通过「应用 → 退出」完整退出再打开。开发目录已更新时只需要重启并重新授权 |
| 出现 `Unknown Photograph operation.` | 客户端与旧后台可能同时运行。完全退出 DSH，确认使用同一份插件，再启动并重新授权 |
| 模型只能处理文本 | 取消附图后询问时间、设备等索引信息。判断画面内容需要支持图片的模型 |
| 只有 RAW 文件，部分照片没有预览 | 当前优先读同组 JPEG，部分松下 RW2 可读内嵌 JPEG。识别出 RAW 文件不代表能显示它。可检查同名 JPEG 或单张信息中的可选解码功能 |
| 缺少 `sharp` 或原生依赖 | 离线包请确认系统和 DSH 运行架构均与包名一致，校验后完整解压到新目录。源码安装请确认 Node 版本，退出 DSH 后在本机重新运行 `npm ci --ignore-scripts --include=optional` |
| 旧任务只能查看 | 备选范围内的文件可能缺失、被替换或不在本次载入范围。核对目录和文件后重新扫描，必要时新建任务 |

# 照片工作台维护指南

[项目首页](../README.md) · [工作流配置](workflows/release.yml) · [已发布版本](https://github.com/ImShaoJun/dsh-photo-studio/releases)

## 本地开发

使用 Node.js 24.4 以上的 24.x 版本和 npm。在仓库根目录运行以下命令。若 DSH 已链接这个目录，运行 `npm ci` 前请先完全退出 DSH，因为它会重建 `node_modules`。

```sh
npm ci --ignore-scripts --include=optional
npm run build
npm run check
npm test
```

界面源码和样式在 `src/client/`，`client.js` 由 `scripts/build.mjs` 生成。EXIF、缩略图和显影逻辑在 `src/host/`，前后端共用的规则在 `src/shared/`。改动界面后请同步提交生成的 `client.js`。测试使用隔离目录和生成的素材。

## 本地验证离线包

在 Windows x64、Apple 芯片 Mac 或 Intel Mac 的 Git 工作区运行 `npm run package:offline`。脚本读取 Git 跟踪的打包文件，在临时目录安装锁定的依赖，打包后重新解压、检查并测试。成品 ZIP 和 SHA-256 校验文件在 `dist/`。

新增运行文件时，检查 `package.json` 的 `files` 列表，确保文件已纳入 Git。说明文档使用的界面截图放在 `.github/assets/`，不随插件打包。

`npm run package:offline -- --preview-mac=arm64` 和 `--preview-mac=x64` 可以在其他平台生成 Mac 预览包，只做静态检查。正式发布使用对应架构的原生运行器。

## 发布版本

日常推送 `main`、修改文档和提交拉取请求都不会触发当前发布工作流。

1. 更新 `package.json`、`package-lock.json` 和相关说明中的版本号，完成构建、测试和提交。核对提交身份、标签身份和文件清单，避免提交私人照片、视频、凭据或个人邮箱。
2. 将经过检查的提交推送到 `main`。给该提交打上对应的 `v主版本.次版本.修订号` 标签，只推送本次要发布的标签。
3. 在 [Actions](https://github.com/ImShaoJun/dsh-photo-studio/actions/workflows/release.yml) 检查 Windows x64、macOS arm64、macOS x64 三个打包任务。它们核对标签和软件包版本，并测试解压后的安装包。
4. 三个任务成功后，发布任务会校验三个 ZIP，创建 Release 并上传 ZIP 和同名 `.sha256` 文件。核对发布页的六个附件。

## 手动构建和补发

GitHub 要求对该仓库具备写入权限才能[手动运行工作流](https://docs.github.com/zh/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)。普通访客可以查看配置、日志和发布结果。

打开 [Photo studio offline releases](https://github.com/ImShaoJun/dsh-photo-studio/actions/workflows/release.yml)，选择 **Run workflow**，使用 `main` 分支的工作流。

- 只做构建验证时，将 `tag` 留空。任务会打包、运行测试并上传构建产物，跳过发布。
- 已推送标签但没有生成 Release 时，先核对对应运行记录和发布页。确认需要补发后，填写已存在的版本标签。工作流会检出该标签的代码，发布步骤不会覆盖已有的同名 Release。

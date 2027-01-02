# 照片工作台 · DSH Photo Studio

在 DeepSeek Harness（DSH）里用中文搜照片、以图搜图、选片、修图并按顺序导出 JPEG。一次拍摄可以分别做成朋友圈组图、旅行故事和 RAW 精修清单。原片始终只读。

[**下载 Windows / macOS 安装包**](https://github.com/ImShaoJun/dsh-photo-studio/releases/latest) · [安装指南](docs/INSTALL.md) · [使用指南](docs/USAGE.md)

**安装**　Windows x64、Apple 芯片和 Intel Mac 都可在 DSH 的「插件 → 添加插件」中粘贴下面的预构建包地址。离线安装请下载对应平台的 ZIP，解压到固定位置后选择 `dsh-plugin-photograph` 文件夹。

```text
https://github.com/ImShaoJun/dsh-photo-studio/releases/latest/download/dsh-plugin-photograph.tgz
```

## 从一批照片中找到想要的画面

**本地搜图**　打开「本地搜图」下载或导入 Chinese-CLIP，在真实目录的「全部照片」中输入“海边的灯塔”，点「按画面搜」。可以直接选用结果，也可以交给 AI 继续挑选。搜图本身只用本机 CPU，无需 Python 或在线模型。[模型安装](docs/INSTALL.md#本地搜图模型) · [搜索与索引](docs/USAGE.md#本地搜图)

![在本地目录的六张海岸照片中搜索“海边的灯塔”，结果按相关性排列](.github/assets/search-ui.jpg)

**语义选片和换片**　同一批照片里试试“选六张孩子在沙滩玩耍的照片”和“选六张有海浪和灯塔的风景照”。安装本地模型后，大范围选片会先按主题找候选。点「选片理由」可核对检索词和入围照片。图库单选一张可「以图搜图」。[查看发送范围与调用费用](docs/USAGE.md#语义初选和智能换片)

## 第一次使用

打开「照片工作台 → 打开样片 → 选两张照片发朋友圈」。

**① 选片**　锁定灯塔，把渔港换成帆船，点「确认 2 张」。

![选中第二张，请 AI 把渔港换成帆船，也可以点底部的换一张手动挑选](.github/assets/selection-ui.jpg)

**② 修图**　调亮灯塔，对比前后，满意后点「保存到任务」。

也可以从图库独立修一张。点「保存调整」后，图库显示带「已修」标记的缩略图。点「显示原图」切回原片预览。

![拖动分隔线，查看灯塔提亮前后的差别](.github/assets/edit-ui.jpg)

**③ 导出**　点「导出整组」，按顺序下载两张 JPEG。

![整组预览里，第一张是调亮的灯塔，第二张是帆船](.github/assets/export-ui.jpg)

## AI 能看到什么

原片只读。使用 AI 前，请核对将发送的文字、拍摄信息和缩略图。[隐私与费用](docs/USAGE.md#ai-能看到什么)

本项目公开源码，暂未采用开源许可证。

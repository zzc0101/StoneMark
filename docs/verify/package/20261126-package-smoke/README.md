# Windows 打包冒烟验证记录

- 运行编号：`20261126-package-smoke`
- 开始时间：2026-12-03T16:14:37.003Z
- 结束时间：2026-12-03T16:14:57.239Z
- 打包产物：`.artifacts/d01/package/StoneMark-win32-x64/StoneMark.exe`
- 总体状态：**通过**
- 工作区服务实例：`stonemark-5580-1796314480293`

## 逐步验证结果

| 步骤 | 项目 | 状态 | 截图证据 | 备注 |
| --- | --- | --- | --- | --- |
| 0 | 校验打包产物（StoneMark.exe、workspace-service、pipe helper、随包运行时） | 通过 | — | {"exeBytes":250093056,"pipeHelper":"stonemark-pipe-a399811d47f0a0cf-32408901b7c54900dbce2e36dd7dedee74c6d3d38c9625bdf4ad0d4d7721c493.exe","bundledNodeBytes":93944648} |
| 1 | 打开项目 | 通过 | [`01-open-project.png`](01-open-project.png) | {"workspaceId":"ws-c61e3232-e3f0-48b6-8267-e3a61fd9add2","projectName":"订单验收样例 R18"} |
| 2 | 工作台 | 通过 | [`02-workbench.png`](02-workbench.png) | {"revisionId":"R1","pageId":"orders.list","pagePath":"modules/orders/list.html","composited":true,"controls":{"hasAllPages":true,"hasViewport":true,"hasScenario":true,"hasRecord":true}} |
| 3 | 标注保存一条 | 通过 | [`03-annotate.png`](03-annotate.png) | {"reviewId":"问题-f9d8d3f1-1f3c-4203-9a22-68f190f88726","candidate":"1. ◆ 石标 订单评审样例 · R18","pagePath":"modules/orders/list.html"} |
| 4 | 看板 | 通过 | [`04-board.png`](04-board.png) | {"status":"readyForReview","column":"待验收","reviewRevisionId":"R2","pagerHidden":true,"noDragCopy":true} |
| 5 | 详情 | 通过 | [`05-issue-detail.png`](05-issue-detail.png) | {"reviewId":"问题-f9d8d3f1-1f3c-4203-9a22-68f190f88726","hasEvidenceImage":true,"commentSaved":true} |
| 6 | 对比通过 | 通过 | [`06-compare.png`](06-compare.png) | {"finalStatus":"passed","passedBoardScreenshot":"06b-compare-passed.png"} |
| 7 | 演示全屏 | 通过 | [`07-present-fullscreen.png`](07-present-fullscreen.png) | {"enteredFullscreen":true,"exitedFullscreen":true,"chromeUnoccluded":true,"composited":true} |
| 8 | 分享只读 | 通过 | [`08-share-readonly.png`](08-share-readonly.png) | {"openedIn":"popup","readOnlyLabel":"只读评审","hasPreviewImage":true,"publishedIssueCount":1} |
| 9 | 导出 | 通过 | [`09-export.png`](09-export.png) | {"fileName":"StoneMark-smoke-export.zip","bytes":37735639,"openExportFolderVerified":true} |
| 10 | 设置切深色 | 通过 | [`10-settings-dark.png`](10-settings-dark.png) | {"theme":"dark","backgroundColor":"rgb(14, 24, 19)","persisted":"dark","aiTabScreenshot":"10b-settings-ai-dark.png","recordingCanvasVisible":true,"recordingScreenshot":"10c-recording-dark.png","homeRealStats":true,"homeDarkScreenshot":"10d-home-dark.png","archivedTabPresent":true} |

## 截图文件检查

- [`01-open-project.png`](01-open-project.png)：1424×835，76054 字节，PNG=true（原生窗口 capturePage）
- [`02-workbench.png`](02-workbench.png)：1424×835，122594 字节，PNG=true（原生窗口与 WebContentsView 预览合成）
- [`03-annotate.png`](03-annotate.png)：1424×835，117612 字节，PNG=true（原生窗口 capturePage）
- [`04-board.png`](04-board.png)：1424×835，57336 字节，PNG=true（原生窗口 capturePage）
- [`05-issue-detail.png`](05-issue-detail.png)：1424×835，105995 字节，PNG=true（原生窗口 capturePage）
- [`06-compare.png`](06-compare.png)：1424×835，106428 字节，PNG=true（原生窗口 capturePage）
- [`06b-compare-passed.png`](06b-compare-passed.png)：1424×835，57058 字节，PNG=true（原生窗口 capturePage）
- [`07-present-fullscreen.png`](07-present-fullscreen.png)：2560×1440，189849 字节，PNG=true（原生窗口与 WebContentsView 预览合成）
- [`08-share-readonly.png`](08-share-readonly.png)：1280×840，65279 字节，PNG=true（原生窗口 capturePage）
- [`09-export.png`](09-export.png)：1424×835，68048 字节，PNG=true（原生窗口 capturePage）
- [`10-settings-dark.png`](10-settings-dark.png)：1424×835，57266 字节，PNG=true（原生窗口 capturePage）
- [`10b-settings-ai-dark.png`](10b-settings-ai-dark.png)：1424×835，70971 字节，PNG=true（原生窗口 capturePage）
- [`10c-recording-dark.png`](10c-recording-dark.png)：1424×835，108470 字节，PNG=true（原生窗口与 WebContentsView 预览合成）
- [`10d-home-dark.png`](10d-home-dark.png)：1424×835，83067 字节，PNG=true（原生窗口 capturePage）

- 原始结构化结果：[`result.json`](result.json)

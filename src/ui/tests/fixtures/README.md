# 截图识别回归测试样本

这些图片来自上游 StrongholdAssistant v1.5.0 的
`src/StrongholdAssistant.Tests/TestData`（GPL-3.0-only），是 Windows 端真实游戏截图
（PC 1920×1080 / 2000×1125 / 1600×1024），不是 Android 手机截图。

为了控制交付体积，这里只保留 7 张有代表性的图，并把 PNG 转成 JPEG（质量 95）：

| 文件 | 上游来源 | 覆盖 |
| --- | --- | --- |
| `shop-closure-live-05.jpg` | `live398/05.jpg` | Closure 全屏、4 张卡、回合/资金、实际价签 |
| `shop-closure-live-15.jpg` | `live398/15.jpg` | 有一张卡名没读出来（褐果）但价签可见，必须留给用户修正 |
| `shop-closure-live-13-battle.jpg` | `live398/13.jpg` | 战斗画面，不应误报商店 |
| `shop-closure-tier4-gray.jpg` | `shop-tier4-gray.png` | Closure、6 张卡、`Miss.Christine` 等英文名 |
| `shop-terminal-tier1-color.jpg` | `shop-terminal-tier1-color.png` | Terminal、顶部没有 HUD 的商店裁切 |
| `shop-ursus-ui100-2000x1125.jpg` | `shop-ursus-ui100-2000x1125.png` | Ursus、2000×1125、收店栏/资金 |
| `shop-closure-round1-1600x1024.jpg` | `shop-closure-round1-1600x1024.png` | 1600×1024 非标准分辨率、闭店布景 |

`live398-truth.tsv` 是上游 49 帧 live398 的人工标注；回归测试只用其中包含的样本行，
`tests/shopRecognition.test.mjs` 的合成黑边/缩图用例由 `shop-closure-live-05.jpg` 生成。

说明：上游标注里有些帧明确写「允许未知」（鼠标、购买确认、卡片滑入动画遮挡）。
完整 49 帧的评估结果见 `docs/PHASE2-TEST-REPORT.md`；本目录的 7 张图只用于仓库内可重复的回归。

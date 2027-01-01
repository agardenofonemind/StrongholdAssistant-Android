# 卫戍协议助手 Android.6-dev | v1.6.0 接入记录

本轮基于 Android.5（15005）建立独立开发版本 1.5.0-android.6-dev（15006）。原有 3C 文档只代表旧基线。适配日期 2027-01-01，修改者 Codex。本文记录开发时的接入边界。

## 手机用户能看到什么

进入“本局 → 手动试摆”，选择地图、选择干员，点空格录入。选中干员后再点另一格会移动或交换，点箭头改朝向。先摆好原阵和整备区，再点“以当前阵容试摆”。试摆保留原格身份，同名干员可以独立调整。需要重新录入时点“还原退出”，换地图前先清空棋盘。窄屏可横滑。棋盘为暂存草稿，不写入游戏，不会同步当局实况或自动存档。清局会重建组件。

**没有接入自动推荐、叠层与漏怪数。** 未估算不能解释为零。当前不支持拖动、固定召唤物占位、自动读朝向或从推荐开始。编辑中允许暂时下空场，后续计算前必须拒绝空阵。地图检查只验证地形、双方可放置性和试摆人数上限，不保证能按游戏操作顺序完成。

## 对照上游

[发布说明](https://github.com/LBEILC/StrongholdAssistant/releases/tag/v1.6.0) 与 [标签差异](https://github.com/LBEILC/StrongholdAssistant/compare/v1.5.0...v1.6.0)。完整标签比较见证据包 diff.txt。两个标签的 data 目录未发现内容差异。未把上游整棵 UI 覆盖进手机工程。

|上游变更|处理|证据与下一步|
|---|---|---|
|src/ui/src/lib/placement.ts 与 tests/placement.test.mjs|原样引入，保留 GPL 声明和原版测试|复用 layoutOf、movePiece、facePiece、overrides。测试中的 WebView2 回包不代表 Android 原生模拟|
|FieldBoard、PlacementComparison、MatchPage|以 MobileBoard.svelte 在本局页提供触屏入口|手机没有可用的 field 或 replayTable。原版 FieldBoard 的数据条件无法满足。保留原组件以供后续完整接入|
|FieldUnit.facing、PlacementPreviewRequest 与响应|补齐 API 类型和桌面桥调用|standalone 和 mock 明确返回不可用。本机试摆不走假推演|
|GarrisonBoardStore.cs:62–66、GarrisonBoard.cs:73、OperatorProfile.cs:362|tools/mobile_board.py 从随包地图和档案生成 mobileBoard.json|10 张地图，地面与特殊地面可放，近战不能放高台。使用棋盘列 -2 至 9，行 0 至 4。整备区遵循 PlacementPreview.cs 的 row=0、col=1 至 10，不能套用截图投影坐标|
|HostApi.PlacementPreview.cs:11–77、PlacementAdapter.cs:267、PlacementPreview.cs:22–84|暂缓真实计算|上游先有场景和推荐，校验 basedOn、computedAt，取消旧任务，计算后再核对场景。前端单有移动列表不能推算战斗|
|Windows 监听诊断、安装路径修复|保留为桌面差异|安卓不使用 Windows 监听组件及原生模板路径。没有把该平台的状态混入手机来源|
|连续识别|沿用旧版本的本地 OCR，增加任务有效期与商品资格检查|处理旧审查 D02、D03 的已复现路径。未证明系统撤销共享、后台冻结或设备恢复行为。仍须处理 D04–D12|

## 下一轮如何做真实推演

1. 先在开发环境提取 C# 的 PlacementScene 和静态数据加载边界，用上游 PlacementPreviewTests.cs 建立基准。ASPAssistant.Core.csproj 引用 OpenCvSharp4.runtime.win、System.Drawing.Common 和 Maa，不能直接整体嵌进现有 Java 应用。先验证能否隔离不依赖 Windows 的计算子集，再决定是否采用 WebAssembly 或独立移植。用户手机不承担构建和电脑端服务。
2. 定义可校验的现场快照。必须区分局号、回合、地图、干员原格、朝向、精锐、装备、无法移动的格位、敌群路线、策略和已知盟约层数。允许明确手填，缺数据返回原因，不伪造推荐。先计算固定摆法，再开放搜索。
3. 对照 PlacementPlanner.Evaluate、ClearSimulator 和 PlacementComparison，将现场、推荐、试摆三列分别输出。固定种子与同一场景比较漏怪、叠层、未估算和假设。覆盖交换、环移、重名、满员、禁放、超时、旧推荐失效、空场。试摆不能污染实际阵容和悬浮窗。
4. 在真实 Android 上做离线加载、切游戏、横竖屏、撤销共享及连续一局测试。保留来源、耗时、错误原因，不保存原始屏幕或登录令牌。签名与旧版不一致时禁止指示用户卸载重装。

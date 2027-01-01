# 高效雅雅 · 卫戍协议助手 Android

《明日方舟》卫戍协议非官方 Android 移植。基于 [StrongholdAssistant v1.5.0](https://github.com/LBEILC/StrongholdAssistant/releases/tag/v1.5.0)，引入 [v1.6.0](https://github.com/LBEILC/StrongholdAssistant/releases/tag/v1.6.0) 的部分试摆逻辑。与上游作者及游戏官方无隶属关系。

**[下载 D04 测试 APK](https://raw.githubusercontent.com/agardenofonemind/StrongholdAssistant-Android/87534b0da951e6ab7e8db19b420235e2f5e73546/D04/StrongholdAssistant-D04-test.apk)** · [手机测试说明](docs/手机测试说明.txt) · [提交问题](https://github.com/agardenofonemind/StrongholdAssistant-Android/issues)

Android 7.0 起，建议更新系统 WebView。只需下载后缀为 .apk 的文件。独立包名 `com.lbeilc.stronghold.android.d04test`，使用临时测试签名。可与原包名版本并存，数据独立，后续版本可能无法覆盖安装。尚未通过 Android 真机验收。

## 第一次使用

1. 打开「高效雅雅 D04 测试」，先查看图鉴和阵容，在「本局 → 手动试摆」尝试放置、交换和还原。
2. 选一张商店截图，核对资金、商品和价格。识别在本地进行，结果可能有误。请先核实再操作。
3. 需要实时读取时，在「设置 → 关于」开始屏幕捕获，再开启实时识别。手动填入资金后可点「解除」恢复识别。等级和升级费只能手填。详见 [D04 修改记录](docs/D04.md)。
4. 悬浮窗按需授权。系统支持时只共享游戏，避免展示个人消息。用完停止捕获，确认系统共享标志消失。联网功能可能访问第三方服务，测试不需要登录。提交反馈前请遮挡账号和通知内容。

当前没有自动购买、自动布阵推荐、叠层或漏怪推演。识别测试使用桌面游戏样本和模拟输入，手机分辨率、切换应用和长时间运行仍需验证。详见 [v1.6.0 接入范围](docs/V16-INTEGRATION.md)。

## 从源码构建

建议使用 Linux x86_64、Node.js 24、JDK 17、Android SDK Platform 35、Build Tools 34.0.0 和 35.0.0、Platform Tools。设置 JAVA_HOME 和 ANDROID_HOME。首次下载 npm、Gradle 8.9 及 Android 依赖需要联网。

```bash
chmod +x android/gradlew
bash build-android.sh
cd src/ui
npm test
npm run check
```

APK 在根目录的 dist 下。默认使用本机调试密钥，签名与下载版不同。自有签名请参阅 [签名说明](android/keystore/README.md)。请勿提交私钥。仓库包含 Android 构建依赖的广场共享接口，不包含独立服务器部署。

## 许可与来源

程序采用 [GPL-3.0-only](LICENSE)，按原样提供，不作担保。感谢 LBEILC、StrongholdAssistant 贡献者及 Android 移植参与者。详见 [移植沿革](docs/移植记录.md)、[上游许可](LICENSE.upstream) 与 [NOTICE](NOTICE)。

游戏美术、数据、样本、字体和识别模型等分别遵循各自权利与条款，代码许可不授予这些素材的额外使用权。请查阅 [资源出处](ASSETS.md) 和 [第三方声明](src/ui/public/licenses)。

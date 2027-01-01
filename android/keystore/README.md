# 发布签名

源码包**不包含私钥和密码**。`android/app/build.gradle` 在未配置 `SA_KEYSTORE` 时会使用本机 debug 签名构建 release APK，足以用于个人安装测试。

要使用自己的发布密钥，请先创建 JKS（不要把文件提交到仓库），然后通过环境变量提供：

```bash
export SA_KEYSTORE=/absolute/path/to/your-release.jks
export SA_KEYSTORE_PASSWORD='<store-password>'
export SA_KEY_ALIAS='<key-alias>'
export SA_KEY_PASSWORD='<key-password>'
./build-android.sh
```

四个变量需同时设置。`SA_KEYSTORE` 是 JKS 的绝对路径；其余三个是密钥库密码、别名和密钥密码。本仓库的 `keystore/` 目录只放本说明。

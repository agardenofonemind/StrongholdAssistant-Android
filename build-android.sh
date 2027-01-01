#!/usr/bin/env bash
# 重建 Android 版：Svelte 界面（VITE_PLATFORM=android）→ Android assets → 签名 APK。
# 依赖：Node.js 20.19+、JDK 17、Android SDK（platform-tools、platforms;android-35、build-tools;35.0.0）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ "$(uname -s)" = "Linux" ]; then
  # aapt2 / Gradle 需要 UTF-8 locale 才能处理中文资源文件名
  export LANG="${LANG:-C.UTF-8}"
  export LC_ALL="${LC_ALL:-C.UTF-8}"
fi

echo "==> 构建界面资源（Android 目标）"
cd "$ROOT/src/ui"
npm ci
VITE_PLATFORM=android npm run build

echo "==> 复制的 Android assets"
rm -rf "$ROOT/android/app/src/main/assets/www"
mkdir -p "$ROOT/android/app/src/main/assets"
cp -a dist "$ROOT/android/app/src/main/assets/www"

echo "==> 构建 Release APK"
cd "$ROOT/android"
if [ -z "${ANDROID_HOME:-}" ] && [ ! -f local.properties ]; then
  echo "错误：请先设置 ANDROID_HOME，或在 android/local.properties 写 sdk.dir=/path/to/android-sdk" >&2
  exit 1
fi
GRADLE_ARGS=()
if [ "$(uname -m)" = "aarch64" ] || [ "$(uname -m)" = "arm64" ]; then
  if [ -x /opt/android-tools/aapt2 ]; then
    # Ubuntu arm64 没有 arm64 aapt2，使用 qemu-user 运行 Google 的 x86_64 版（详见 README）
    GRADLE_ARGS+=("-Pandroid.aapt2FromMavenOverride=/opt/android-tools/aapt2")
  else
    echo "提示：aarch64 Linux 上通常需要 aapt2 的 qemu 包装，见 README「在 arm64 Linux 上构建」。" >&2
  fi
fi
./gradlew --no-daemon "${GRADLE_ARGS[@]}" :app:assembleRelease

VERSION="$(sed -n "s/^ *versionName '\(.*\)'/\1/p" app/build.gradle | head -1)"
mkdir -p "$ROOT/dist"
OUT="$ROOT/dist/StrongholdAssistant-v${VERSION}.apk"
cp app/build/outputs/apk/release/app-release.apk "$OUT"
( cd "$ROOT/dist" && sha256sum "$(basename "$OUT")" > SHA256SUMS.txt )
echo "==> 完成：$OUT"
cat "$ROOT/dist/SHA256SUMS.txt"

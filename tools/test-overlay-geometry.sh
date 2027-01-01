#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# 3A：没有 Android 依赖的悬浮窗位置边界自测。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
javac -encoding UTF-8 -d "$TMP" \
  "$ROOT/android/app/src/main/java/com/lbeilc/stronghold/android/OverlayGeometry.java" \
  "$ROOT/android/app/src/test/java/com/lbeilc/stronghold/android/OverlayGeometrySelfTest.java"
java -cp "$TMP" com.lbeilc.stronghold.android.OverlayGeometrySelfTest

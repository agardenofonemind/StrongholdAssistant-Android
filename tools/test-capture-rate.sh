#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# 3B 纯 Java 捕获限速/实际 FPS 自测。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
javac -encoding UTF-8 -d "$TMP" \
  "$ROOT/android/app/src/main/java/com/lbeilc/stronghold/android/CaptureRate.java" \
  "$ROOT/android/app/src/test/java/com/lbeilc/stronghold/android/CaptureRateSelfTest.java"
java -cp "$TMP" com.lbeilc.stronghold.android.CaptureRateSelfTest

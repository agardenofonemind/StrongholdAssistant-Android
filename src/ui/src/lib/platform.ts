// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-26) for StrongholdAssistant; see PORTING.md.
// Android 移植版标记。APK 里页面由 WebViewAssetLoader 从 https://app.local 提供；
// 开发 / 截图校验时用 `VITE_PLATFORM=android` 构建。
export const IS_ANDROID =
  (typeof location !== 'undefined' && location.hostname === 'app.local') || import.meta.env.VITE_PLATFORM === 'android'

/** 移植版基于的桌面版标签 */
export const ANDROID_BASE_VERSION = '1.5.0'
/** 展示给用户的版本（也决定「这一版有什么新东西」是否弹出） */
export const ANDROID_VERSION = `${ANDROID_BASE_VERSION}-android.6-dev`

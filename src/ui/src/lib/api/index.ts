// Modified for the Android port on 2026-12-26; see PORTING.md.
// 界面只从这里取数据：Android 移植版走独立宿主，在宿主的 WebView2 里走消息桥，在浏览器里（npm run dev）用假数据
import type { Api } from './types'
import { IS_ANDROID } from '../platform'

export const api: Api = IS_ANDROID
  ? (await import('../standalone')).standaloneApi
  : window.chrome?.webview
    ? (await import('./bridge')).bridgeApi
    : (await import('./mock')).mockApi
export type * from './types'
export type { OverlayStatus } from '../overlayTypes'
export type { CapturedFrame, FrameSourceKind, ScreenCaptureStatus, ScreenCaptureResources, ScreenCaptureState } from '../captureTypes'
export type { LiveMatchState, LiveField, LiveCardField, LiveFieldStatus, LiveFrameObservation, LiveRecognitionConfig } from '../liveRecognition/types'

/** 界面报错送进宿主日志，诊断包里能看到；送不出去就算了，不能让报错再报错 */
export function reportUiError(where: string, error: unknown) {
  const text = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  console.error(where, error)
  api.logUiError(`${where}: ${text}`.slice(0, 4000)).catch(() => {})
}

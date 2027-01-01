// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
// 实时屏幕捕获与统一 FrameSource 的契约。画面数据只在内存里流转，不写文件、不上传。
export type FrameSourceKind = 'gallery' | 'live'

/** 一次识别可用的单帧。识别模块只依赖这些字段，不关心整屏捕获还是相册截图。 */
export interface CapturedFrame {
  source: FrameSourceKind
  /** data URL；只在当前 JS 内存里，由调用方用完即弃 */
  image: string
  width: number
  height: number
  /** 捕获/选取时间，epoch ms */
  timestamp: number
  /** 会话内递增；相册来源每次选取递增 */
  frameNumber: number
  /** 画面旋转角度（0/90/180/270）；相册截图已由原生 EXIF 转正，为 0 */
  rotation: number
  /** 捕获会话；相册来源可省略 */
  sessionId?: string
}

export type ScreenCaptureState =
  | 'idle'
  | 'awaiting_consent'
  | 'starting'
  | 'capturing'
  | 'paused'
  | 'stopped'
  | 'denied'
  | 'error'

export interface ScreenCaptureResources {
  mediaProjection: boolean
  virtualDisplay: boolean
  imageReader: boolean
  surface: boolean
}

export interface ScreenCaptureStatus {
  supported: boolean
  state: ScreenCaptureState
  /** 服务持有会话（含启动中/暂停）；不代表正在产帧 */
  active: boolean
  capturing: boolean
  paused: boolean
  awaitingConsent: boolean
  width: number | null
  height: number | null
  rotation: number
  frameNumber: number
  targetFps: number
  actualFps: number
  sessionId: string | null
  lastFrameAt: number | null
  lastError: string | null
  reason: string | null
  contentVisible: boolean
  hasLatestFrame: boolean
  resources: ScreenCaptureResources
  /** Android 14+ 系统对话框支持选择单个应用/整屏 */
  appSharing: boolean
  message?: string
}

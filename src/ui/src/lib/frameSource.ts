// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
// 统一 FrameSource：后续识别只调用 nextFrame()/latestFrame()，无需区分相册或实时来源。
import type { CapturedFrame, FrameSourceKind } from './captureTypes.ts'

export interface FrameSource {
  readonly kind: FrameSourceKind
  /** 取一帧供识别。相册来源会打开选择器；实时来源返回当前最新帧（可能为 null）。 */
  nextFrame(): Promise<CapturedFrame | null>
  /** 不触发新的捕获/选择，只返回来源当前在内存中的最新帧。 */
  latestFrame(): Promise<CapturedFrame | null>
  /** 释放来源持有的引用；实时来源不会停止全局屏幕捕获。 */
  dispose(): Promise<void>
}

export interface GalleryFrameSourceOptions {
  pickImage: () => Promise<string | null>
  measure: (dataUrl: string) => Promise<{ width: number; height: number }>
  now?: () => number
}

export interface LiveFrameSourceOptions {
  getLatestFrame: () => Promise<CapturedFrame | null>
}

/** 浏览器/WebView 里量 data URL 图片的像素尺寸；Node 单测通过注入 measure 绕开 DOM。 */
export function measureImageDataUrl(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      reject(new Error('当前宿主无法读取图片尺寸。'))
      return
    }
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => reject(new Error('无法读取图片尺寸。'))
    img.src = dataUrl
  })
}

/** 相册截图来源：每次 nextFrame 主动选一张图，最新一张仅留内存。 */
export function createGalleryFrameSource(options: GalleryFrameSourceOptions): FrameSource {
  const now = options.now ?? (() => Date.now())
  let latest: CapturedFrame | null = null
  let frameNumber = 0
  return {
    kind: 'gallery',
    async nextFrame() {
      const image = await options.pickImage()
      if (!image) return null
      const { width, height } = await options.measure(image)
      if (!(width > 0 && height > 0)) throw new Error('相册截图尺寸无效。')
      frameNumber += 1
      latest = {
        source: 'gallery',
        image,
        width,
        height,
        timestamp: now(),
        frameNumber,
        rotation: 0,
      }
      return latest
    },
    async latestFrame() {
      return latest
    },
    async dispose() {
      latest = null
    },
  }
}

/** 实时捕获来源：只读当前内存最新帧；启停/权限由屏幕捕获控制接口负责。 */
export function createLiveFrameSource(options: LiveFrameSourceOptions): FrameSource {
  return {
    kind: 'live',
    async nextFrame() {
      const frame = await options.getLatestFrame()
      return frame ? { ...frame, source: 'live' } : null
    },
    async latestFrame() {
      const frame = await options.getLatestFrame()
      return frame ? { ...frame, source: 'live' } : null
    },
    async dispose() {
      // 不停止全局捕获；调用方负责 stop，避免一个识别任务意外关掉其他消费者。
    },
  }
}

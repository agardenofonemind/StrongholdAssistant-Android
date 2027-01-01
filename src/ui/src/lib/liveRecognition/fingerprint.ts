// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3C); see PORTING.md.
// 只用于判断“有效区域是否变化”的低分辨率亮度指纹；不保留图片、不写盘。
import type { RgbaImage, NormBox } from '../recognition/types.ts'
import type { LiveRecognitionConfig } from './types.ts'

export const FINGERPRINT_WIDTH = 128
export const FINGERPRINT_HEIGHT = 72

/** 取归一化有效区域（商店识别的去黑边内容区）的块平均亮度。 */
export function contentFingerprint(image: RgbaImage, content: NormBox): Uint8Array {
  const out = new Uint8Array(FINGERPRINT_WIDTH * FINGERPRINT_HEIGHT)
  const x0 = Math.max(0, Math.floor(content.x * image.width))
  const y0 = Math.max(0, Math.floor(content.y * image.height))
  const rw = Math.max(1, Math.min(image.width - x0, Math.round(content.width * image.width)))
  const rh = Math.max(1, Math.min(image.height - y0, Math.round(content.height * image.height)))
  for (let gy = 0; gy < FINGERPRINT_HEIGHT; gy++) {
    const sy0 = y0 + Math.floor(gy * rh / FINGERPRINT_HEIGHT)
    const sy1 = y0 + Math.floor((gy + 1) * rh / FINGERPRINT_HEIGHT)
    for (let gx = 0; gx < FINGERPRINT_WIDTH; gx++) {
      const sx0 = x0 + Math.floor(gx * rw / FINGERPRINT_WIDTH)
      const sx1 = x0 + Math.floor((gx + 1) * rw / FINGERPRINT_WIDTH)
      let sum = 0
      let count = 0
      // 每块最多取 4 个采样点；比遍历整块快，同时减少单像素闪烁。
      for (let sy = sy0; sy < Math.max(sy0 + 1, sy1); sy += Math.max(1, Math.ceil((sy1 - sy0) / 2))) {
        for (let sx = sx0; sx < Math.max(sx0 + 1, sx1); sx += Math.max(1, Math.ceil((sx1 - sx0) / 2))) {
          const i = (Math.min(image.height - 1, sy) * image.width + Math.min(image.width - 1, sx)) * 4
          sum += image.data[i] * 0.299 + image.data[i + 1] * 0.587 + image.data[i + 2] * 0.114
          count++
        }
      }
      out[gy * FINGERPRINT_WIDTH + gx] = count ? Math.round(sum / count) : 0
    }
  }
  return out
}

export interface FingerprintDelta {
  meanDelta: number
  changedRatio: number
  changedPoints: number
  maxDelta: number
  changed: boolean
}

export function compareFingerprints(
  previous: Uint8Array | null,
  next: Uint8Array,
  config: Pick<LiveRecognitionConfig, 'framePixelDelta' | 'frameChangedRatioThreshold' | 'frameMeanDeltaThreshold'>,
): FingerprintDelta {
  if (!previous || previous.length !== next.length) {
    return { meanDelta: Infinity, changedRatio: 1, changedPoints: Math.max(1, next.length), maxDelta: 255, changed: true }
  }
  let sum = 0
  let changedPoints = 0
  let maxDelta = 0
  const n = next.length
  for (let i = 0; i < n; i++) {
    const d = Math.abs(previous[i] - next[i])
    sum += d
    maxDelta = Math.max(maxDelta, d)
    if (d >= config.framePixelDelta) changedPoints++
    // 只对有明显变化（>= 阈值）的点累计均值？不：整体均值用于捕捉全屏缓慢变化。
  }
  const meanDelta = sum / Math.max(1, n)
  const changedRatio = changedPoints / Math.max(1, n)
  return {
    meanDelta,
    changedRatio,
    changedPoints,
    maxDelta,
    changed: changedPoints > 0 && changedRatio >= config.frameChangedRatioThreshold
      ? true
      : meanDelta >= config.frameMeanDeltaThreshold,
  }
}

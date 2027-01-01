// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3C); see PORTING.md.
// WebView 适配器：只把 3B 最新帧转成 RGBA，再用第二阶段的商店识别核心。
// 不写盘、不上传；一次只缓存当前帧图像，识别完成即清掉引用。
import type { CapturedFrame } from '../captureTypes.ts'
import type { NameCatalog, RgbaImage } from '../recognition/types.ts'
import { decodeImageDataUrl, recognizeShopImage } from '../recognition/browser.ts'
import { inspectShopFrame } from '../recognition/shop.ts'
import { contentFingerprint } from './fingerprint.ts'
import type { LiveCardObservation, LiveFrameInspection, LiveFrameObservation, LiveRecognitionEngine } from './types.ts'

function frameKey(frame: CapturedFrame) {
  return `${frame.sessionId ?? ''}:${frame.frameNumber}:${frame.timestamp}`
}

export function createBrowserLiveRecognitionEngine(catalog: NameCatalog): LiveRecognitionEngine {
  let cached: { key: string; image: RgbaImage } | null = null

  async function imageFor(frame: CapturedFrame) {
    const key = frameKey(frame)
    if (cached?.key === key) return cached.image
    const { image } = await decodeImageDataUrl(frame.image, false)
    cached = { key, image }
    return image
  }

  return {
    async inspect(frame) {
      const image = await imageFor(frame)
      const info = inspectShopFrame(image)
      const inspection: LiveFrameInspection = {
        kind: info.kind,
        theme: info.theme,
        content: info.content,
        signature: contentFingerprint(image, info.content),
        presentSlots: info.presentSlots,
        evidence: info.evidence,
      }
      return inspection
    },
    async recognize(frame, inspection) {
      const image = await imageFor(frame)
      try {
        const result = await recognizeShopImage(image, catalog)
        const cards: LiveCardObservation[] = result.cards.map((card) => ({
          slot: card.slot,
          name: card.name,
          kind: card.kind,
          price: card.price,
          nameConfidence: card.nameConfidence,
          priceConfidence: card.priceConfidence,
          confidence: card.confidence,
          lowConfidence: card.lowConfidence,
          priceFromCatalog: card.priceFromCatalog,
          cardPresent: card.cardPresent,
        }))
        const observation: LiveFrameObservation = {
          frameNumber: frame.frameNumber,
          sessionId: frame.sessionId ?? null,
          timestamp: frame.timestamp,
          shopOpen: result.shopOpen,
          theme: result.theme,
          cards,
          round: result.economy.round,
          money: result.economy.money,
          roundConfidence: result.economy.roundConfidence ?? result.economy.confidence,
          moneyConfidence: result.economy.moneyConfidence ?? result.economy.confidence,
          warnings: result.warnings,
          engine: result.engine,
          elapsedMs: result.elapsedMs,
        }
        return observation
      } finally {
        if (cached && frameKey(frame) === cached.key) cached = null
      }
    },
  }
}

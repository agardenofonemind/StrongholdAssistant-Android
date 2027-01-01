// SPDX-License-Identifier: GPL-3.0-only
// 第三阶段 3C：真实上游截图的无 OCR 分类回归 + 内容指纹逻辑检查。
// 真实截图只验证画面分类/字段摘要；没有 Android 手机截图，也不是 MediaProjection 真机测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectShopFrame } from '../src/lib/recognition/shop.ts'
import { contentFingerprint, compareFingerprints } from '../src/lib/liveRecognition/fingerprint.ts'
import { DEFAULT_LIVE_RECOGNITION_CONFIG } from '../src/lib/liveRecognition/types.ts'
import { decodeImage } from './helpers/recognition-node.mjs'

const fixture = (name) => decodeImage(new URL(`./fixtures/${name}`, import.meta.url))
const SHOP_FIXTURES = [
  'shop-closure-live-05.jpg',
  'shop-closure-live-15.jpg',
  'shop-closure-tier4-gray.jpg',
  'shop-terminal-tier1-color.jpg',
  'shop-ursus-ui100-2000x1125.jpg',
  'shop-closure-round1-1600x1024.jpg',
]

test('真实截图快速分类：6 张商店图进入候选，战斗图不被当作商店候选', () => {
  for (const name of SHOP_FIXTURES) {
    const i = inspectShopFrame(fixture(name))
    assert.equal(i.kind, 'shop_candidate', `${name}: ${i.kind} ${i.evidence.join(',')}`)
    assert.ok(i.presentSlots.length > 0, name)
  }
  const battle = inspectShopFrame(fixture('shop-closure-live-13-battle.jpg'))
  assert.notEqual(battle.kind, 'shop_candidate')
  assert.equal(battle.presentSlots.length, 0)
})

test('真实截图指纹：同一张图稳定，不同图能被识别为变化', () => {
  const a = fixture('shop-closure-live-05.jpg')
  const b = fixture('shop-closure-live-15.jpg')
  const ia = inspectShopFrame(a)
  const ib = inspectShopFrame(b)
  const sa = contentFingerprint(a, ia.content)
  const sb = contentFingerprint(b, ib.content)
  assert.equal(compareFingerprints(sa, sa, DEFAULT_LIVE_RECOGNITION_CONFIG).changed, false)
  assert.equal(compareFingerprints(sa, sb, DEFAULT_LIVE_RECOGNITION_CONFIG).changed, true)
})

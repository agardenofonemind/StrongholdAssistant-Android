// 第二阶段截图识别的回归测试。
// 真实样本来自上游 v1.5.0 的 Windows 截图（见 tests/fixtures/README.md），
// 使用与本机相同版本的 Tesseract.js + 同两份模型，全部离线运行。
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { recognizeShopScreenshot, prepareImage, measureUiScale } from '../src/lib/recognition/shop.ts'
import { resizeImage } from '../src/lib/recognition/image.ts'
import { createOcrPair, decodeImage, encodePng } from './helpers/recognition-node.mjs'

const catalog = JSON.parse(fs.readFileSync(new URL('../src/lib/standalone/catalog.json', import.meta.url), 'utf8'))
const pair = createOcrPair()
const fixture = (name) => decodeImage(new URL(`./fixtures/${name}`, import.meta.url))
const run = (image) => recognizeShopScreenshot(image, { nameOcr: pair.nameOcr, digitOcr: pair.digitOcr, encodePng, catalog })

before(async () => {
  await pair.init()
})
after(async () => {
  await pair.terminate()
})

const compact = (result) => result.cards.map((card) => ({ slot: card.slot, name: card.name, price: card.price }))

test('Closure 全屏：4 张卡、真实价签、回合和资金', async () => {
  const result = await run(fixture('shop-closure-live-05.jpg'))
  assert.equal(result.shopOpen, true)
  assert.equal(result.theme, 'closure')
  assert.deepEqual(compact(result), [
    { slot: 2, name: '盟约之币', price: 1 },
    { slot: 3, name: '褐果', price: 2 },
    { slot: 4, name: '烈夏', price: 2 },
    { slot: 5, name: '拜松', price: 2 },
  ])
  assert.equal(result.economy.round, 1)
  assert.equal(result.economy.money, 4)
  assert.equal(result.cards.every((c) => !c.priceFromCatalog), true)
  assert.equal(result.cards.every((c) => !c.lowConfidence), true)
})

test('低置信度名称保留候选，交给识别面板手动修正', async () => {
  const result = await run(fixture('shop-closure-live-15.jpg'))
  const grey = result.cards.find((c) => c.slot === 4)
  assert.equal(grey?.name, '灰喉')
  assert.equal(grey?.lowConfidence, true)
  assert.ok(grey?.candidates.some((c) => c.name === '灰喉'))
  assert.equal(grey?.price, 2)
  // 真实样本里这张卡的原始 OCR 是“灰史”，必须保留低置信度标记，不能静默当成确定结果。
  assert.notEqual(grey?.rawName.replace(/\s+/g, ''), '灰喉')
})

test('战斗画面不误报商店，也不写商品', async () => {
  const result = await run(fixture('shop-closure-live-13-battle.jpg'))
  assert.equal(result.shopOpen, false)
  assert.equal(result.cards.length, 0)
})

test('Closure 6 张卡：英文名、价格与 0 资金', async () => {
  const result = await run(fixture('shop-closure-tier4-gray.jpg'))
  assert.equal(result.shopOpen, true)
  assert.deepEqual(compact(result), [
    { slot: 0, name: '卫戍推荐信', price: 2 },
    { slot: 1, name: '摆渡人', price: 2 },
    { slot: 2, name: 'Miss.Christine', price: 3 },
    { slot: 3, name: '奥斯塔', price: 3 },
    { slot: 4, name: '空弦', price: 3 },
    { slot: 5, name: '山', price: 3 },
  ])
  assert.equal(result.economy.round, null)
  assert.equal(result.economy.money, 0)
  assert.equal(result.cards.find((c) => c.slot === 0)?.lowConfidence, true)
})

test('Terminal 裁切图：没有顶部 HUD 也能读卡名、价签和资金', async () => {
  const result = await run(fixture('shop-terminal-tier1-color.jpg'))
  assert.equal(result.shopOpen, true)
  assert.equal(result.theme, 'unknown')
  assert.deepEqual(compact(result), [
    { slot: 2, name: '虹彩活血饮料', price: 1 },
    { slot: 3, name: '卡达', price: 2 },
    { slot: 4, name: '慕斯', price: 2 },
    { slot: 5, name: '角峰', price: 2 },
  ])
  assert.equal(result.economy.round, null)
  assert.equal(result.economy.money, 4)
})

test('Ursus 2000×1125：主题、回合和资金', async () => {
  const result = await run(fixture('shop-ursus-ui100-2000x1125.jpg'))
  assert.equal(result.shopOpen, true)
  assert.equal(result.theme, 'ursus')
  assert.deepEqual(compact(result), [
    { slot: 2, name: '虹彩活血饮料', price: 1 },
    { slot: 3, name: '灰喉', price: 2 },
    { slot: 4, name: '陨星', price: 2 },
    { slot: 5, name: '慕斯', price: 2 },
  ])
  assert.equal(result.economy.round, 1)
  assert.equal(result.economy.money, 4)
})

test('1600×1024 非 16:9：卡位仍落在正确槽位', async () => {
  const result = await run(fixture('shop-closure-round1-1600x1024.jpg'))
  assert.equal(result.shopOpen, true)
  assert.deepEqual(compact(result).map((c) => [c.slot, c.name]), [
    [2, '坚守盾牌'],
    [3, '拉普兰德'],
    [4, '烈夏'],
    [5, '慕斯'],
  ])
  assert.equal(result.economy.round, 1)
  assert.equal(result.economy.money, 4)
})

test('UI 缩进的端口与上游 GameUiScale 一致', () => {
  const live = prepareImage(fixture('shop-closure-live-05.jpg'))
  const liveK = measureUiScale(live.working)
  assert.ok(liveK >= 1.1 && liveK <= 1.11, `live k=${liveK}`)
  const ui100 = prepareImage(fixture('shop-ursus-ui100-2000x1125.jpg'))
  const k = measureUiScale(ui100.working)
  assert.ok(k >= 0.99 && k <= 1.01, `ui100 k=${k}`)
})

test('居中 16:9 录屏黑边和 720p 缩图不会丢卡', async () => {
  const original = fixture('shop-closure-live-05.jpg')
  const h = original.height
  const w = original.width
  const contentWidth = Math.round(h * 16 / 9)
  const padding = (2560 - contentWidth) / 2
  assert.equal(padding, 320)
  const padded = {
    width: 2560,
    height: 1080,
    data: new Uint8ClampedArray(2560 * 1080 * 4),
  }
  for (let y = 0; y < h; y++) {
    padded.data.set(original.data.subarray(y * w * 4, (y + 1) * w * 4), (y * 2560 + padding) * 4)
  }
  for (const image of [padded, resizeImage(original, 1280, 720)]) {
    const result = await run(image)
    assert.equal(result.shopOpen, true)
    assert.deepEqual(compact(result).map((c) => c.name), ['盟约之币', '褐果', '烈夏', '拜松'])
    assert.equal(result.economy.round, 1)
    assert.equal(result.economy.money, 4)
  }
})

// 商店截图识别的核心。布局、卡位、主题和价格牌的算法来自上游 Windows 版
// ASPAssistant.Core/Services/ShopReader.cs、ShopLayout.cs、ShopBadge.cs，
// 这里用纯 TypeScript 重写；中文/数字 OCR 由本机 Tesseract.js 完成。
//
// 本阶段不读取棋盘、不自动点击、不录屏。相册里的单张截图识别完就结束。

import type {
  OcrEngine,
  PixelBox,
  PngEncoder,
  RgbaImage,
  ShopCandidate,
  ShopCardRecognition,
  ShopEconomyRecognition,
  ShopRecognitionResult,
  ShopShotReading,
  ShopTheme,
  NameCatalog,
  ShopCardKind,
} from './types'
import {
  binarize,
  clamp,
  connectedComponents,
  cropImage,
  grayscale,
  grayToRgba,
  hsvMask,
  invertGray,
  meanGray,
  otsuThreshold,
  padImage,
  resizeImage,
  trimDark,
} from './image.ts'

export interface Layout {
  top: number
  bottom: number
  nameTop: number
  nameHeight: number
}

const LAYOUTS: Record<Exclude<ShopTheme, 'unknown'>, Layout> = {
  terminal: { top: 815, bottom: 1065, nameTop: 1018, nameHeight: 26 },
  ursus: { top: 815, bottom: 1068, nameTop: 1006, nameHeight: 30 },
  closure: { top: 808, bottom: 1070, nameTop: 1006, nameHeight: 30 },
}
const UNKNOWN_LAYOUT: Layout = { top: 808, bottom: 1070, nameTop: 1002, nameHeight: 44 }

const CORRECTIONS: [string, string][] = [
  ['傑', '杰'],
  ['奧', '奥'],
  ['斯卡菜', '斯卡蒂'],
  ['复泰', '复奏'],
  ['卫成推荐信', '卫戍推荐信'],
  ['野繫', '野鬃'],
  ['野紫', '野鬃'],
  ['云边', '云迹'],
  ['莫斯', '慕斯'],
  ['蔓斯', '慕斯'],
  ['利峰', '角峰'],
  ['第峰', '角峰'],
  ['灰吃', '灰喉'],
  ['深表', '深靛'],
  ['深衣', '深靛'],
]

export interface RecognizeShopOptions {
  nameOcr: OcrEngine
  digitOcr: OcrEngine
  encodePng: PngEncoder
  catalog: NameCatalog
  onProgress?: (stage: string, done: number, total: number) => void
  now?: () => number
  engine?: string
}

interface NameMeta {
  name: string
  kind: 'operator' | 'equipment'
  price: number | null
  tier: number | null
  characterCount: number
}

export interface PreparedImage {
  width: number
  height: number
  content: { x: number; y: number; width: number; height: number }
  working: RgbaImage
  offsetX: number
  offsetY: number
  scale: number
  baseScale: number
}

function nearBlack(image: RgbaImage, x: number, y: number) {
  const i = (Math.floor(y) * image.width + Math.floor(x)) * 4
  return Math.max(image.data[i], image.data[i + 1], image.data[i + 2]) <= 12
}

function detectContentBox(image: RgbaImage) {
  let x = 0
  let y = 0
  let w = image.width
  let h = image.height
  const contentWidth = Math.round(h * 16 / 9)
  const px = Math.floor((w - contentWidth) / 2)
  if (px > 0) {
    let black = true
    for (let n = 0; n < 20 && black; n++) {
      const sy = Math.floor(n * h / 20)
      for (const sx of [Math.floor(px / 2), w - 1 - Math.floor(px / 2)]) {
        if (!nearBlack(image, sx, sy)) {
          black = false
          break
        }
      }
    }
    if (black) {
      x = px
      w = contentWidth
    }
  }
  const contentHeight = Math.round(w * 9 / 16)
  const py = Math.floor((h - contentHeight) / 2)
  if (py > 0) {
    let black = true
    for (let n = 0; n < 20 && black; n++) {
      const sx = Math.floor(n * w / 20)
      for (const sy of [Math.floor(py / 2), h - 1 - Math.floor(py / 2)]) {
        if (!nearBlack(image, x + sx, sy)) {
          black = false
          break
        }
      }
    }
    if (black) {
      y = py
      h = contentHeight
    }
  }
  return { x, y, width: w, height: h }
}

export function prepareImage(image: RgbaImage): PreparedImage {
  const originalWidth = image.width
  const originalHeight = image.height
  const box = detectContentBox(image)
  const cropped = cropImage(image, box.x, box.y, box.width, box.height)
  let height = cropped.height
  if (height < 1080) height = 1080
  else if (height > 1600) height = 1600
  const width = Math.max(1, Math.round(cropped.width * height / cropped.height))
  const working = resizeImage(cropped, width, height)
  return {
    width: originalWidth,
    height: originalHeight,
    content: {
      x: box.x / originalWidth,
      y: box.y / originalHeight,
      width: box.width / originalWidth,
      height: box.height / originalHeight,
    },
    working,
    offsetX: box.x,
    offsetY: box.y,
    scale: working.width / cropped.width,
    baseScale: Math.min(width / 1920, height / 1080),
  }
}

function toNormBox(prepared: PreparedImage, box: PixelBox | null) {
  if (!box) return null
  const x = (prepared.offsetX + box.x / prepared.scale) / prepared.width
  const y = (prepared.offsetY + box.y / prepared.scale) / prepared.height
  const width = box.width / prepared.scale / prepared.width
  const height = box.height / prepared.scale / prepared.height
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1), width: clamp(width, 0, 1 - clamp(x, 0, 1)), height: clamp(height, 0, 1 - clamp(y, 0, 1)) }
}

export function measureUiScale(image: RgbaImage) {
  const scale = Math.min(image.width / 1920, image.height / 1080)
  const edges = new Float64Array(image.width)
  const delta = Math.max(1, Math.floor(2 * scale))
  const top = Math.floor(image.height - 280 * scale)
  const bottom = Math.floor(image.height - 130 * scale)
  if (bottom <= top) return 1
  for (let y = top; y < bottom; y += 3) {
    const row = y * image.width * 4
    for (let x = delta; x < image.width - delta; x++) {
      const a = row + (x - delta) * 4
      const b = row + (x + delta) * 4
      edges[x] += Math.abs(image.data[a] - image.data[b])
        + Math.abs(image.data[a + 1] - image.data[b + 1])
        + Math.abs(image.data[a + 2] - image.data[b + 2])
    }
  }
  let pitch = Math.floor(220 * scale)
  let best = 0
  const left = Math.floor(image.width * 0.35)
  const right = Math.floor(image.width * 0.86)
  for (let p = Math.floor(218 * scale); p <= Math.floor(246 * scale); p++) {
    let score = 0
    for (let gap = 1; gap < 6; gap++) {
      const end = right - gap * p
      for (let x = left; x < end; x++) score += edges[x] * edges[x + gap * p]
    }
    if (score > best) {
      best = score
      pitch = p
    }
  }
  return clamp(pitch / (220 * scale), 1, 100 / 90)
}

export interface ShopFrameInspection {
  kind: 'shop_candidate' | 'non_shop' | 'unknown'
  theme: ShopTheme
  /** 去掉黑边后的 16:9 内容区，按原图归一化。 */
  content: { x: number; y: number; width: number; height: number }
  presentSlots: number[]
  evidence: string[]
}

/**
 * 不解码 OCR、不调用 Tesseract 的快速画面类型检查。
 * 只有“主题色 + 至少一张卡位”或“至少三张卡位”才进入完整商店识别；
 * 未知界面不会因为动画/弹窗而每帧跑 OCR。它只是 3C 入口，不替代完整识别。
 */
export function inspectShopFrame(image: RgbaImage): ShopFrameInspection {
  const prepared = prepareImage(image)
  const working = prepared.working
  const k = measureUiScale(working)
  const theme = detectThemeByColors(working) ?? 'unknown'
  const layout = theme === 'unknown' ? UNKNOWN_LAYOUT : LAYOUTS[theme]
  const presentSlots = [0, 1, 2, 3, 4, 5].filter((slot) => hasCard(working, k, layout, slot))
  const evidence: string[] = []
  if (theme !== 'unknown') evidence.push(`主题色:${theme}`)
  evidence.push(`卡位:${presentSlots.length}`)
  let kind: ShopFrameInspection['kind']
  if (theme !== 'unknown' && presentSlots.length >= 1) kind = 'shop_candidate'
  else if (theme === 'unknown' && presentSlots.length >= 3) kind = 'shop_candidate'
  else if (presentSlots.length > 0) kind = 'unknown'
  else if (theme === 'unknown') kind = 'non_shop'
  else kind = 'unknown'
  return { kind, theme, content: prepared.content, presentSlots, evidence }
}

export function cardRect(slot: number, width: number, height: number, baseScale: number, k: number, layout: Layout): PixelBox {
  const scale = baseScale * k
  const anchor = (k - 1) * baseScale
  const x = width - 960 * scale + (-599 + slot * 220) * scale - 72 * anchor
  const y = height - (1080 - layout.top) * scale - 36 * anchor
  return { x, y, width: 210 * scale, height: (layout.bottom - layout.top) * scale + 36 * anchor }
}

export function hasCard(image: RgbaImage, k: number, layout: Layout, slot: number) {
  const baseScale = Math.min(image.width / 1920, image.height / 1080)
  const scale = baseScale * k
  const delta = Math.max(2, Math.round(3 * scale))
  const card = cardRect(slot, image.width, image.height, baseScale, k, layout)
  const edge = (x: number) => {
    const cx = Math.round(x)
    if (cx - delta < 0 || cx + delta >= image.width) return false
    let hits = 0
    for (let n = 0; n < 20; n++) {
      const y = Math.floor(card.y + card.height * (0.2 + n * 0.025))
      if (y < 0 || y >= image.height) continue
      const a = (y * image.width + (cx - delta)) * 4
      const b = (y * image.width + (cx + delta)) * 4
      const diff = Math.abs(image.data[a] - image.data[b]) + Math.abs(image.data[a + 1] - image.data[b + 1])
        + Math.abs(image.data[a + 2] - image.data[b + 2])
      if (diff > 24) hits++
    }
    return hits >= 14
  }
  return edge(card.x) && edge(card.x + card.width)
}

export function detectThemeByColors(image: RgbaImage): ShopTheme | null {
  const scale = Math.min(image.width / 1920, image.height / 1080)
  const left = Math.floor(image.width / 2 - 330 * scale)
  const topHeight = Math.floor(85 * scale)
  if (left < 0 || topHeight <= 0 || left * 2 >= image.width) return null
  const step = Math.max(1, Math.floor(3 * scale))
  let blue = 0
  let green = 0
  let orange = 0
  let count = 0
  for (let y = 0; y < topHeight; y += step) {
    for (let x = left; x < image.width - left; x += step) {
      const i = (y * image.width + x) * 4
      const r = image.data[i]
      const g = image.data[i + 1]
      const b = image.data[i + 2]
      count++
      if (b > r + 35 && b > g + 20 && b > 90) blue++
      if (g > r + 25 && b > r + 15 && g > 75) green++
      if (r > g * 1.35 && g > b * 1.3 && r > 90) orange++
    }
  }
  if (!count) return null
  if (blue > count * 0.015) return 'closure'
  if (orange > count * 0.015) return 'ursus'
  if (green > count * 0.025) return 'terminal'
  return null
}

function makeNameMeta(catalog: NameCatalog): NameMeta[] {
  const result: NameMeta[] = []
  for (const op of catalog.operators) {
    result.push({
      name: op.name,
      kind: 'operator',
      price: op.price ?? null,
      tier: op.tier ?? null,
      characterCount: [...op.name].length,
    })
  }
  for (const eq of catalog.equipment) {
    result.push({
      name: eq.name,
      kind: 'equipment',
      // 装备数据表的 price 是一个对象；商店普通形态用 normal。
      price: eq.price && 'normal' in eq.price ? eq.price.normal : null,
      tier: eq.tier ?? null,
      characterCount: [...eq.name].length,
    })
  }
  return result
}

function whitelistFromCatalog(catalog: NameCatalog) {
  return [...new Set([
    ...catalog.operators.map((o) => o.name),
    ...catalog.equipment.map((e) => e.name),
    '收起',
  ].join(''))].join('')
}

function normalizeOcrText(text: string) {
  let value = text.replace(/[|｜]/g, '').replace(/\s+/g, '')
  value = value.replace(/^[“”"'‘’·.。,，:：;；!！?？\-—_]+/, '').replace(/[“”"'‘’·.。,，:：;；!！?？\-—_]+$/, '')
  for (const [from, to] of CORRECTIONS) value = value.split(from).join(to)
  return value
}

function textVariants(text: string) {
  const base = normalizeOcrText(text)
  const variants = new Set<string>()
  variants.add(base)
  // 雪花的白色小字会跟着名字一起进入裁剪；去掉末尾数字后再比对。
  variants.add(base.replace(/[0-9]+$/g, ''))
  variants.add(base.replace(/[0-9]+/g, ''))
  for (const v of [...variants]) {
    const trimmed = v.replace(/^[^-A-Za-z0-9\u3400-\u9fff·.（）()]+|[^-A-Za-z0-9\u3400-\u9fff·.（）()]+$/g, '')
    if (trimmed) variants.add(trimmed)
  }
  return [...variants].filter(Boolean)
}

function levenshtein(a: string, b: string) {
  const aa = [...a]
  const bb = [...b]
  if (aa.length === 0) return bb.length
  if (bb.length === 0) return aa.length
  const row = new Array<number>(bb.length + 1)
  for (let j = 0; j <= bb.length; j++) row[j] = j
  for (let i = 1; i <= aa.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= bb.length; j++) {
      const saved = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (aa[i - 1] === bb[j - 1] ? 0 : 1))
      previous = saved
    }
  }
  return row[bb.length]
}

function matchNames(text: string, names: NameMeta[]) {
  const variants = textVariants(text)
  if (!variants.length) return { best: null as ShopCandidate | null, candidates: [] as ShopCandidate[] }
  if (variants.every((v) => [...v].length < 1)) return { best: null, candidates: [] }
  const candidates = names.map((meta) => {
    let score = 0
    const target = meta.name
    const targetLength = [...target].length
    for (const variant of variants) {
      const variantLength = [...variant].length
      if (variantLength === 1 && targetLength === 1) {
        if (variant === target) score = Math.max(score, 1)
        continue
      }
      if (variantLength < 2 && targetLength > 1) continue
      if (variant.toLowerCase() === target.toLowerCase()) {
        score = Math.max(score, 1)
        continue
      }
      // 名称栏常混入雪花、职业图标或抽帧残影。只要 OCR 文本里完整出现
      // 目录名称，就按完全命中处理；同时保留更长的专名，避免短名抢先。
      if (targetLength >= 2 && variant.includes(target)) {
        score = Math.max(score, 1)
      }
      const maxLen = Math.max(variantLength, targetLength)
      const distance = levenshtein(variant.toLowerCase(), target.toLowerCase())
      score = Math.max(score, 1 - distance / maxLen)
    }
    return { name: meta.name, kind: meta.kind, score }
  })
  candidates.sort((a, b) => b.score - a.score || b.name.length - a.name.length)
  const top = candidates[0]
  // 单字名必须完全命中，避免“山”被模糊成别的字。
  if (top && [...top.name].length === 1) {
    const exact = variants.some((v) => v === top.name)
    if (!exact) return { best: null, candidates: candidates.slice(0, 3) }
  }
  const best = top && top.score >= 0.5 ? top : null
  return { best, candidates: candidates.slice(0, 3) }
}

function readBox(working: RgbaImage, box: PixelBox) {
  return cropImage(working, box.x, box.y, box.width, box.height)
}

function preprocessName(crop: RgbaImage) {
  const data = crop.data
  let sumR = 0
  let sumG = 0
  let sumB = 0
  for (let i = 0; i < data.length; i += 4) {
    sumR += data[i]
    sumG += data[i + 1]
    sumB += data[i + 2]
  }
  const count = Math.max(1, data.length / 4)
  // 冻结的蓝底白字用红通道抑制蓝光；普通白底黑字用亮度。
  const channel = sumB / count > sumR / count + 20 ? 'r' : 'luma'
  let gray = grayscale(crop, channel)
  const mean = meanGray(gray)
  if (mean < 120) gray = invertGray(gray)
  // 2%–98% 对比度拉伸，别让游戏底的纹理吃掉字形。
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  let lo = 0
  let hi = 255
  let seen = 0
  for (; lo < 255; lo++) {
    seen += hist[lo]
    if (seen > gray.length * 0.02) break
  }
  seen = 0
  for (; hi > 0; hi--) {
    seen += hist[hi]
    if (seen > gray.length * 0.02) break
  }
  const range = Math.max(1, hi - lo)
  const stretched = new Uint8Array(gray.length)
  for (let i = 0; i < gray.length; i++) stretched[i] = clamp(Math.round((gray[i] - lo) * 255 / range), 0, 255)
  return stretched
}

async function recognizeName(
  working: RgbaImage,
  prepared: PreparedImage,
  card: PixelBox,
  layout: Layout,
  k: number,
) {
  const scale = prepared.baseScale * k
  const x = card.x + 40 * scale
  const w = Math.max(1, card.width - 48 * scale)
  const y = prepared.working.height - (1080 - layout.nameTop) * scale
  const h = Math.max(1, layout.nameHeight * scale)
  const box: PixelBox = { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }
  const crop = readBox(working, box)
  if (crop.width < 4 || crop.height < 4) return { box, text: '', confidence: 0, image: null as RgbaImage | null }
  const gray = preprocessName(crop)
  const up = resizeImage(grayToRgba(gray, crop.width, crop.height), crop.width * 2, crop.height * 2)
  return { box, text: '', confidence: 0, image: up }
}

async function recognizeControl(working: RgbaImage, prepared: PreparedImage, k: number) {
  const unit = prepared.baseScale * k
  const box: PixelBox = {
    x: Math.max(0, Math.round(working.width - 202 * unit)),
    y: Math.max(0, Math.round(working.height - 96 * unit)),
    width: Math.round(108 * unit),
    height: Math.round(48 * unit),
  }
  const crop = readBox(working, box)
  if (crop.width < 4 || crop.height < 4) return { text: '', confidence: 0, box }
  // 收起按钮是白字深底；统一成黑字白底。
  let gray = grayscale(crop)
  const mean = meanGray(gray)
  if (mean < 120) gray = invertGray(gray)
  const up = resizeImage(grayToRgba(gray, crop.width, crop.height), crop.width * 3, crop.height * 3)
  return { text: '', confidence: 0, box, image: up }
}

export function badgeDigits(
  working: RgbaImage,
  region: PixelBox,
  baseScale: number,
  money: boolean,
) {
  const crop = readBox(working, region)
  if (crop.width < 8 || crop.height < 8) return null
  const s = baseScale
  const gold = hsvMask(crop, [{ hMin: 12, hMax: 38, sMin: 105, sMax: 255, vMin: 85, vMax: 255 }])
  const fits = (c: { x: number; y: number; width: number; height: number }) => money
    ? c.width > 96 * s && c.width < 158 * s && c.width > 2.5 * c.height && c.width < 3.7 * c.height
    : c.x > 0 && c.y > 0 && c.x + c.width < crop.width && c.y + c.height < crop.height
      && c.width > 34 * s && c.width < 68 * s && c.height > 23 * s && c.height < 48 * s
      && c.width > 1.1 * c.height && c.width < 2 * c.height
  const find = (mask: Uint8Array) => {
    const boxes = connectedComponents(mask, crop.width, crop.height, true).components.filter(fits)
    if (!money) {
      // OpenCV 的 RETR_LIST 也会返回金色边框的内轮廓。这里用“不接触
      // 裁剪边的背景连通块”得到同一个洞；价格牌外轮廓常和顶部光晕粘在一起，
      // 只拿外轮廓会被尺寸过滤掉（上游 Windows 也会遇到）。
      const inverse = new Uint8Array(mask.length)
      for (let i = 0; i < mask.length; i++) inverse[i] = mask[i] ? 0 : 255
      for (const hole of connectedComponents(inverse, crop.width, crop.height, false).components) {
        if (hole.x === 0 || hole.y === 0 || hole.x + hole.width === crop.width || hole.y + hole.height === crop.height) continue
        if (fits(hole)) boxes.push(hole)
      }
    }
    return boxes.sort((a, b) => b.width - a.width)[0] ?? null
  }
  let border = find(gold)
  if (!border && !money) {
    const grayMask = hsvMask(crop, [{ hMin: 0, hMax: 180, sMin: 0, sMax: 42, vMin: 145, vMax: 255 }])
    border = find(grayMask)
  }
  if (!border) return null
  const digits: PixelBox = {
    x: border.x + Math.floor(border.width * (money ? 0.44 : 0.24)),
    y: border.y + Math.floor(border.height * 0.16),
    width: Math.floor(border.width * (money ? 0.39 : 0.52)),
    height: Math.floor(border.height * 0.69),
  }
  const image = readBox(crop, digits)
  if (image.width < 2 || image.height < 2) return null
  const global: PixelBox = { x: region.x + digits.x, y: region.y + digits.y, width: digits.width, height: digits.height }
  let gray = grayscale(image)
  const threshold = otsuThreshold(gray)
  // 价签内部默认亮字、深底；先二值化再反相成黑字白底。
  const binary = binarize(gray, threshold)
  const inv = invertGray(binary)
  const mask = grayToRgba(inv, image.width, image.height)
  const padded = padImage(mask, 12, 12, 12, 12, 255)
  const up = resizeImage(padded, padded.width * 3, padded.height * 3)
  return { image: up, box: global }
}

async function readDigitImage(
  image: RgbaImage,
  digitOcr: OcrEngine,
  encodePng: PngEncoder,
  emptyIsNull = true,
) {
  const dataUrl = await encodePng(image)
  const result = await digitOcr.recognize(dataUrl, { psm: 10 })
  const text = result.text.replace(/\s+/g, '')
  if (!text) return emptyIsNull ? null : { text: '', confidence: 0 }
  const digits = text.replace(/[^0-9]/g, '')
  if (!digits) return emptyIsNull ? null : { text, confidence: result.confidence }
  return { text, digits, confidence: result.confidence }
}

function digitFromOcr(result: { text: string; confidence: number } | null) {
  if (!result) return null
  const digits = result.text.replace(/[^\d]/g, '')
  if (!digits) return null
  const value = parseInt(digits, 10)
  if (!Number.isFinite(value)) return null
  return { value, raw: result.text, confidence: clamp(result.confidence, 0, 1) }
}

export async function readRound(
  working: RgbaImage,
  digitOcr: OcrEngine,
  encodePng: PngEncoder,
) {
  const w = working.width
  const h = working.height
  const scale = Math.min(w / 1920, h / 1080)
  const regionX = Math.floor(w * 0.28)
  const regionW = Math.floor(w * 0.18)
  const regionH = Math.max(1, Math.floor(h * 0.09))
  const crop = cropImage(working, regionX, 0, regionW, regionH)
  const mask = hsvMask(crop, [{ hMin: 0, hMax: 180, sMin: 0, sMax: 255, vMin: 130, vMax: 255 }])
  const found = connectedComponents(mask, crop.width, crop.height, true)
  const candidates = found.components.filter((c) => c.width > 18 * scale && c.width < 100 * scale
    && c.height > 14 * scale && c.height < 65 * scale && c.width / c.height > 0.8 && c.width / c.height < 3.4
    && c.area / (c.width * c.height) > 0.35 && c.y < regionH * 0.65)
  candidates.sort((a, b) => b.area - a.area)
  const box = candidates[0]
  if (!box) return null
  const inner = cropImage(crop, box.x + 3, box.y + 3, box.width - 6, box.height - 6)
  if (inner.width < 4 || inner.height < 4) return null
  let gray = grayscale(inner)
  const threshold = otsuThreshold(gray)
  const binary = binarize(gray, threshold)
  // 回合牌通常是亮底深字；二值图里取占比较少的那个极性当数字。
  let white = 0
  for (let i = 0; i < binary.length; i++) if (binary[i]) white++
  const digitsAreBlack = white > binary.length / 2
  const digitMask = digitsAreBlack ? binary : invertGray(binary)
  const digitImage = grayToRgba(digitMask, inner.width, inner.height)
  const clean = trimDark(digitImage, 120, 2)
  if (!clean) return null
  const padded = padImage(clean, 12, 12, 12, 12, 255)
  const up = resizeImage(padded, padded.width * 3, padded.height * 3)
  const result = await readDigitImage(up, digitOcr, encodePng)
  const parsed = digitFromOcr(result)
  if (!parsed || parsed.value < 1 || parsed.value > 20) return null
  return { value: parsed.value, raw: parsed.raw, confidence: parsed.confidence }
}

export async function readMoney(
  prepared: PreparedImage,
  styleClosure: boolean,
  digitOcr: OcrEngine,
  encodePng: PngEncoder,
) {
  const image = prepared.working
  const base = prepared.baseScale
  const cropRegion = (region: PixelBox) => readBox(image, region)
  const directRegion: PixelBox = {
    x: Math.round(image.width - 130 * base),
    y: Math.round(image.height - 273 * base),
    width: Math.round(65 * base),
    height: Math.round(38 * base),
  }
  const tryBadge = async () => {
    const region: PixelBox = {
      x: Math.round(image.width - 235 * base),
      y: Math.round(image.height - 330 * base),
      width: Math.round(216 * base),
      height: Math.round(109 * base),
    }
    const extracted = badgeDigits(image, region, base, true)
    if (!extracted) return null
    const result = await readDigitImage(extracted.image, digitOcr, encodePng)
    const parsed = digitFromOcr(result)
    if (!parsed || parsed.value < 0 || parsed.value > 999) return null
    return { value: parsed.value, raw: parsed.raw, confidence: parsed.confidence }
  }
  const tryDirect = async () => {
    const crop = cropRegion(directRegion)
    if (crop.width < 4 || crop.height < 4) return null
    let gray = grayscale(crop)
    const threshold = otsuThreshold(gray)
    const binary = binarize(gray, threshold)
    const inv = invertGray(binary)
    const up = resizeImage(grayToRgba(inv, crop.width, crop.height), crop.width * 3, crop.height * 3)
    const result = await readDigitImage(up, digitOcr, encodePng)
    const parsed = digitFromOcr(result)
    if (!parsed || parsed.value < 0 || parsed.value > 999) return null
    return { value: parsed.value, raw: parsed.raw, confidence: parsed.confidence }
  }
  if (styleClosure) return (await tryBadge()) ?? (await tryDirect())
  return (await tryDirect()) ?? (await tryBadge())
}

export async function readPrice(
  prepared: PreparedImage,
  card: PixelBox,
  styleClosure: boolean,
  k: number,
  digitOcr: OcrEngine,
  encodePng: PngEncoder,
) {
  const image = prepared.working
  const base = prepared.baseScale
  const unit = base * k
  const center = Math.round(card.x + card.width / 2)
  const direct: PixelBox = {
    x: Math.round(center - 13 * unit),
    y: Math.round(image.height - 273 * unit),
    width: Math.round(26 * unit),
    height: Math.round(38 * unit),
  }
  const closureRegion: PixelBox = {
    x: Math.round(center - 45 * unit),
    y: Math.round(image.height - 313 * base),
    width: Math.round(150 * unit),
    height: Math.round(92 * base),
  }
  const tryBadge = async () => {
    const extracted = badgeDigits(image, closureRegion, base, false)
    if (!extracted) return null
    const result = await readDigitImage(extracted.image, digitOcr, encodePng)
    const parsed = digitFromOcr(result)
    if (!parsed || parsed.value < 0 || parsed.value > 999) return null
    return { value: parsed.value, raw: parsed.raw, confidence: parsed.confidence, box: extracted.box }
  }
  const tryDirect = async () => {
    const crop = readBox(image, direct)
    if (crop.width < 4 || crop.height < 4) return null
    let gray = grayscale(crop)
    const threshold = otsuThreshold(gray)
    const binary = binarize(gray, threshold)
    const inv = invertGray(binary)
    const up = resizeImage(grayToRgba(inv, crop.width, crop.height), crop.width * 4, crop.height * 4)
    const result = await readDigitImage(up, digitOcr, encodePng)
    const parsed = digitFromOcr(result)
    if (!parsed || parsed.value < 0 || parsed.value > 999) return null
    return { value: parsed.value, raw: parsed.raw, confidence: parsed.confidence, box: direct }
  }
  if (styleClosure) return (await tryBadge()) ?? (await tryDirect())
  return (await tryDirect()) ?? (await tryBadge())
}

export async function recognizeShopScreenshot(image: RgbaImage, options: RecognizeShopOptions): Promise<ShopRecognitionResult> {
  const started = (options.now ?? Date.now)()
  const prepared = prepareImage(image)
  const working = prepared.working
  const baseScale = prepared.baseScale
  const k = measureUiScale(working)
  const topTheme = detectThemeByColors(working)
  const nameMetas = makeNameMeta(options.catalog)
  const whitelist = whitelistFromCatalog(options.catalog)
  const progress = options.onProgress ?? (() => {})

  await Promise.all([options.nameOcr.init(), options.digitOcr.init()])
  progress('准备商店布局', 1, 8)

  // 顶栏颜色只在完整截图上可靠。裁掉顶栏的卡片截图则看名字带的明暗：
  // Closure 名字带是浅底深字，Terminal/Ursus 是深底白字。
  let theme: ShopTheme = topTheme ?? 'unknown'
  let layout: Layout = theme === 'unknown' ? UNKNOWN_LAYOUT : LAYOUTS[theme]
  let presentSlots = [0, 1, 2, 3, 4, 5].filter((slot) => hasCard(working, k, layout, slot))
  if (!topTheme) {
    const probe = [0, 1, 2, 3, 4, 5].filter((slot) => hasCard(working, k, UNKNOWN_LAYOUT, slot))
    let bright = 0
    let total = 0
    for (const slot of probe) {
      const card = cardRect(slot, working.width, working.height, baseScale, k, UNKNOWN_LAYOUT)
      const unit = baseScale * k
      const band = cropImage(working, Math.round(card.x + 40 * unit), Math.round(working.height - (1080 - 1002) * unit),
        Math.max(1, Math.round(card.width - 48 * unit)), Math.max(1, Math.round(44 * unit)))
      if (band.width > 4 && band.height > 4) {
        total++
        if (meanGray(grayscale(band)) > 120) bright++
      }
    }
    if (total > 0 && bright >= total / 2) {
      theme = 'closure'
      layout = LAYOUTS.closure
      presentSlots = [0, 1, 2, 3, 4, 5].filter((slot) => hasCard(working, k, layout, slot))
    } else {
      theme = 'unknown'
      layout = UNKNOWN_LAYOUT
    }
  }
  const styleClosure = theme === 'closure'

  progress('识别商店控制', 2, 8)
  const control = await recognizeControl(working, prepared, k)
  let controlText = ''
  if (control.image) {
    const png = await options.encodePng(control.image)
    const result = await options.nameOcr.recognize(png, { psm: 6 })
    controlText = result.text.replace(/\s+/g, '')
  }
  const controlOpen = controlText.includes('收起')
  const shopOpenEvidence: string[] = []
  if (controlOpen) shopOpenEvidence.push('收起按钮')
  else if (controlText) shopOpenEvidence.push(`控制区文字：${controlText.slice(0, 12)}`)

  const cards: ShopCardRecognition[] = []
  let c = 0
  // 即使 HasCard 在个别主题/裁切上漏掉一张卡，名字带也照常识别；
  // 价格只在名字命中或边缘检测确认有卡时读取，避免空槽误报。
  for (const slot of [0, 1, 2, 3, 4, 5]) {
    const card = cardRect(slot, working.width, working.height, baseScale, k, layout)
    const present = hasCard(working, k, layout, slot)
    const nameCrop = await recognizeName(working, prepared, card, layout, k)
    let rawName = ''
    const nameImage: RgbaImage | null = nameCrop.image
    const nameBox: PixelBox = nameCrop.box
    if (nameImage) {
      const png = await options.encodePng(nameImage)
      const result = await options.nameOcr.recognize(png, { psm: 7, whitelist })
      rawName = result.text.trim()
    }
    const matched = matchNames(rawName, nameMetas)
    const meta = matched.best ? nameMetas.find((n) => n.name === matched.best!.name) ?? null : null
    const kind: ShopCardKind = meta?.kind ?? 'unknown'
    const name: string | null = meta?.name ?? null
    const lowName = !name || (matched.best?.score ?? 0) < 0.8
    if (!name && !present) {
      c++
      progress('识别商店卡片', 3 + c * 0.5, 8)
      continue
    }
    let price: { value: number; raw: string; confidence: number; box: PixelBox | null } | null =
      name || present ? await readPrice(prepared, card, styleClosure, k, options.digitOcr, options.encodePng) : null
    // 取到的价格超过个位数几乎一定是把图标/箭头也读进来了（比如把 1 读成 41）。
    // 若比图鉴价高出一档以上，也更可能是误读；这里回退图鉴价并标记。
    if (price && (price.value > 9 || (!lowName && meta?.price != null && price.value > meta.price + 1))) price = null
    let priceFromCatalog = false
    let priceConfidence = price?.confidence ?? 0
    if (!price && meta?.price != null) {
      price = { value: meta.price, raw: '图鉴价格', confidence: 0.35, box: null }
      priceFromCatalog = true
    }
    if (!name && !price) {
      c++
      progress('识别商店卡片', 3 + c * 0.5, 8)
      continue
    }
    if (price && priceFromCatalog) priceConfidence = 0.35
    // Tesseract 的近似名可能有一组同分候选（例如“折极”同时像 折光/折桠/星极）。
    // 真实价签读到了，就用候选的图鉴价来消歧；有折扣时价签低于图鉴，仍会有唯一命中，
    // 若没有唯一命中就保持原最高分候选。
    let chosen = meta
    if (matched.best && lowName && price && !priceFromCatalog) {
      const top = matched.best.score
      const tied = matched.candidates.filter((candidate) => candidate.score >= top - 0.01)
      const priced = tied
        .map((candidate) => ({ candidate, meta: nameMetas.find((n) => n.name === candidate.name) ?? null }))
        .filter((x) => x.meta?.price === price!.value)
      if (priced.length === 1) chosen = priced[0].meta
    }
    const score = matched.best?.score ?? 0
    const finalName = chosen?.name ?? null
    const finalKind: ShopCardKind = chosen?.kind ?? 'unknown'
    const overall = finalName ? (priceFromCatalog ? Math.min(0.65, score) : Math.min(0.95, score)) : 0.2
    cards.push({
      slot,
      cardPresent: present || !!name,
      name: finalName,
      kind: finalKind,
      price: price?.value ?? null,
      priceFromCatalog,
      nameConfidence: finalName ? Math.min(1, score) : 0,
      priceConfidence,
      confidence: overall,
      rawName,
      rawPrice: price?.raw ?? '',
      candidates: matched.candidates,
      cardBox: card,
      nameBox: toNormBox(prepared, nameBox),
      priceBox: price?.box ? toNormBox(prepared, price.box) : null,
      lowConfidence: lowName || priceFromCatalog || (price?.confidence ?? 0) < 0.5,
    })
    c++
    progress('识别商店卡片', 3 + c * 0.5, 8)
  }

  // 升级栏会和卡片一样有价格区域，名字读不出时会变成“未命名卡”。
  // 卡片向右对齐，所以升级栏/空槽只会在第一张有名字的卡左边；丢掉这些
  // 未命名项可以保留“名字没读出来的真实卡”（在名字卡之间/右边）而不把升级栏当商品。
  const namedSlots = cards.filter((card) => card.name).map((card) => card.slot)
  if (namedSlots.length) {
    const minNamed = Math.min(...namedSlots)
    for (let i = cards.length - 1; i >= 0; i--) {
      if (!cards[i].name && cards[i].slot < minNamed) cards.splice(i, 1)
    }
  }

  // 商店展开时右下角一定有“收起”按钮。OCR 偶尔读不到它，这时要求至少
  // 一张卡的名字和真实价签都读到；只有名字（比如战斗界面的干员名单）不足以
  // 证明商店展开，避免把非商店截图误报成商店。
  const actualPriceCard = cards.some((card) => !!card.name && card.price !== null && !card.priceFromCatalog)
  const shopOpen = controlOpen || actualPriceCard
  if (!controlOpen && actualPriceCard) shopOpenEvidence.push('商品价签')
  if (!shopOpen) cards.length = 0

  progress('识别当前局势', 6, 8)
  const round = await readRound(working, options.digitOcr, options.encodePng)
  let money = shopOpen ? await readMoney(prepared, styleClosure, options.digitOcr, options.encodePng) : null
  const economy: ShopEconomyRecognition = {
    round: round?.value ?? null,
    money: money?.value ?? null,
    level: null,
    upgradeCost: null,
    rest: null,
    confidence: (round?.confidence ?? 0) * 0.5 + (money?.confidence ?? 0) * 0.5,
    roundConfidence: round?.confidence ?? 0,
    moneyConfidence: money?.confidence ?? 0,
    rawRound: round?.raw,
    rawMoney: money?.raw,
  }
  progress('整理结果', 7, 8)

  const warnings: string[] = []
  if (!shopOpen) warnings.push('没有确认商店展开：未读到“收起”按钮，也没有从商品价签读到有效价格。')
  else if (!controlOpen) warnings.push('没有读到“收起”按钮，本次按商品名称判断为展开状态。')
  if (cards.length === 0) warnings.push('没有识别到商品。请确认截图里商店已展开、卡名和价签没有被遮挡。')
  if (economy.round === null) warnings.push('回合没有读出来，可在下方手动填写。')
  if (economy.money === null) warnings.push('资金没有读出来，可在下方手动填写。')
  warnings.push('商店等级和升级费用本版没有自动识别，请手动核对/填写。')
  if (cards.some((card) => card.priceFromCatalog)) warnings.push('有价格未能从价签读取，已暂用图鉴价格，请核对。')

  // 没读到的槽不写入结果；HasCard 判断失败的卡由名字回退补齐。
  const finalCards = cards
    .filter((card) => card.name || card.price !== null)
    .sort((a, b) => a.slot - b.slot)

  progress('完成', 8, 8)
  const elapsed = (options.now ?? Date.now)() - started
  return {
    width: prepared.width,
    height: prepared.height,
    content: prepared.content,
    workingWidth: working.width,
    workingHeight: working.height,
    theme,
    uiScale: k,
    baseScale,
    shopOpen,
    shopOpenEvidence,
    cards: finalCards,
    economy,
    warnings,
    engine: options.engine ?? 'tesseract.js 6.0.1 + chi_sim / eng（local）',
    elapsedMs: Math.max(0, elapsed),
  }
}

export function toShopShotReading(result: ShopRecognitionResult, at = new Date().toISOString()): ShopShotReading {
  return {
    at,
    width: result.width,
    height: result.height,
    theme: result.theme,
    uiScale: result.uiScale,
    engine: result.engine,
    cards: result.cards
      .filter((card) => card.name || card.price !== null)
      .map((card) => ({
        slot: card.slot,
        kind: card.kind,
        name: card.name,
        price: card.price,
        confidence: card.confidence,
        lowConfidence: card.lowConfidence,
        priceFromCatalog: card.priceFromCatalog,
      })),
    economy: {
      round: result.economy.round,
      money: result.economy.money,
      level: result.economy.level,
      upgradeCost: result.economy.upgradeCost,
      rest: result.economy.rest,
      confidence: result.economy.confidence,
    },
    warnings: result.warnings,
  }
}

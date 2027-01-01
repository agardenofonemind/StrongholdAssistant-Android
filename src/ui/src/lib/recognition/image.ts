// 截图识别的纯像素工具。浏览器和回归测试都调用这里，避免两套裁剪/缩放逻辑。
// 只使用 TS 类型，不依赖 DOM/Node，Node 的类型擦除可以直接加载。

import type { PixelBox, RgbaImage } from './types'

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export function roundBox(x: number, y: number, width: number, height: number): PixelBox {
  const x0 = Math.max(0, Math.floor(x))
  const y0 = Math.max(0, Math.floor(y))
  const x1 = Math.max(x0, Math.ceil(x + width))
  const y1 = Math.max(y0, Math.ceil(y + height))
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export function cropImage(image: RgbaImage, x: number, y: number, width: number, height: number): RgbaImage {
  const box = roundBox(x, y, width, height)
  const x1 = Math.min(image.width, box.x + box.width)
  const y1 = Math.min(image.height, box.y + box.height)
  const w = Math.max(0, x1 - box.x)
  const h = Math.max(0, y1 - box.y)
  const data = new Uint8ClampedArray(w * h * 4)
  for (let row = 0; row < h; row++) {
    const src = ((box.y + row) * image.width + box.x) * 4
    const dst = row * w * 4
    data.set(image.data.subarray(src, src + w * 4), dst)
  }
  return { width: w, height: h, data }
}

/** 双线性缩放。截图识别的文字会被放大 2–4 倍，双线性足够 Tesseract 使用。 */
export function resizeImage(image: RgbaImage, width: number, height: number): RgbaImage {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  if (w === image.width && h === image.height) return { width: w, height: h, data: new Uint8ClampedArray(image.data) }
  const data = new Uint8ClampedArray(w * h * 4)
  const sx = image.width / w
  const sy = image.height / h
  for (let y = 0; y < h; y++) {
    const fy = clamp((y + 0.5) * sy - 0.5, 0, image.height - 1)
    const y0 = Math.floor(fy)
    const y1 = Math.min(image.height - 1, y0 + 1)
    const ty = fy - y0
    for (let x = 0; x < w; x++) {
      const fx = clamp((x + 0.5) * sx - 0.5, 0, image.width - 1)
      const x0 = Math.floor(fx)
      const x1 = Math.min(image.width - 1, x0 + 1)
      const tx = fx - x0
      const i00 = (y0 * image.width + x0) * 4
      const i10 = (y0 * image.width + x1) * 4
      const i01 = (y1 * image.width + x0) * 4
      const i11 = (y1 * image.width + x1) * 4
      const o = (y * w + x) * 4
      for (let c = 0; c < 4; c++) {
        const top = image.data[i00 + c] * (1 - tx) + image.data[i10 + c] * tx
        const bottom = image.data[i01 + c] * (1 - tx) + image.data[i11 + c] * tx
        data[o + c] = top * (1 - ty) + bottom * ty
      }
    }
  }
  return { width: w, height: h, data }
}

export type GrayChannel = 'luma' | 'r' | 'g' | 'b'

export function grayscale(image: RgbaImage, channel: GrayChannel = 'luma'): Uint8Array {
  const data = image.data
  const gray = new Uint8Array(image.width * image.height)
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const r = data[p]
    const g = data[p + 1]
    const b = data[p + 2]
    gray[i] = channel === 'r' ? r : channel === 'g' ? g : channel === 'b' ? b : Math.round(0.299 * r + 0.587 * g + 0.114 * b)
  }
  return gray
}

export function meanGray(gray: Uint8Array) {
  let sum = 0
  for (let i = 0; i < gray.length; i++) sum += gray[i]
  return gray.length ? sum / gray.length : 0
}

export function grayToRgba(gray: Uint8Array, width: number, height: number, invert = false): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const v = invert ? 255 - gray[i] : gray[i]
    data[p] = v
    data[p + 1] = v
    data[p + 2] = v
    data[p + 3] = 255
  }
  return { width, height, data }
}

export function invertGray(gray: Uint8Array) {
  const out = new Uint8Array(gray.length)
  for (let i = 0; i < gray.length; i++) out[i] = 255 - gray[i]
  return out
}

/** Otsu：图片由白底黑字和黑底白字两种场景交替使用，先统一成高对比度的二值图。 */
export function otsuThreshold(gray: Uint8Array) {
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  const total = gray.length
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let sumB = 0
  let wB = 0
  let best = 0
  let threshold = 127
  for (let i = 0; i < 256; i++) {
    wB += hist[i]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += i * hist[i]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > best) {
      best = between
      threshold = i
    }
  }
  return threshold
}

export function binarize(gray: Uint8Array, threshold: number) {
  const out = new Uint8Array(gray.length)
  for (let i = 0; i < gray.length; i++) out[i] = gray[i] > threshold ? 255 : 0
  return out
}

export interface Component {
  label: number
  x: number
  y: number
  width: number
  height: number
  area: number
}

export interface ComponentResult {
  labels: Int32Array
  components: Component[]
}

/** 4/8 邻域连通块。价格徽章、回合数字和数字分割都依赖它。 */
export function connectedComponents(mask: Uint8Array, width: number, height: number, eight = true): ComponentResult {
  const labels = new Int32Array(width * height)
  const components: Component[] = []
  const stack = new Int32Array(width * height)
  const neighbors = eight
    ? [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]
    : [[0, -1], [-1, 0], [1, 0], [0, 1]]
  let next = 0
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue
    const label = ++next
    let top = 0
    stack[top++] = start
    labels[start] = label
    let x0 = width
    let y0 = height
    let x1 = 0
    let y1 = 0
    let area = 0
    while (top) {
      const p = stack[--top]
      const x = p % width
      const y = (p - x) / width
      area++
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (const [dx, dy] of neighbors) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
        const q = ny * width + nx
        if (mask[q] && !labels[q]) {
          labels[q] = label
          stack[top++] = q
        }
      }
    }
    components.push({ label, x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1, area })
  }
  return { labels, components }
}

export function keepComponents(result: ComponentResult, keep: (c: Component) => boolean): Uint8Array {
  const mask = new Uint8Array(result.labels.length)
  const kept = new Set(result.components.filter(keep).map((c) => c.label))
  for (let i = 0; i < result.labels.length; i++) if (kept.has(result.labels[i])) mask[i] = 255
  return mask
}

export interface HsvRange {
  hMin: number
  hMax: number
  sMin: number
  sMax: number
  vMin: number
  vMax: number
}

/** HSV 的 H 采用 0–179（OpenCV 口径），便于照搬 Windows 的阈值。 */
export function hsvMask(image: RgbaImage, ranges: HsvRange[]) {
  const mask = new Uint8Array(image.width * image.height)
  const data = image.data
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const r = data[p] / 255
    const g = data[p + 1] / 255
    const b = data[p + 2] / 255
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const d = max - min
    let h = 0
    if (d > 0) {
      if (max === r) h = ((g - b) / d) % 6
      else if (max === g) h = (b - r) / d + 2
      else h = (r - g) / d + 4
      h *= 30
      if (h < 0) h += 180
    }
    const s = max === 0 ? 0 : (d / max) * 255
    const v = max * 255
    if (ranges.some((q) => h >= q.hMin && h <= q.hMax && s >= q.sMin && s <= q.sMax && v >= q.vMin && v <= q.vMax)) mask[i] = 255
  }
  return mask
}

export function brightMask(image: RgbaImage, threshold: number) {
  const gray = grayscale(image)
  const mask = new Uint8Array(gray.length)
  for (let i = 0; i < gray.length; i++) if (gray[i] >= threshold) mask[i] = 255
  return mask
}

export function maskToImage(mask: Uint8Array, width: number, height: number, invert = false): RgbaImage {
  return grayToRgba(mask, width, height, invert)
}

export function padImage(image: RgbaImage, left: number, top: number, right: number, bottom: number, gray = 255): RgbaImage {
  const w = image.width + left + right
  const h = image.height + top + bottom
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = gray
    data[i * 4 + 1] = gray
    data[i * 4 + 2] = gray
    data[i * 4 + 3] = 255
  }
  for (let y = 0; y < image.height; y++) {
    const src = y * image.width * 4
    const dst = ((y + top) * w + left) * 4
    data.set(image.data.subarray(src, src + image.width * 4), dst)
  }
  return { width: w, height: h, data }
}

export function trimDark(image: RgbaImage, threshold = 120, margin = 3): RgbaImage | null {
  const gray = grayscale(image)
  let x0 = image.width
  let y0 = image.height
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (gray[y * image.width + x] < threshold) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return null
  return cropImage(image, Math.max(0, x0 - margin), Math.max(0, y0 - margin), x1 - x0 + 1 + margin * 2, y1 - y0 + 1 + margin * 2)
}

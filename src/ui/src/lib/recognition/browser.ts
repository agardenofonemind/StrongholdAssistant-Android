// 浏览器/Android WebView 端的识别入口：解码相册图片、加载本机 Tesseract、
// 调用纯 TS 的商店识别核心。整个流程不访问外网，也不启动持续录屏。

import type { NameCatalog, OcrEngine, OcrOptions, OcrResult, RgbaImage } from './types'
import { recognizeShopScreenshot } from './shop.ts'

interface TesseractWorkerLike {
  setParameters(p: Record<string, unknown>): Promise<unknown>
  recognize(image: unknown): Promise<{ data: { text?: string; confidence?: number } }>
  terminate(): Promise<unknown>
}

interface TesseractBundle {
  name: BrowserOcr
  digit: BrowserOcr
}

function assetBase() {
  // app.local 下 index.html 在 /assets/www/，Vite 产物在 /assets/www/assets/。
  // 用 document.baseURI 能同时覆盖 Android 和浏览器开发服务器。
  return new URL('./recognition/tesseract/', document.baseURI).href
}

class BrowserOcr implements OcrEngine {
  constructor(private readonly lang: 'chi_sim' | 'eng') {}
  private worker: TesseractWorkerLike | null = null
  private pending: Promise<void> | null = null

  async init() {
    if (this.worker) return
    if (!this.pending) {
      this.pending = this.create().catch((error) => {
        this.pending = null
        throw error
      })
    }
    await this.pending
  }

  private async create() {
    const mod: any = await import('tesseract.js')
    const api = mod?.createWorker ? mod : mod?.default
    if (!api || typeof api.createWorker !== 'function') throw new Error('Tesseract.js 没有加载成功。')
    const base = assetBase()
    const worker = await api.createWorker(this.lang, 1, {
      workerPath: `${base}worker.min.js`,
      corePath: `${base}tesseract-core-lstm.wasm.js`,
      langPath: base,
      gzip: false,
      cacheMethod: 'none',
      workerBlobURL: false,
      logger: () => {},
    })
    this.worker = worker as TesseractWorkerLike
  }

  async recognize(dataUrl: string, options: OcrOptions = {}): Promise<OcrResult> {
    await this.init()
    if (!this.worker) throw new Error('本机识别引擎尚未准备好。')
    await this.worker.setParameters({
      tessedit_pageseg_mode: String(options.psm ?? 6),
      tessedit_char_whitelist: options.whitelist ?? '',
      user_defined_dpi: '300',
    })
    const { data } = await this.worker.recognize(dataUrl)
    return {
      text: data.text ?? '',
      confidence: Math.max(0, Math.min(1, (data.confidence ?? 0) / 100)),
    }
  }

  async terminate() {
    if (this.worker) {
      try {
        await this.worker.terminate()
      } catch {
        /* 页面关闭时忽略 */
      }
      this.worker = null
    }
    this.pending = null
  }
}

let bundle: TesseractBundle | null = null
let pagehideBound = false

function getBundle() {
  if (!bundle) {
    bundle = { name: new BrowserOcr('chi_sim'), digit: new BrowserOcr('eng') }
    if (!pagehideBound && typeof window !== 'undefined') {
      pagehideBound = true
      window.addEventListener('pagehide', () => {
        const current = bundle
        bundle = null
        void current?.name.terminate()
        void current?.digit.terminate()
      })
    }
  }
  return bundle
}

export interface ShopDataUrlResult {
  result: Awaited<ReturnType<typeof recognizeShopScreenshot>>
  /** 与识别时使用的像素坐标一致的预览；大图可能被缩到 3200 像素以内。 */
  previewUrl: string
}

function canvasToPng(canvas: HTMLCanvasElement) {
  return canvas.toDataURL('image/png')
}

export function encodeRgbaPng(image: RgbaImage) {
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('浏览器无法创建用于 OCR 的 Canvas。')
  const imageData = context.createImageData(image.width, image.height)
  imageData.data.set(image.data)
  context.putImageData(imageData, 0, 0)
  return canvasToPng(canvas)
}

export async function decodeImageDataUrl(dataUrl: string, includePreview = true): Promise<{ image: RgbaImage; previewUrl: string }> {
  const blob = await (await fetch(dataUrl)).blob()
  const bitmap = await createImageBitmap(blob)
  const maxDimension = Math.max(bitmap.width, bitmap.height)
  // 相册照片可能很大；3200 像素已经足够保留游戏 HUD 的像素级信息。
  const scale = Math.min(1, 3200 / maxDimension)
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) {
    bitmap.close?.()
    throw new Error('浏览器无法创建用于截图的 Canvas。')
  }
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close?.()
  const pixels = context.getImageData(0, 0, width, height)
  return {
    image: { width, height, data: new Uint8ClampedArray(pixels.data) },
    previewUrl: includePreview ? (scale < 1 ? canvasToPng(canvas) : dataUrl) : '',
  }
}

export async function recognizeShopImage(
  image: RgbaImage,
  catalog: NameCatalog,
  onProgress?: (stage: string, done: number, total: number) => void,
) {
  const engines = getBundle()
  return recognizeShopScreenshot(image, {
    nameOcr: engines.name,
    digitOcr: engines.digit,
    encodePng: encodeRgbaPng,
    catalog,
    onProgress,
    engine: 'tesseract.js 6.0.1（chi_sim + eng 本机模型）',
  })
}

export async function recognizeShopDataUrl(
  dataUrl: string,
  catalog: NameCatalog,
  onProgress?: (stage: string, done: number, total: number) => void,
): Promise<ShopDataUrlResult> {
  const { image, previewUrl } = await decodeImageDataUrl(dataUrl)
  const result = await recognizeShopImage(image, catalog, onProgress)
  return { result, previewUrl }
}

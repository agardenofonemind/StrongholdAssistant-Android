import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { createWorker } from 'tesseract.js'

const tessDir = fileURLToPath(new URL('../../public/recognition/tesseract/', import.meta.url))

export function decodeImage(file) {
  const buf = fs.readFileSync(file)
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    const png = PNG.sync.read(buf)
    return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length) }
  }
  const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true })
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length) }
}

export function encodePng(image) {
  const png = new PNG({ width: image.width, height: image.height })
  png.data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength)
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
}

class NodeOcr {
  constructor(lang) {
    this.lang = lang
    this.worker = null
  }
  async init() {
    if (!this.worker) {
      this.worker = await createWorker(this.lang, 1, {
        langPath: tessDir,
        gzip: false,
        cacheMethod: 'none',
        logger: () => {},
      })
    }
  }
  async recognize(dataUrl, options = {}) {
    await this.init()
    await this.worker.setParameters({
      tessedit_pageseg_mode: String(options.psm ?? 6),
      tessedit_char_whitelist: options.whitelist ?? '',
    })
    const { data } = await this.worker.recognize(dataUrl)
    return { text: data.text, confidence: Math.max(0, Math.min(1, (data.confidence ?? 0) / 100)) }
  }
  async terminate() {
    if (this.worker) await this.worker.terminate()
    this.worker = null
  }
}

export function createOcrPair() {
  const nameOcr = new NodeOcr('chi_sim')
  const digitOcr = new NodeOcr('eng')
  return {
    nameOcr,
    digitOcr,
    async init() {
      await Promise.all([nameOcr.init(), digitOcr.init()])
    },
    async terminate() {
      await Promise.all([nameOcr.terminate(), digitOcr.terminate()])
    },
  }
}

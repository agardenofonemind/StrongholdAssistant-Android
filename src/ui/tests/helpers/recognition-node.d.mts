import type { OcrEngine } from '../../src/lib/recognition/types'
import type { RgbaImage } from '../../src/lib/recognition/types'
export function decodeImage(file: string): RgbaImage
export function encodePng(image: RgbaImage): string
export function createOcrPair(): { nameOcr: OcrEngine; digitOcr: OcrEngine; init(): Promise<void>; terminate(): Promise<void> }

// 第二阶段截图识别的共享类型。app 与 Node 回归测试共用；不依赖 Svelte。
import type { Operator, Equipment } from '../api/types'

export interface RgbaImage {
  width: number
  height: number
  data: Uint8ClampedArray
}

export interface PixelBox {
  x: number
  y: number
  width: number
  height: number
}

/** 原图像素坐标归一化到 0–1。UI 叠加框使用它，导入黑边/缩放都不会漂移。 */
export interface NormBox {
  x: number
  y: number
  width: number
  height: number
}

export type ShopTheme = 'terminal' | 'ursus' | 'closure' | 'unknown'
export type ShopCardKind = 'operator' | 'equipment' | 'unknown'

export interface OcrOptions {
  psm?: number
  /** 只允许出现的字符。中英文模型分开加载，数字用 eng。 */
  whitelist?: string
}

export interface OcrResult {
  text: string
  /** 0–1。Tesseract 自己的均值置信度，仅作为提示，不作为唯一正确性判断。 */
  confidence: number
}

export interface OcrEngine {
  init(): Promise<void>
  recognize(dataUrl: string, options?: OcrOptions): Promise<OcrResult>
  terminate?(): Promise<void> | void
}

export type PngEncoder = (image: RgbaImage) => Promise<string> | string

export interface NameCatalog {
  operators: Pick<Operator, 'name' | 'tier' | 'price' | 'obtain' | 'diy'>[]
  equipment: Pick<Equipment, 'name' | 'tier' | 'price'>[]
}

export interface ShopCandidate {
  name: string
  kind: 'operator' | 'equipment'
  score: number
}

export interface ShopCardRecognition {
  slot: number
  cardPresent: boolean
  name: string | null
  kind: ShopCardKind
  price: number | null
  /** 价格是套用图鉴/代码表，不是从图上数字读出来的。 */
  priceFromCatalog: boolean
  nameConfidence: number
  priceConfidence: number
  confidence: number
  rawName: string
  rawPrice: string
  candidates: ShopCandidate[]
  cardBox: PixelBox | null
  nameBox: NormBox | null
  priceBox: NormBox | null
  lowConfidence: boolean
}

export interface ShopEconomyRecognition {
  round: number | null
  money: number | null
  level: number | null
  upgradeCost: number | null
  rest: boolean | null
  confidence: number
  /** 回合/资金各自的 OCR 置信度；直播状态按字段记录，不能只用一个汇总值。 */
  roundConfidence?: number
  moneyConfidence?: number
  rawRound?: string
  rawMoney?: string
}

export interface ShopRecognitionResult {
  width: number
  height: number
  /** 去掉黑边后的 16:9 内容区，按原图归一化。 */
  content: NormBox
  workingWidth: number
  workingHeight: number
  theme: ShopTheme
  uiScale: number
  baseScale: number
  shopOpen: boolean
  shopOpenEvidence: string[]
  cards: ShopCardRecognition[]
  economy: ShopEconomyRecognition
  warnings: string[]
  engine: string
  elapsedMs: number
}

/** 真正写入 MatchInfo 的裁剪版本；不保留候选、框和原始 OCR，避免本局字符串过大。 */
export interface ShopShotCard {
  slot: number
  kind: ShopCardKind
  name: string | null
  price: number | null
  confidence: number
  lowConfidence: boolean
  priceFromCatalog: boolean
  manual?: boolean
}

export interface ShopShotEconomy {
  round: number | null
  money: number | null
  level: number | null
  upgradeCost: number | null
  rest: boolean | null
  confidence: number
}

export interface ShopShotReading {
  at: string
  width: number
  height: number
  theme: ShopTheme
  uiScale: number
  engine: string
  cards: ShopShotCard[]
  economy: ShopShotEconomy
  warnings: string[]
}

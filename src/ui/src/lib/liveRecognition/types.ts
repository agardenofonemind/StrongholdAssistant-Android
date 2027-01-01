// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3C); see PORTING.md.
// 实时识别流水线的共享类型。纯 TypeScript；Node 逻辑测试与 WebView 共用，不依赖 DOM/Svelte。
import type { NormBox, ShopCardKind, ShopTheme } from '../recognition/types.ts'
import type { CapturedFrame } from '../captureTypes.ts'

export const LIVE_MATCH_VERSION = 1 as const
export const LIVE_CARD_SLOTS = 6

export type LiveFieldId =
  | 'round'
  | 'money'
  | 'level'
  | 'upgradeCost'
  | 'shopOpen'
  | 'heldOperators'
  | 'activeBonds'
  | `card.${number}.${'presence' | 'name' | 'price'}`

/** 字段当前状态。value 始终只在“已确认”或“手动”时才有当前含义；过期时保留最后可信值。 */
export type LiveFieldStatus =
  | 'unknown'
  | 'not_visible'
  | 'confirmed_present'
  | 'confirmed_absent'
  | 'conflict'
  | 'manual'

export type LiveFieldSource = 'none' | 'recognizer' | 'catalog' | 'manual'

export interface LiveFieldProvenance {
  source: LiveFieldSource
  confidence: number
  timestamp: number
  matchId: string
  frameNumber: number
  sessionId: string | null
  engine: string | null
}

export interface LiveTrustedValue<T> {
  value: T
  status: LiveFieldStatus
  provenance: LiveFieldProvenance
}

export interface LiveCandidate<T> {
  value: T | null
  /** 明确的“不存在”候选；缺项（没有观察）永远不设置它。 */
  absent: boolean
  confidence: number
  source: LiveFieldSource
  timestamp: number
  frameNumber: number
  sessionId: string | null
  engine: string | null
  /** 连续的高置信度同值帧数；低置信度候选为 0。 */
  frames: number
  /** 在高置信度候选之间摇摆；状态会显示 conflict，直到稳定。 */
  conflict: boolean
  lowConfidence: boolean
}

export interface LiveField<T> {
  value: T | null
  status: LiveFieldStatus
  /** 当前帧不能确认（缺失/低置信度/等待多帧/冲突/未显示）时为 true；value 是最后可信值。 */
  stale: boolean
  provenance: LiveFieldProvenance
  lastTrusted: LiveTrustedValue<T> | null
  /** 当前未确认的观察（含低置信度提示），不参与已确认值。 */
  candidate: LiveCandidate<T> | null
  reason: string | null
}

export interface LiveCardField {
  slot: number
  presence: LiveField<boolean>
  name: LiveField<string>
  price: LiveField<number>
  kind: ShopCardKind
  priceFromCatalog: boolean
}

export interface LiveMatchState {
  version: typeof LIVE_MATCH_VERSION
  matchId: string
  sessionId: string | null
  updatedAt: number
  /** 已处理的最大帧号；用于拒绝乱序/过期结果。 */
  frameNumber: number
  /** 最近一次识别观察使用的帧号；同一帧不能重复计入稳定性。 */
  lastObservationFrameNumber: number | null
  screenType: 'shop' | 'non_shop' | 'unknown'
  screenReason: string | null
  screenEvidence: string[]
  theme: ShopTheme
  shopOpen: LiveField<boolean>
  round: LiveField<number>
  money: LiveField<number>
  /** 现有商店识别器不读等级/升级费；保留手动录入。 */
  level: LiveField<number>
  upgradeCost: LiveField<number>
  cards: LiveCardField[]
  /** 现有识别器不读；“当前已持有干员”保留手动录入，不能用未知推断为空。 */
  heldOperators: LiveField<string[]>
  /** 现有识别器不读；“当前已激活羁绊及等级”保留手动录入。 */
  activeBonds: LiveField<string[]>
  /** 内容变化后等待新结果；此期间绝不能把上一轮商店建议当成当前建议。 */
  shopRefreshPending: boolean
  /** 只有在当前商店内容已确认、无未决冲突/过期时才允许后续消费者使用商店购买建议。 */
  shopAdviceEligible: boolean
  shopRevision: number
  engine: string | null
  warnings: string[]
}

export interface LiveRecognitionEngine {
  /** 必须完成解码/画面类型/有效区域/内容指纹；不得调用完整 OCR。 */
  inspect(frame: CapturedFrame): Promise<LiveFrameInspection>
  /** 调用已有商店识别模块；不得越权做自动点击/保存。 */
  recognize(frame: CapturedFrame, inspection: LiveFrameInspection): Promise<LiveFrameObservation>
}

export interface LiveFrameRef {
  frameNumber: number
  sessionId?: string | null
  timestamp: number
}

export interface LiveFrameInspection {
  kind: 'shop_candidate' | 'non_shop' | 'unknown'
  theme: ShopTheme
  /** 去掉黑边后的有效内容区（按原图归一化）。 */
  content: NormBox
  /** 低分辨率内容指纹；不包含图片，不写盘。 */
  signature: Uint8Array
  presentSlots: number[]
  evidence: string[]
}

export interface LiveCardObservation {
  slot: number
  name: string | null
  kind: ShopCardKind
  price: number | null
  nameConfidence: number
  priceConfidence: number
  confidence: number
  lowConfidence: boolean
  priceFromCatalog: boolean
  /** 现有识别器只在卡片实际被识别到时给出；缺失不等于不存在。 */
  cardPresent: boolean
  /** 只有识别器能给出明确缺席证据时才为 true；当前商店识别器不会用它推断空槽。 */
  absent?: boolean
}

export interface LiveFrameObservation {
  frameNumber: number
  sessionId: string | null
  timestamp: number
  shopOpen: boolean
  theme: ShopTheme
  cards: LiveCardObservation[]
  round: number | null
  money: number | null
  roundConfidence: number
  moneyConfidence: number
  warnings: string[]
  engine: string | null
  elapsedMs?: number
}

export interface LiveRecognitionConfig {
  /** 普通字段（卡片名称/价格、商店可见）需要连续确认的帧数。 */
  minStableFrames: number
  /** 高风险字段（回合、资金、商店刷新后）需要连续确认的帧数。 */
  highRiskStableFrames: number
  nameConfidenceThreshold: number
  priceConfidenceThreshold: number
  economyConfidenceThreshold: number
  /** 内容指纹比较：单个采样点差值、明显变化点占比、整体平均差。 */
  framePixelDelta: number
  frameChangedRatioThreshold: number
  frameMeanDeltaThreshold: number
  /** 画面静止时的最大重验证间隔；不是每帧 OCR。 */
  revalidateIntervalMs: number
}

/**
 * 默认阈值依据：
 * - 卡片名称沿用第二阶段“低置信度”分界（match score < 0.8 不自动确认）；
 * - 2 帧确认可在 1 FPS 默认捕获下把光标/单帧残影与真实改动分开，事件延迟约 2–3 秒；
 * - 回落/资金/刷新属于高风险，3 帧（约 3–4 秒）减少单帧误读和上一轮商店建议误用；
 * - 128×72 内容指纹只过滤掉全屏噪声；资金位数的小变化仍会触发 OCR，细节见 docs/PHASE3C。
 * 所有值都可由构造参数覆盖；测试直接用更短/更长的配置验证。
 */
export const DEFAULT_LIVE_RECOGNITION_CONFIG: Readonly<LiveRecognitionConfig> = Object.freeze({
  minStableFrames: 2,
  highRiskStableFrames: 3,
  nameConfidenceThreshold: 0.8,
  priceConfidenceThreshold: 0.5,
  economyConfidenceThreshold: 0.5,
  framePixelDelta: 14,
  frameChangedRatioThreshold: 0.0004,
  frameMeanDeltaThreshold: 2.5,
  revalidateIntervalMs: 12_000,
})

export type LiveRuntimePhase = 'off' | 'waiting_for_capture' | 'running' | 'stale'

export interface LiveRuntimeStatus {
  phase: LiveRuntimePhase
  enabled: boolean
  busy: boolean
  note: string
  lastFrameNumber: number | null
  activeMatchId: string | null
  lastError: string | null
}

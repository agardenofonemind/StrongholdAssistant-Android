// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3C); see PORTING.md.
// 流水线：帧 -> 快速分类/定位 -> 内容指纹变化 -> 已有商店识别 -> 校验/多帧稳定性 -> MatchState。
// 它不重复实现 OCR，也不重设计推荐；分类/识别由 engine 注入，逻辑测试可替换。
import type { CapturedFrame } from '../captureTypes.ts'
import { compareFingerprints, type FingerprintDelta } from './fingerprint.ts'
import {
  hasPendingCandidates,
  createLiveMatchState,
  markNotVisible,
  markUnknown,
  markUnavailable,
  noteFrameSeen,
  noteShopContentChanged,
  observeLiveObservation,
  type ObserveResult,
} from './state.ts'
import {
  DEFAULT_LIVE_RECOGNITION_CONFIG,
  type LiveFrameInspection,
  type LiveFrameObservation,
  type LiveMatchState,
  type LiveRecognitionConfig,
  type LiveRecognitionEngine,
  type LiveRuntimeStatus,
} from './types.ts'

export interface LivePipelineOptions {
  matchId: string
  engine: LiveRecognitionEngine
  state?: LiveMatchState | null
  config?: Partial<LiveRecognitionConfig>
  now?: () => number
}

export type LiveFrameResultStatus =
  | 'duplicate'
  | 'stale'
  | 'non_shop'
  | 'unknown_screen'
  | 'skipped_unchanged'
  | 'recognized'
  | 'recognition_failed'
  | 'inspection_failed'
  | 'rejected'

export interface LiveFrameResult {
  status: LiveFrameResultStatus
  recognized: boolean
  state: LiveMatchState
  inspection?: LiveFrameInspection
  fingerprintDelta?: FingerprintDelta
  observation?: LiveFrameObservation
  issues?: string[]
  error?: string
}

/**
 * 纯逻辑流水线。一次只处理一帧；由调用方串行调用（runLiveRecognition 轮询器如此做）。
 * 不缓存队列/画面；只保留当前 MatchState 与上一指纹。
 */
export class LiveRecognitionPipeline {
  state: LiveMatchState
  private engine: LiveRecognitionEngine
  private config: LiveRecognitionConfig
  private readonly now: () => number
  private lastSeenSessionId: string | null = null
  private lastSeenFrameNumber = -1
  private lastAttemptSignature: Uint8Array | null = null
  private lastAcceptedSignature: Uint8Array | null = null
  private revision = 0
  private lastAttemptAt = 0
  private lastAttemptSucceeded = false

  constructor(options: LivePipelineOptions) {
    if (options.state && options.state.matchId === options.matchId) this.state = options.state
    else this.state = createLiveMatchState(options.matchId, (options.now ?? Date.now)())
    this.engine = options.engine
    this.config = { ...DEFAULT_LIVE_RECOGNITION_CONFIG, ...options.config }
    this.now = options.now ?? Date.now
  }

  get stateLatest(): LiveMatchState {
    return this.state
  }

  /** 测试/未来宿主可替换识别引擎；不改变 MatchState/帧身份约束。 */
  setEngine(engine: LiveRecognitionEngine) {
    this.engine = engine
  }

  /** 运行中调整稳定帧数/阈值；下一条观察即生效，不重置已有 MatchState。 */
  setConfig(config: Partial<LiveRecognitionConfig>) {
    this.config = { ...this.config, ...config }
  }

  private sessionOf(frame: CapturedFrame): string | null {
    return frame.sessionId ?? null
  }

  /** 换局：旧 pipeline 的 frame/signature 全部作废；调用方还必须用新 matchId 持久化校验。 */
  resetMatch(matchId: string) {
    this.state = createLiveMatchState(matchId, this.now())
    this.lastSeenSessionId = null
    this.lastSeenFrameNumber = -1
    this.lastAttemptSignature = null
    this.lastAcceptedSignature = null
    this.lastAttemptAt = 0
    this.lastAttemptSucceeded = false
  }

  /** 捕获暂停/停止：保留最后可信值并标过期；同一帧恢复后可重新观察。 */
  markCaptureUnavailable(reason = 'capture_unavailable') {
    this.revision++
    this.state.lastObservationFrameNumber = null
    markUnavailable(this.state, this.now(), reason)
    this.lastSeenFrameNumber = -1
  }

  /** 解除前已取到的帧不计入重新确认。保留已见帧号，强制下一张新帧重读。 */
  requestFreshObservation() {
    this.revision++
    this.lastAttemptSignature = null
  }

  async processFrame(frame: CapturedFrame): Promise<LiveFrameResult> {
    const stateAtStart = this.state
    const session = this.sessionOf(frame)
    if (this.lastSeenSessionId !== session) {
      this.lastSeenSessionId = session
      this.lastSeenFrameNumber = -1
      this.lastAttemptSignature = null
      this.lastAcceptedSignature = null
      this.lastAttemptAt = 0
      this.lastAttemptSucceeded = false
    }
    if (frame.frameNumber <= this.lastSeenFrameNumber) {
      return { status: 'duplicate', recognized: false, state: this.state, error: '重复/乱序帧号，未重新识别' }
    }
    this.lastSeenFrameNumber = frame.frameNumber
    const revision = ++this.revision
    const expired = () => this.state !== stateAtStart || revision !== this.revision
    const cancelled = (): LiveFrameResult => ({ status: 'stale', recognized: false, state: this.state })
    noteFrameSeen(this.state, frame, this.now())

    let inspection: LiveFrameInspection
    try {
      inspection = await this.engine.inspect(frame)
      if (expired()) return cancelled()
    } catch (e) {
      if (expired()) return cancelled()
      markUnknown(this.state, frame, 'inspection_failed')
      return { status: 'inspection_failed', recognized: false, state: this.state, error: (e as Error).message }
    }

    if (inspection.kind === 'non_shop') {
      markNotVisible(this.state, frame, 'classifier_non_shop')
      this.state.screenEvidence = [...inspection.evidence].slice(0, 8)
      this.lastAttemptSignature = null
      this.lastAcceptedSignature = null
      this.lastAttemptSucceeded = false
      return { status: 'non_shop', recognized: false, state: this.state, inspection }
    }
    if (inspection.kind === 'unknown') {
      markUnknown(this.state, frame, 'classifier_unknown')
      this.state.screenEvidence = [...inspection.evidence].slice(0, 8)
      this.lastAttemptSignature = null
      this.lastAttemptSucceeded = false
      return { status: 'unknown_screen', recognized: false, state: this.state, inspection }
    }

    const now = this.now()
    const delta = compareFingerprints(this.lastAttemptSignature, inspection.signature, this.config)
    const pending = hasPendingCandidates(this.state)
    const revalidate = now - this.lastAttemptAt >= this.config.revalidateIntervalMs
    const screenNeedsRecheck = this.state.screenType !== 'shop'
    const refreshUnresolved = this.state.shopRefreshPending
    const shouldRecognize = delta.changed || pending || revalidate || screenNeedsRecheck || refreshUnresolved
    if (!shouldRecognize) {
      return { status: 'skipped_unchanged', recognized: false, state: this.state, inspection, fingerprintDelta: delta }
    }

    const acceptedDelta = compareFingerprints(this.lastAcceptedSignature, inspection.signature, this.config)
    const changedFromAccepted = !!this.lastAcceptedSignature && acceptedDelta.changed
    if (this.state.screenType === 'shop' && changedFromAccepted && this.lastAcceptedSignature) {
      noteShopContentChanged(this.state, frame)
    }

    this.lastAttemptAt = now
    this.lastAttemptSignature = inspection.signature
    let observation: LiveFrameObservation
    try {
      observation = await this.engine.recognize(frame, inspection)
      if (expired()) return cancelled()
    } catch (e) {
      if (expired()) return cancelled()
      markUnknown(this.state, frame, 'recognition_failed')
      this.state.screenEvidence = [...inspection.evidence].slice(0, 8)
      this.lastAttemptSucceeded = false
      return { status: 'recognition_failed', recognized: false, state: this.state, inspection, error: (e as Error).message }
    }

    // 异步期间如果已经处理了更新帧/换了新局，旧结果不能覆盖新状态。
    if (this.state !== stateAtStart || stateAtStart.frameNumber > frame.frameNumber) {
      return { status: 'stale', recognized: false, state: this.state, inspection, error: '识别结果来自过期帧' }
    }
    if (observation.frameNumber !== frame.frameNumber || (observation.sessionId ?? null) !== (frame.sessionId ?? null)) {
      return { status: 'rejected', recognized: false, state: this.state, inspection, error: '识别结果帧身份不匹配' }
    }
    this.lastAttemptSucceeded = true
    if (!observation.shopOpen) {
      markNotVisible(this.state, frame, 'recognizer_not_open')
      this.state.screenEvidence = [...inspection.evidence].slice(0, 8)
      this.lastAcceptedSignature = null
      return { status: 'recognized', recognized: true, state: this.state, inspection, observation }
    }
    let merged: ObserveResult
    try {
      merged = observeLiveObservation(this.state, observation, frame, this.config, inspection.evidence)
    } catch (e) {
      return { status: 'rejected', recognized: false, state: this.state, inspection, observation, error: (e as Error).message }
    }
    if (merged.accepted || observation.shopOpen) this.lastAcceptedSignature = inspection.signature
    return {
      status: 'recognized',
      recognized: true,
      state: this.state,
      inspection,
      observation,
      issues: this.state.warnings,
    }
  }

  status(): LiveRuntimeStatus {
    return {
      phase: this.state.screenType === 'shop' ? 'running' : 'stale',
      enabled: true,
      busy: false,
      note: '',
      lastFrameNumber: this.state.frameNumber || null,
      activeMatchId: this.state.matchId,
      lastError: this.state.screenReason,
    }
  }
}

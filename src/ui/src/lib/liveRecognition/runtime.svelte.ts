// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3C); see PORTING.md.
// 设置面板开关 + 根级单例轮询器：只有用户开启后才使用 3B 当前帧；关闭/换局/捕获停止都会撤销建议资格。
import { api } from '../api'
import type { ScreenCaptureStatus } from '../captureTypes'
import { app } from '../state.svelte'
import { createLiveFrameSource, type FrameSource } from '../frameSource'
import { createBrowserLiveRecognitionEngine } from './browserEngine'
import { LiveRecognitionPipeline, type LiveFrameResult } from './pipeline'
import { clearManualOverride, copyLiveState, createLiveMatchState, manualOverride as applyManual } from './state'
import type { LiveFieldId, LiveMatchState, LiveRecognitionConfig, LiveRuntimePhase, LiveRuntimeStatus } from './types'
import { DEFAULT_LIVE_RECOGNITION_CONFIG, LIVE_MATCH_VERSION } from './types'

const POLL_MS = 1000
const CONFIG_KEY = 'sa.android.liveRecognitionConfig.v1'

function loadConfig(): LiveRecognitionConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY)
    return { ...DEFAULT_LIVE_RECOGNITION_CONFIG, ...(raw ? JSON.parse(raw) : {}) }
  } catch {
    return { ...DEFAULT_LIVE_RECOGNITION_CONFIG }
  }
}

function clampConfig(patch: Partial<LiveRecognitionConfig>): Partial<LiveRecognitionConfig> {
  const out: Partial<LiveRecognitionConfig> = {}
  const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : undefined
  const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined
  const minStableFrames = int(patch.minStableFrames, 1, 6); if (minStableFrames !== undefined) out.minStableFrames = minStableFrames
  const highRiskStableFrames = int(patch.highRiskStableFrames, 1, 10); if (highRiskStableFrames !== undefined) out.highRiskStableFrames = highRiskStableFrames
  const nameConfidenceThreshold = num(patch.nameConfidenceThreshold, 0.3, 0.99); if (nameConfidenceThreshold !== undefined) out.nameConfidenceThreshold = nameConfidenceThreshold
  const priceConfidenceThreshold = num(patch.priceConfidenceThreshold, 0.3, 0.99); if (priceConfidenceThreshold !== undefined) out.priceConfidenceThreshold = priceConfidenceThreshold
  const economyConfidenceThreshold = num(patch.economyConfidenceThreshold, 0.3, 0.99); if (economyConfidenceThreshold !== undefined) out.economyConfidenceThreshold = economyConfidenceThreshold
  const framePixelDelta = num(patch.framePixelDelta, 5, 64); if (framePixelDelta !== undefined) out.framePixelDelta = framePixelDelta
  const frameChangedRatioThreshold = num(patch.frameChangedRatioThreshold, 0.0001, 0.05); if (frameChangedRatioThreshold !== undefined) out.frameChangedRatioThreshold = frameChangedRatioThreshold
  const frameMeanDeltaThreshold = num(patch.frameMeanDeltaThreshold, 0.1, 20); if (frameMeanDeltaThreshold !== undefined) out.frameMeanDeltaThreshold = frameMeanDeltaThreshold
  const revalidateIntervalMs = num(patch.revalidateIntervalMs, 5000, 300000); if (revalidateIntervalMs !== undefined) out.revalidateIntervalMs = revalidateIntervalMs
  return out
}

function currentMatchKey() {
  return app.match.matchKey ?? 'local'
}

class LiveRuntime {
  enabled = $state(false)
  busy = $state(false)
  phase = $state<LiveRuntimePhase>('off')
  note = $state('')
  lastFrameNumber = $state<number | null>(null)
  activeMatchId = $state<string | null>(null)
  lastError = $state<string | null>(null)
  state = $state<LiveMatchState | null>(null)
  config = $state<LiveRecognitionConfig>(loadConfig())

  private timer: ReturnType<typeof setInterval> | null = null
  private pipeline: LiveRecognitionPipeline | null = null
  private source: FrameSource | null = null
  private lastPersistedJson = ''
  private lastCaptureState: ScreenCaptureStatus['state'] | null = null
  private epoch = 0
  private stopRequested = false

  get status(): LiveRuntimeStatus {
    return {
      phase: this.phase,
      enabled: this.enabled,
      busy: this.busy,
      note: this.note,
      lastFrameNumber: this.lastFrameNumber,
      activeMatchId: this.activeMatchId,
      lastError: this.lastError,
    }
  }

  private ensurePipeline(key = currentMatchKey()) {
    if (this.pipeline && this.activeMatchId === key) return this.pipeline
    const persisted = app.match.liveRecognition
    const state = persisted && persisted.version === LIVE_MATCH_VERSION && persisted.matchId === key
      ? copyLiveState(persisted)
      : createLiveMatchState(key, Date.now())
    const engine = createBrowserLiveRecognitionEngine(app.catalog)
    const pipeline = new LiveRecognitionPipeline({ matchId: key, engine, state, config: this.config })
    // 新会话/重新开启后，上一份状态只能作为最后可信值；在首次确认前必须视为过期。
    pipeline.markCaptureUnavailable('live_recognition_started')
    this.pipeline = pipeline
    this.source = createLiveFrameSource({ getLatestFrame: async () => (api.screenCaptureLatestFrame ? api.screenCaptureLatestFrame() : null) })
    this.activeMatchId = key
    this.state = copyLiveState(pipeline.state)
    this.lastPersistedJson = ''
    this.lastFrameNumber = null
    this.lastCaptureState = null
    return pipeline
  }

  private async persist(force = false) {
    if (!this.pipeline) return
    const snapshot = copyLiveState(this.pipeline.state)
    const json = JSON.stringify(snapshot)
    if (!force && json === this.lastPersistedJson) return
    this.lastPersistedJson = json
    if (!app.applyLiveRecognition) return
    try {
      const applied = await app.applyLiveRecognition(snapshot)
      if (applied === false) {
        // 识别/持久化期间换局：丢弃旧状态，下一次轮询会为新对局重建。
        this.lastPersistedJson = ''
        this.pipeline = null
        this.state = null
      }
    } catch (e) {
      this.lastPersistedJson = ''
      this.lastError = (e as Error).message || '实时识别状态写入失败'
      this.note = '识别结果未写入：当前对局可能已切换或宿主不可用。'
    }
  }

  private async captureStatus() {
    if (!api.screenCaptureStatus) return null
    try {
      return await api.screenCaptureStatus()
    } catch (e) {
      this.lastError = (e as Error).message || '无法读取捕获状态'
      return null
    }
  }

  private async markCaptureUnavailable(reason: string) {
    if (!this.pipeline) return
    if (this.pipeline.state.screenType === 'unknown' && this.pipeline.state.screenReason === reason) return
    this.pipeline.markCaptureUnavailable(reason)
    this.state = copyLiveState(this.pipeline.state)
    await this.persist()
  }

  private async poll() {
    if (!this.enabled || this.busy || this.stopRequested) return
    const epoch = this.epoch
    const expired = () => !this.enabled || epoch !== this.epoch || this.activeMatchId !== currentMatchKey()
    this.busy = true
    try {
      const key = currentMatchKey()
      if (!app.match.matchKey) {
        this.phase = 'off'
        this.note = '当前对局没有 matchKey，无法启动实时识别。'
        return
      }
      const pipeline = this.ensurePipeline(key)
      if (this.activeMatchId !== key) return
      const capture = await this.captureStatus()
      if (expired()) return
      this.lastCaptureState = capture?.state ?? null
      if (!capture || !capture.supported) {
        await this.markCaptureUnavailable('capture_unavailable')
        this.phase = 'waiting_for_capture'
        this.note = '当前宿主/平台不支持屏幕捕获，等待 3B 可用。'
        return
      }
      if (capture.state !== 'capturing') {
        await this.markCaptureUnavailable(`capture_${capture.state}`)
        this.phase = capture.state === 'paused' ? 'stale' : 'waiting_for_capture'
        this.note = capture.state === 'paused' ? '屏幕捕获已暂停；状态保留并标明过期。' : '等待用户开启/恢复屏幕捕获。'
        return
      }
      const frame = await this.source?.nextFrame().catch((e) => {
        this.lastError = (e as Error).message || '读取捕获帧失败'
        return null
      })
      if (expired()) return
      if (!frame) {
        this.phase = 'running'
        this.note = '捕获运行中；等待 3B 提供新帧。'
        return
      }
      const result: LiveFrameResult = await pipeline.processFrame(frame)
      if (expired()) return
      this.state = copyLiveState(pipeline.state)
      this.lastFrameNumber = frame.frameNumber
      this.lastError = result.error ?? null
      await this.persist()
      if (expired()) return
      this.phase = result.status === 'non_shop' || result.status === 'skipped_unchanged' || result.status === 'duplicate' || result.status === 'recognized'
        ? 'running'
        : result.status === 'unknown_screen' || result.status === 'stale' || result.status === 'inspection_failed' || result.status === 'recognition_failed'
          ? 'stale'
          : 'running'
      if (result.status === 'duplicate' || result.status === 'skipped_unchanged') this.note = '画面未变化，跳过完整识别。'
      else if (result.status === 'non_shop') this.note = '当前不是已确认的商店画面；保留上次可信值并标明过期。'
      else if (result.status === 'unknown_screen') this.note = '画面类型未知（过场/弹窗/遮挡？）；未验证字段不会更新。'
      else if (result.status === 'recognized') this.note = '已调用本机商店识别；等待多帧稳定/校验。'
      else if (result.error) this.note = result.error
      else this.note = ''
    } finally {
      this.busy = false
    }
  }

  setConfig(patch: Partial<LiveRecognitionConfig>) {
    const clean = clampConfig(patch)
    this.config = { ...this.config, ...clean }
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(this.config)) } catch { /* config is only a local tuning preference */ }
    this.pipeline?.setConfig(clean)
    this.note = '稳定帧数/阈值已更新；配置保存在本机。'
  }

  async setEnabled(value: boolean) {
    if (value === this.enabled) return
    this.epoch++
    if (value) {
      if (!app.match.matchKey) {
        this.note = '当前对局尚未准备，无法开启实时识别。'
        return
      }
      this.enabled = true
      this.stopRequested = false
      this.note = '等待 3B 屏幕捕获；捕获画面不会上传或写文件。'
      this.phase = 'waiting_for_capture'
      this.ensurePipeline(currentMatchKey())
      this.timer = setInterval(() => void this.poll(), POLL_MS)
      void this.poll()
    } else {
      this.enabled = false
      this.stopRequested = true
      this.note = '实时识别已关闭；最后状态标为过期。'
      if (this.timer) clearInterval(this.timer)
      this.timer = null
      await this.markCaptureUnavailable('live_recognition_disabled')
      this.phase = 'off'
    }
  }

  /** 设置面板的手动修正入口；manual 字段之后不被识别覆盖。 */
  async manual(id: LiveFieldId, value: unknown, kind?: 'operator' | 'equipment' | 'unknown') {
    if (!app.match.matchKey) return false
    const pipeline = this.ensurePipeline(currentMatchKey())
    const ok = applyManual(pipeline.state, id, value, Date.now(), kind ? { kind } : {})
    if (!ok) {
      this.note = '请填写范围内的整数或有效的字段值。'
      return false
    }
    this.state = copyLiveState(pipeline.state)
    this.note = '已手动修正；该字段优先于自动识别。'
    await this.persist(true)
    return true
  }

  async clearManual(id: LiveFieldId) {
    if (!app.match.matchKey) return false
    const pipeline = this.ensurePipeline(currentMatchKey())
    if (!clearManualOverride(pipeline.state, id)) return false
    const auto = id === 'round' || id === 'money' || id === 'shopOpen' || id.startsWith('card.')
    if (auto) {
      this.epoch++
      pipeline.requestFreshObservation()
    }
    this.state = copyLiveState(pipeline.state)
    this.note = auto ? '已解除，等待新的商店画面重新确认。' : '已清除。该字段暂不支持自动识别。'
    await this.persist(true)
    return true
  }

  describe(state: LiveMatchState | null = this.state) {
    if (!state) return '尚未创建实时识别状态'
    return `${state.screenType} · 回合 ${state.round.value ?? '—'} · 资金 ${state.money.value ?? '—'}`
  }
}

export const liveRuntime = new LiveRuntime()

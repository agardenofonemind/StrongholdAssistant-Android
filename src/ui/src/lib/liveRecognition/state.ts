// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3C); see PORTING.md.
// 统一 LiveMatchState：字段来源/置信度/时间戳/对局/帧号、状态、稳定性、冲突与手动优先级。
import {
  LIVE_CARD_SLOTS,
  LIVE_MATCH_VERSION,
  DEFAULT_LIVE_RECOGNITION_CONFIG,
  type LiveCandidate,
  type LiveCardField,
  type LiveField,
  type LiveFieldId,
  type LiveFieldProvenance,
  type LiveFrameObservation,
  type LiveFrameRef,
  type LiveMatchState,
  type LiveRecognitionConfig,
  type LiveFieldSource,
  type LiveFieldStatus,
  type LiveCardObservation,
} from './types.ts'

export type { LiveFieldId } from './types.ts'

const CLAMP = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

const isIntInRange = (n: unknown, lo: number, hi: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= lo && n <= hi

function configOr(config?: Partial<LiveRecognitionConfig>): LiveRecognitionConfig {
  return { ...DEFAULT_LIVE_RECOGNITION_CONFIG, ...config }
}

export function emptyProvenance(matchId: string, timestamp = 0): LiveFieldProvenance {
  return {
    source: 'none', confidence: 0, timestamp, matchId, frameNumber: 0, sessionId: null, engine: null,
  }
}

function emptyField<T>(matchId: string, timestamp = 0): LiveField<T> {
  return {
    value: null,
    status: 'unknown',
    stale: false,
    provenance: emptyProvenance(matchId, timestamp),
    lastTrusted: null,
    candidate: null,
    reason: null,
  }
}

function emptyCard(slot: number, matchId: string, timestamp: number): LiveCardField {
  return {
    slot,
    presence: emptyField<boolean>(matchId, timestamp),
    name: emptyField<string>(matchId, timestamp),
    price: emptyField<number>(matchId, timestamp),
    kind: 'unknown',
    priceFromCatalog: false,
  }
}

export function createLiveMatchState(matchId: string, now = Date.now()): LiveMatchState {
  return {
    version: LIVE_MATCH_VERSION,
    matchId,
    sessionId: null,
    updatedAt: now,
    frameNumber: 0,
    lastObservationFrameNumber: null,
    screenType: 'unknown',
    screenReason: null,
    screenEvidence: [],
    theme: 'unknown',
    shopOpen: emptyField<boolean>(matchId, now),
    round: emptyField<number>(matchId, now),
    money: emptyField<number>(matchId, now),
    level: emptyField<number>(matchId, now),
    upgradeCost: emptyField<number>(matchId, now),
    cards: Array.from({ length: LIVE_CARD_SLOTS }, (_, slot) => emptyCard(slot, matchId, now)),
    heldOperators: emptyField<string[]>(matchId, now),
    activeBonds: emptyField<string[]>(matchId, now),
    shopRefreshPending: false,
    shopAdviceEligible: false,
    shopRevision: 0,
    engine: null,
    warnings: [],
  }
}

export function beginNewLiveMatch(previous: LiveMatchState | null | undefined, matchId: string, now = Date.now()) {
  if (previous && previous.matchId === matchId) return previous
  return createLiveMatchState(matchId, now)
}

function confirmed(status: LiveFieldStatus) {
  return status === 'confirmed_present' || status === 'confirmed_absent'
}

function fresh<T>(field: LiveField<T>) {
  return field.status === 'manual' || (confirmed(field.status) && !field.stale && !field.candidate)
}

/** 当前字段是否满足“可用”的保守条件；商店建议另见 shopAdviceEligible。 */
export function fieldIsFresh<T>(field: LiveField<T>) {
  return fresh(field)
}

function copyProvenance(
  source: LiveFieldSource,
  confidence: number,
  timestamp: number,
  matchId: string,
  frameNumber: number,
  sessionId: string | null,
  engine: string | null,
): LiveFieldProvenance {
  return {
    source, confidence, timestamp, matchId, frameNumber, sessionId, engine,
  }
}

function trusted<T>(value: T | null, status: LiveFieldStatus, provenance: LiveFieldProvenance) {
  return { value: value as T, status, provenance }
}

interface ObservationContext {
  config: LiveRecognitionConfig
  frame: LiveFrameRef
  engine: string | null
  matchId: string
}

interface FieldObservation<T> {
  value: T | null
  absent?: boolean
  confidence: number
  source?: LiveFieldSource
  lowConfidence?: boolean
}

/**
 * 对一个字段执行校验后的稳定性合并。缺失（obs=null）绝不当成“确认不存在”。
 */
function observeField<T>(
  field: LiveField<T>,
  obs: FieldObservation<T> | null,
  ctx: ObservationContext,
  requiredFrames: number,
  threshold: number,
  device: { absentValue?: T } = {},
): { confirmed: boolean; accepted: boolean } {
  if (field.status === 'manual') return { confirmed: false, accepted: false }
  const frame = ctx.frame
  const base = {
    confidence: obs ? CLAMP(obs.confidence, 0, 1) : 0,
    source: obs?.source ?? ('recognizer' as LiveFieldSource),
    timestamp: frame.timestamp,
    frameNumber: frame.frameNumber,
    sessionId: frame.sessionId ?? null,
    engine: ctx.engine,
  }
  if (!obs) {
    field.stale = true
    field.candidate = null
    field.reason = 'not_recognized'
    return { confirmed: false, accepted: false }
  }
  const absent = !!obs.absent
  const confidence = base.confidence
  const low = absent ? false : (obs.lowConfidence === true || confidence < threshold)
  const value = absent ? (device.absentValue ?? null) : obs.value
  if (low) {
    field.stale = true
    field.candidate = {
      value,
      absent,
      confidence,
      source: base.source,
      timestamp: base.timestamp,
      frameNumber: base.frameNumber,
      sessionId: base.sessionId,
      engine: base.engine,
      frames: 0,
      conflict: false,
      lowConfidence: true,
    }
    field.reason = 'low_confidence'
    return { confirmed: false, accepted: false }
  }

  const currentConfirmed = confirmed(field.status)
  const sameAsCurrent = currentConfirmed && (field.status === 'confirmed_absent' ? absent : (!absent && Object.is(field.value, value)))
  if (sameAsCurrent) {
    const nextStatus: LiveFieldStatus = absent ? 'confirmed_absent' : 'confirmed_present'
    const prov = copyProvenance(base.source, confidence, base.timestamp, ctx.matchId, base.frameNumber, base.sessionId, base.engine)
    field.status = nextStatus
    field.value = value
    field.provenance = prov
    field.lastTrusted = trusted(value, nextStatus, prov)
    field.stale = false
    field.candidate = null
    field.reason = null
    return { confirmed: true, accepted: true }
  }

  const previous = field.candidate
  const sameCandidate = !!previous && !previous.lowConfidence
    && previous.absent === absent
    && Object.is(previous.value, value)
  const wasConflict = field.status === 'conflict'
  const differentCandidate = !!previous && !previous.lowConfidence && !sameCandidate
  const frames = sameCandidate ? previous.frames + 1 : 1
  const conflict = differentCandidate || wasConflict
  const nextCandidate: LiveCandidate<T> = {
    value,
    absent,
    confidence,
    source: base.source,
    timestamp: base.timestamp,
    frameNumber: base.frameNumber,
    sessionId: base.sessionId,
    engine: base.engine,
    frames,
    conflict,
    lowConfidence: false,
  }
  field.stale = true
  field.candidate = nextCandidate
  field.reason = conflict ? 'conflict' : 'awaiting_confirmation'
  if (conflict) field.status = 'conflict'
  // 当前 status=confirmed 时，pending 期间仍保留最后可信状态；只有 status=unknown 才继续未知。
  if (frames >= Math.max(1, requiredFrames)) {
    const nextStatus: LiveFieldStatus = absent ? 'confirmed_absent' : 'confirmed_present'
    const prov = copyProvenance(base.source, confidence, base.timestamp, ctx.matchId, base.frameNumber, base.sessionId, base.engine)
    field.status = nextStatus
    field.value = value
    field.provenance = prov
    field.lastTrusted = trusted(value, nextStatus, prov)
    field.stale = false
    field.candidate = null
    field.reason = null
    return { confirmed: true, accepted: true }
  }
  return { confirmed: false, accepted: false }
}

/** 缺失字段：保留最后可信值和状态，只标记过期；绝不改成 confirmed_absent。 */
function markMissing<T>(field: LiveField<T>) {
  if (field.status === 'manual') return
  // 从未确认过的字段保持 unknown；stale 只表示“有最后可信值但当前未确认”。
  field.stale = field.status !== 'unknown'
  field.candidate = null
  field.reason = field.status === 'unknown' ? null : 'not_recognized'
}

function allRecognizedFields(state: LiveMatchState): LiveField<any>[] {
  return [
    state.shopOpen, state.round, state.money, state.level, state.upgradeCost,
    ...state.cards.flatMap((card) => [card.presence, card.name, card.price]),
  ]
}

function recognizedFieldForManual(state: LiveMatchState, id: LiveFieldId): LiveField<any> | null {
  if (id === 'round') return state.round
  if (id === 'money') return state.money
  if (id === 'level') return state.level
  if (id === 'upgradeCost') return state.upgradeCost
  if (id === 'shopOpen') return state.shopOpen
  if (id === 'heldOperators') return state.heldOperators
  if (id === 'activeBonds') return state.activeBonds
  const match = /^card\.(\d+)\.(presence|name|price)$/.exec(id)
  if (!match) return null
  const card = state.cards[Number(match[1])]
  if (!card) return null
  if (match[2] === 'presence') return card.presence
  if (match[2] === 'name') return card.name
  return card.price
}

export interface ManualOverrideOptions {
  kind?: LiveCardField['kind']
}

/** 手动修正：立即成为 manual，识别结果之后不能覆盖，直到明确清除。 */
export function manualOverride(
  state: LiveMatchState,
  id: LiveFieldId,
  value: unknown,
  at = Date.now(),
  options: ManualOverrideOptions = {},
): boolean {
  const field = recognizedFieldForManual(state, id)
  if (!field) return false
  if (id === 'round' && !isIntInRange(value, 1, 20)) return false
  if (id === 'money' && !isIntInRange(value, 0, 999)) return false
  if (id === 'level' && !isIntInRange(value, 1, 6)) return false
  if (id === 'upgradeCost' && !isIntInRange(value, 0, 999)) return false
  const cardMatch = /^card\.(\d+)\.price$/.exec(id)
  if (cardMatch && !isIntInRange(value, 0, 9)) return false
  if (id === 'shopOpen' && typeof value !== 'boolean') return false
  const cardName = /^card\.\d+\.name$/.test(id)
  if (cardName && (typeof value !== 'string' || !value.trim())) return false
  const cardPresence = /^card\.\d+\.presence$/.test(id)
  if (cardPresence && typeof value !== 'boolean') return false
  if ((id === 'heldOperators' || id === 'activeBonds') && (!Array.isArray(value) || value.some((x) => typeof x !== 'string'))) return false
  if (!id.startsWith('card.') && id !== 'shopOpen' && id !== 'heldOperators' && id !== 'activeBonds' && typeof value !== 'number') return false

  if (Object.is(value, -0)) value = 0
  const provenance = copyProvenance('manual', 1, at, state.matchId, state.frameNumber, state.sessionId, null)
  field.status = 'manual'
  field.value = value
  field.stale = false
  field.provenance = provenance
  field.lastTrusted = trusted(value, 'manual', provenance)
  field.candidate = null
  field.reason = null
  if (id.endsWith('.name') && options.kind) {
    const card = state.cards[Number(/^card\.(\d+)/.exec(id)?.[1])]
    if (card) card.kind = options.kind
  }
  if (id.endsWith('.price')) {
    const card = state.cards[Number(/^card\.(\d+)/.exec(id)?.[1])]
    if (card) card.priceFromCatalog = false
  }
  state.updatedAt = at
  recomputeShopAdviceEligible(state)
  return true
}

export function clearManualOverride(state: LiveMatchState, id: LiveFieldId, at = Date.now()): boolean {
  const field = recognizedFieldForManual(state, id)
  if (!field || field.status !== 'manual') return false
  Object.assign(field, emptyField(state.matchId, at), { reason: 'manual_cleared' })
  const slot = /^card\.(\d+)\.(name|price)$/.exec(id)
  if (slot) {
    const card = state.cards[Number(slot[1])]
    if (slot[2] === 'name') card.kind = 'unknown'
    else card.priceFromCatalog = false
  }
  state.updatedAt = at
  recomputeShopAdviceEligible(state)
  return true
}

export function hasPendingCandidates(state: LiveMatchState) {
  return allRecognizedFields(state).some((field) => field.candidate && !field.candidate.lowConfidence && field.candidate.frames > 0)
}

/** 显式缺席（只由识别器/测试的明确证据产生），不是“没识别到”。 */
export function explicitAbsence<T>(value: T | null = null): FieldObservation<T> {
  return { value, absent: true, confidence: 1, source: 'recognizer' }
}

export function markNotVisible(state: LiveMatchState, frame: LiveFrameRef, reason = 'screen_not_shop') {
  if (state.sessionId && frame.sessionId && state.sessionId !== frame.sessionId) return
  state.frameNumber = Math.max(state.frameNumber, frame.frameNumber)
  state.lastObservationFrameNumber = frame.frameNumber
  state.sessionId = frame.sessionId ?? state.sessionId
  state.updatedAt = frame.timestamp
  state.screenType = 'non_shop'
  state.screenReason = reason
  state.shopRefreshPending = false
  state.shopAdviceEligible = false
  for (const field of [state.shopOpen, state.round, state.money, ...state.cards.flatMap((card) => [card.presence, card.name, card.price])]) {
    if (field.status === 'manual') continue
    field.status = 'not_visible'
    field.stale = true
    field.candidate = null
    field.reason = 'not_visible'
  }
}

export function markUnknown(state: LiveMatchState, frame: LiveFrameRef, reason = 'unknown_screen') {
  if (state.sessionId && frame.sessionId && state.sessionId !== frame.sessionId) return
  const previousShop = state.screenType === 'shop'
  state.frameNumber = Math.max(state.frameNumber, frame.frameNumber)
  state.lastObservationFrameNumber = frame.frameNumber
  state.sessionId = frame.sessionId ?? state.sessionId
  state.updatedAt = frame.timestamp
  state.screenType = 'unknown'
  state.screenReason = reason
  state.shopAdviceEligible = false
  if (previousShop) {
    state.shopRefreshPending = true
    state.shopRevision += 1
  }
  for (const field of [state.shopOpen, state.round, state.money, ...state.cards.flatMap((card) => [card.presence, card.name, card.price])]) {
    if (field.status === 'manual') continue
    field.stale = true
    field.candidate = null
    field.reason = reason
  }
}

/** 捕获暂停/停止/当前无可用帧：保留最后可信值，只标过期；不能推断商店/对局结束。 */
export function markUnavailable(state: LiveMatchState, now = Date.now(), reason = 'capture_unavailable') {
  state.updatedAt = now
  state.screenType = 'unknown'
  state.screenReason = reason
  state.shopAdviceEligible = false
  for (const field of [state.shopOpen, state.round, state.money, ...state.cards.flatMap((card) => [card.presence, card.name, card.price])]) {
    if (field.status === 'manual') continue
    field.stale = true
    field.candidate = null
    field.reason = reason
  }
}

/** 画面变化（商店刷新/旋转/弹窗等）时先撤销当前建议资格，保留最后可信字段并标过期。 */
export function noteShopContentChanged(state: LiveMatchState, frame: LiveFrameRef) {
  if (state.screenType !== 'shop') return
  state.updatedAt = frame.timestamp
  state.shopRefreshPending = true
  state.shopRevision += 1
  state.shopAdviceEligible = false
  for (const field of [state.shopOpen, state.round, state.money, ...state.cards.flatMap((card) => [card.presence, card.name, card.price])]) {
    if (field.status === 'manual') continue
    field.stale = true
    field.candidate = null
    field.reason = 'shop_content_changed'
  }
}

export function noteFrameSeen(state: LiveMatchState, frame: LiveFrameRef, at = frame.timestamp) {
  const session = frame.sessionId ?? null
  let sessionChanged = false
  if (state.sessionId && session && state.sessionId !== session) {
    // 新捕获会话（3B 重新授权/重新开始）在同一个对局内也要重新确认稳定性，不能跨会话累计。
    sessionChanged = true
    for (const field of allRecognizedFields(state)) {
      if (field.status === 'manual') continue
      // 新捕获会话没有已验证的当前画面：保留最后可信值，但当前状态回到未知。
      field.status = 'unknown'
      field.candidate = null
      field.stale = true
      field.reason = 'capture_session_changed'
    }
    state.lastObservationFrameNumber = null
    state.frameNumber = 0
    state.shopAdviceEligible = false
  }
  if (!state.sessionId && session) state.sessionId = session
  if (session) state.sessionId = session
  state.frameNumber = sessionChanged ? frame.frameNumber : Math.max(state.frameNumber, frame.frameNumber)
  state.updatedAt = at
  if (sessionChanged) recomputeShopAdviceEligible(state)
}

export function recomputeShopAdviceEligible(state: LiveMatchState) {
  const shopOpenFresh = fresh(state.shopOpen) && state.shopOpen.value === true
  const economyFresh = fresh(state.round) && state.round.value !== null && fresh(state.money) && state.money.value !== null
  const hasProduct = state.cards.some(c => fresh(c.presence) && c.presence.value === true)
  const cardsFresh = hasProduct && state.cards.every((card) => {
    // 明确存在的卡：名称/价格也必须当前确认或手动，否则把建议关掉。
    const presenceFresh = fresh(card.presence)
    if (presenceFresh && card.presence.value === true) {
      return fresh(card.name) && fresh(card.price) && card.name.status !== 'conflict' && card.price.status !== 'conflict'
    }
    return !card.name.stale && !card.price.stale
  })
  state.shopAdviceEligible = state.screenType === 'shop' && !state.shopRefreshPending && shopOpenFresh && economyFresh && cardsFresh && !hasPendingCandidates(state)
  return state.shopAdviceEligible
}

export function frameFrom(value: Pick<LiveFrameRef, 'frameNumber' | 'timestamp'> & { sessionId?: string | null }): LiveFrameRef {
  return { frameNumber: value.frameNumber, timestamp: value.timestamp, sessionId: value.sessionId ?? null }
}

export function sanitizeLiveObservation(observation: LiveFrameObservation): { observation: LiveFrameObservation; issues: string[] } {
  const issues: string[] = []
  const clampConf = (v: unknown) => CLAMP(finite(v) ? v : 0, 0, 1)
  const bySlot = new Map<number, LiveCardObservation>()
  for (const raw of observation.cards ?? []) {
    if (!Number.isInteger(raw.slot) || raw.slot < 0 || raw.slot >= LIVE_CARD_SLOTS) {
      issues.push(`忽略越界卡槽 ${String(raw.slot)}`)
      continue
    }
    const absent = raw.absent === true
    const name = absent ? null : (typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : null)
    let price: number | null = null
    if (!absent && raw.price != null) {
      if (!finite(raw.price) || raw.price < 0 || raw.price > 9 || !Number.isInteger(raw.price)) issues.push(`卡槽 ${raw.slot} 价格越界，忽略`)
      else price = raw.price
    }
    bySlot.set(raw.slot, {
      slot: raw.slot,
      name,
      kind: raw.kind ?? 'unknown',
      price,
      nameConfidence: clampConf(raw.nameConfidence),
      priceConfidence: clampConf(raw.priceConfidence),
      confidence: clampConf(raw.confidence),
      lowConfidence: raw.lowConfidence === true,
      priceFromCatalog: raw.priceFromCatalog === true,
      cardPresent: raw.cardPresent === true,
      absent,
    })
  }
  const round = observation.round != null && finite(observation.round) && observation.round >= 1 && observation.round <= 20
    ? Math.round(observation.round) : (observation.round == null ? null : (issues.push('回合越界，忽略'), null))
  const money = observation.money != null && finite(observation.money) && observation.money >= 0 && observation.money <= 999
    ? Math.round(observation.money) : (observation.money == null ? null : (issues.push('资金越界，忽略'), null))
  return {
    observation: {
      frameNumber: observation.frameNumber,
      sessionId: observation.sessionId ?? null,
      timestamp: observation.timestamp,
      shopOpen: observation.shopOpen === true,
      theme: observation.theme ?? 'unknown',
      cards: [...bySlot.values()].sort((a, b) => a.slot - b.slot),
      round,
      money,
      roundConfidence: clampConf(observation.roundConfidence),
      moneyConfidence: clampConf(observation.moneyConfidence),
      warnings: Array.isArray(observation.warnings) ? observation.warnings.filter((x) => typeof x === 'string') : [],
      engine: observation.engine ?? null,
      elapsedMs: observation.elapsedMs,
    },
    issues,
  }
}

export interface ObserveResult {
  accepted: boolean
  stale: boolean
  refreshPending: boolean
}

/**
 * 合并一帧已校验的 OCR 观察。调用方必须保证 matchId 仍属于当前对局，且已调用 noteFrameSeen/noteShopContentChanged 时使用同一帧。
 * 缺失字段保持最后可信值并标过期；绝不把缺失当作“确认不存在”。
 */
export function observeLiveObservation(
  state: LiveMatchState,
  rawObservation: LiveFrameObservation,
  frame: LiveFrameRef,
  config: Partial<LiveRecognitionConfig> = {},
  evidence: string[] = [],
): ObserveResult {
  const cfg = configOr(config)
  const { observation, issues } = sanitizeLiveObservation(rawObservation)
  if (observation.frameNumber !== frame.frameNumber) {
    return { accepted: false, stale: true, refreshPending: state.shopRefreshPending }
  }
  const frameSession = frame.sessionId ?? state.sessionId ?? null
  if (state.sessionId && frameSession !== state.sessionId) return { accepted: false, stale: true, refreshPending: state.shopRefreshPending }
  if (observation.frameNumber < state.frameNumber) return { accepted: false, stale: true, refreshPending: state.shopRefreshPending }
  if (state.lastObservationFrameNumber !== null && observation.frameNumber <= state.lastObservationFrameNumber && frameSession === state.sessionId) {
    return { accepted: false, stale: true, refreshPending: state.shopRefreshPending }
  }
  state.frameNumber = Math.max(state.frameNumber, frame.frameNumber)
  state.lastObservationFrameNumber = frame.frameNumber
  state.sessionId = frameSession
  state.updatedAt = observation.timestamp
  state.engine = observation.engine
  state.warnings = [...observation.warnings, ...issues].slice(0, 12)
  state.screenEvidence = [...evidence].slice(0, 8)
  state.theme = observation.theme

  if (!observation.shopOpen) {
    markNotVisible(state, { frameNumber: frame.frameNumber, timestamp: frame.timestamp, sessionId: frameSession }, 'recognizer_not_open')
    state.screenEvidence = [...evidence].slice(0, 8)
    state.warnings = [...observation.warnings, ...issues].slice(0, 12)
    return { accepted: false, stale: true, refreshPending: state.shopRefreshPending }
  }

  if (state.screenType !== 'shop') {
    for (const field of [state.shopOpen, state.round, state.money, ...state.cards.flatMap((card) => [card.presence, card.name, card.price])]) {
      if (field.status === 'not_visible') {
        field.status = 'unknown'
        field.stale = true
        field.candidate = null
        field.reason = 'waiting_for_confirmation'
      }
    }
  }
  state.screenType = 'shop'
  state.screenReason = null
  state.theme = observation.theme

  const ctx: ObservationContext = { config: cfg, frame: { ...frame, sessionId: frameSession }, engine: observation.engine, matchId: state.matchId }
  let acceptedAny = false
  const apply = <T>(field: LiveField<T>, obs: FieldObservation<T> | null, required: number, threshold: number, absentValue?: T) => {
    const r = observeField(field, obs, ctx, required, threshold, { absentValue })
    acceptedAny = acceptedAny || r.accepted
  }

  // 商店本身是当前画面类型，使用普通阈值；随后所有字段独立做稳定性确认。
  apply(state.shopOpen, { value: true, confidence: 1, source: 'recognizer' }, cfg.minStableFrames, 0.5)
  apply(state.round, observation.round == null ? null : { value: observation.round, confidence: observation.roundConfidence }, cfg.highRiskStableFrames, cfg.economyConfidenceThreshold)
  apply(state.money, observation.money == null ? null : { value: observation.money, confidence: observation.moneyConfidence }, cfg.highRiskStableFrames, cfg.economyConfidenceThreshold)

  const observedCards = new Map(observation.cards.map((card) => [card.slot, card]))
  for (const card of state.cards) {
    const observed = observedCards.get(card.slot)
    if (!observed) {
      // 没有识别到 -> unknown/stale，不是不存在；不把空槽推断出来。
      markMissing(card.presence)
      markMissing(card.name)
      markMissing(card.price)
      continue
    }
    const presenceConfidence = Math.max(observed.confidence, observed.nameConfidence, observed.priceConfidence, 0.5)
    apply(card.presence, {
      value: observed.absent ? false : true,
      absent: observed.absent === true,
      confidence: presenceConfidence,
      source: 'recognizer',
    }, cfg.minStableFrames, 0.5, false)
    if (observed.absent) {
      apply(card.name, explicitAbsence<string>(), cfg.minStableFrames, 0, null)
      apply(card.price, explicitAbsence<number>(), cfg.minStableFrames, 0, null)
    } else {
      apply(card.name, observed.name == null ? null : {
        value: observed.name,
        confidence: observed.nameConfidence,
        source: 'recognizer',
        lowConfidence: observed.nameConfidence < cfg.nameConfidenceThreshold,
      }, cfg.minStableFrames, cfg.nameConfidenceThreshold)
      apply(card.price, observed.price == null ? null : {
        value: observed.price,
        confidence: observed.priceConfidence,
        source: observed.priceFromCatalog ? 'catalog' : 'recognizer',
        lowConfidence: observed.priceFromCatalog || observed.priceConfidence < cfg.priceConfidenceThreshold,
      }, cfg.minStableFrames, cfg.priceConfidenceThreshold)
    }
    card.priceFromCatalog = observed.priceFromCatalog
    if (card.name.status === 'confirmed_present' && card.name.provenance.frameNumber === frame.frameNumber && observed.kind) card.kind = observed.kind
  }

  // level/upgradeCost/heldOperators/activeBonds 没有现有识别器支持，只保留手动录入，不在此覆盖。

  if (!hasPendingCandidates(state) && state.shopRefreshPending && acceptedAny) state.shopRefreshPending = false
  recomputeShopAdviceEligible(state)
  return { accepted: acceptedAny, stale: true, refreshPending: state.shopRefreshPending }
}

export function fieldIdForCard(slot: number, field: 'presence' | 'name' | 'price'): LiveFieldId {
  return `card.${slot}.${field}` as LiveFieldId
}

export function copyLiveState(state: LiveMatchState): LiveMatchState {
  return JSON.parse(JSON.stringify(state)) as LiveMatchState
}

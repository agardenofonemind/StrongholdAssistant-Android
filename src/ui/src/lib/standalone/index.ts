// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-26) for StrongholdAssistant; see PORTING.md.
// Android 移植版的独立宿主（不依赖 Windows 的 WPF / WebView2 / .NET）。
// 负责：真实当期图鉴数据、阵容/错题本/历史/设置的本机持久化、手动本局信息、备份导入导出。
// 不含：画面/旁路识别、站位模拟、自动操作、Windows 游戏窗口覆盖层、森空岛登录；Android 3A 的系统悬浮窗由原生 OverlayService 提供，本宿主只提供快照。
import type {
  Api,
  BackupSummary,
  Catalog,
  CovenantGoal,
  ImportMode,
  Lineup,
  MatchInfo,
  MatchRecord,
  MyTip,
  Roster,
  Session,
  Settings,
  UpdateStatus,
} from '../api/types'
import rawCatalog from './catalog.json'
import bossBoardData from '../mock/boss-boards.json'
import { emptyMatch } from '../matchSource'
import type { ShopShotReading } from '../recognition/types'
import type { OverlaySnapshot, OverlayStatus } from '../overlayTypes'
import type { CapturedFrame, ScreenCaptureStatus } from '../captureTypes'
import { LIVE_MATCH_VERSION, type LiveMatchState } from '../liveRecognition/types'
import { projectLiveEconomy } from '../liveRecognition/projection'
import { markUnavailable } from '../liveRecognition/state'
import { IS_ANDROID, ANDROID_VERSION } from '../platform'

const catalog = rawCatalog as unknown as Catalog
// 首领路线棋盘：由上游 v1.5.0 的 garrison_routes / garrison_maps 预生成（与桌面版 bossBoard 同样的关卡查找规则）
const bossBoards = bossBoardData as unknown as {
  levels: Record<string, string>
  boards: Record<string, { cells: string[]; bossWalkable: boolean[][]; levels: Record<string, { routes: import('../api/types').BoardRoute[]; bossSpots: { col: number; row: number }[] }> }>
}
const PREFIX = 'sa.android.'
const stateFlag = '__sa_android_host__'
const native = typeof window !== 'undefined' ? (window as any).SAAndroid : undefined

declare global {
  interface Window {
    __saBridgeDone?: (id: string, ok: boolean, value: unknown) => void
  }
}

// ── 原生桥（Android WebView 注入；浏览器里自动回退）──────────────────────────
let bridgeSeq = 0
const bridgePending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
if (typeof window !== 'undefined') {
  window.__saBridgeDone = (id, ok, value) => {
    const p = bridgePending.get(id)
    if (!p) return
    bridgePending.delete(id)
    ok ? p.resolve(value) : p.reject(new Error(String(value ?? '安卓桥接调用失败')))
  }
}

function bridgeCall<T>(method: string, ...args: unknown[]): Promise<T> {
  if (!native || typeof native[method] !== 'function') return Promise.reject(new Error('安卓桥接暂不可用'))
  return new Promise<T>((resolve, reject) => {
    const id = `b${++bridgeSeq}`
    bridgePending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    try {
      native[method](id, ...args)
    } catch (e) {
      bridgePending.delete(id)
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

// ── 本机存储 ────────────────────────────────────────────────────────────────
function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw == null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* 存储满了就保持内存里的状态；读取回退到代码默认值 */
  }
}
const clone = <T,>(v: T): T => {
  try {
    if (typeof structuredClone === 'function') return structuredClone(v)
  } catch {
    // Svelte $state 代理不能被 structuredClone；本机存储里的状态都能 JSON 化。
  }
  return JSON.parse(JSON.stringify(v)) as T
}
const newId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`)
const now = () => new Date().toISOString()

type Listener = (value: any) => void
const listeners: Record<string, Set<Listener>> = {}
const listen = (event: string) => (cb: Listener) => {
  ;(listeners[event] ??= new Set()).add(cb)
  return () => void listeners[event]?.delete(cb)
}
const emit = (event: string, data: unknown) => listeners[event]?.forEach((cb) => cb(data))

// ── 默认设置（与桌面版默认值一致；去掉 Windows 专属能力）────────────────────
const defaultSettings: Settings = {
  gameTheme: 'terminal',
  gameThemeAuto: false,
  markerStyles: { key: { show: true, color: '#F3B322' }, tracked: { show: true, color: '#3CF0C2' }, pickable: { show: true, color: '#A98BFF' }, labels: true },
  uiFont: '',
  uiFontWeight: 'normal',
  uiSkin: 'follow',
  uiScheme: 'system',
  uiAccent: '',
  shopMarkers: true,
  shopAdvice: false,
  shopScanSpeed: 'normal',
  routes: { enabled: false, display: 'always', peekSeconds: 6, hotkey: 'Alt+R', overlap: 'cycle', cycleSeconds: 2.2, fly: 'main', side: 'auto' },
  overlayLayers: { placement: true, pending: true, upgrade: true },
  placementGoal: 'balanced',
  fieldAuto: false,
  fieldHotkey: 'Alt+F',
  collect: false,
  autoCheckUpdate: false,
  updateSource: 'github',
  mirrorChyanCdk: '',
  githubToken: '',
  githubTokenExpiresAt: '',
  updateProxy: '',
  autoDownloadUpdate: false,
  uiScale: 'auto',
  alwaysOnTop: false,
  followGame: false,
  dockSide: 'auto',
  overlaySide: 'left',
  collapseMode: 'strip',
  gameSource: 'auto',
  emulatorSerial: '',
  adbAddress: '',
  hideCaptureBorder: false,
  multiInstance: false,
  hideFromTaskbar: false,
  focusCovenants: [],
  focusOperators: [],
  pinnedLineups: [],
  toggleHotkey: '',
  refreshKey: '',
  runAsAdmin: false,
  startupMode: 'sidebar',
  shareIncome: false,
  cloudSync: { enabled: false, since: null, pushedAt: null, prefsAt: null, deleted: [] },
  plazaNotices: false,
  operatorDefaults: {},
  control: { enabled: false, consent: 0, external: false, mode: 'dryRun', stopHotkey: 'Ctrl+Alt+Q', api: false },
}

let settings: Settings = { ...clone(defaultSettings), ...read<Partial<Settings>>('settings', {}) }
if (!settings.routes || !settings.overlayLayers || !settings.markerStyles) settings = clone(defaultSettings)

// ── 图鉴辅助 ────────────────────────────────────────────────────────────────
const hasCov = (o: Catalog['operators'][number], id: string) => o.core.includes(id) || o.extra.includes(id)
const opByName = new Map(catalog.operators.map((o) => [o.name, o]))
const covenantById = new Map(catalog.covenants.map((c) => [c.id, c]))

// ── 示例阵容（首次启动写入，可自由删除）──────────────────────────────────────
function buildLineup(id: string, name: string, goals: CovenantGoal[], note?: string): Lineup {
  const members = [...catalog.operators]
    .filter((o) => !o.obtain && !o.diy && goals.some((g) => hasCov(o, g.id)))
    .sort((a, b) => goals.filter((g) => hasCov(b, g.id)).length - goals.filter((g) => hasCov(a, g.id)).length || b.tier - a.tier)
    .slice(0, 12)
    .map((o, i) => ({ name: o.name, ...(i < 2 && { key: true }) }))
  return { id, name, goals, members, equipment: [], strategyId: null, source: 'user', note, updatedAt: now() }
}

function seedLineups(): Lineup[] {
  const list = [
    buildLineup('sample-siracusa', '示例 · 叙拉古 · 家族', [{ id: 'siracusa', level: 2 }, { id: 'stead', level: 1 }]),
    buildLineup('sample-yan', '示例 · 炎 · 元素', [{ id: 'yan', level: 2 }]),
    buildLineup('sample-lethania', '示例 · 莱塔尼亚 · 叠层', [{ id: 'lethania', level: 1 }, { id: 'visi', level: 1 }]),
    buildLineup('sample-sargon', '示例 · 萨尔贡 · 流沙', [{ id: 'sargon', level: 1 }], '后期补伊比利亚'),
  ]
  const first = list[0]
  first.description = '示例阵容（可在「我的阵容」里删除或改成自己的）。\n前期先凑叙拉古 2 人，见到家族盟约的干员优先拿，金币够就升人口。\n成型后主 C 站中间，两边放阻挡，首领回合留一个减速。'
  const eqs = catalog.equipment.filter((e) => e.tier >= 4).slice(0, 2).map((e) => e.name)
  first.equipment = eqs
  if (catalog.strategies[0]) first.strategyId = catalog.strategies[0].id
  const heavy = catalog.equipment.find((e) => e.name === '维式重锤')
  const heart = catalog.equipment.find((e) => e.name === '虹彩活血饮料')
  const beak = catalog.equipment.find((e) => e.name === '汲取者之喙')
  if (heavy && heart && beak) {
    first.members[0].equipment = [
      { name: heavy.name, priority: true },
      { name: heart.name, priority: true },
      { name: beak.name, priority: false },
    ]
  }
  const low = catalog.operators.filter((o) => !o.obtain && !o.diy && o.tier <= 2 && (hasCov(o, 'siracusa') || hasCov(o, 'stead')))
  first.stages = [
    { name: '', fromRound: 1, toRound: 3, goals: [{ id: 'siracusa', level: 1 }], members: low.slice(0, 5).map((o) => ({ name: o.name })), equipment: [] },
    { name: '过渡', fromRound: 4, toRound: 8, goals: [{ id: 'siracusa', level: 1 }, { id: 'stead', level: 1 }], members: [...low.slice(3, 7), ...first.members.slice(2, 5)].map((m) => ({ name: m.name })), equipment: [] },
  ]
  return list
}

const firstRunBase = localStorage.getItem(PREFIX + 'lineups') == null
let lineups: Lineup[] = read<Lineup[]>('lineups', firstRunBase ? seedLineups() : [])
if (firstRunBase) write('lineups', lineups)

const defaultSession = (): Session => ({
  targetLineupId: firstRunBase ? (lineups[0]?.id ?? null) : null,
  owned: [],
  tracked: firstRunBase ? [...(lineups[0]?.members.slice(1).map((m) => m.name) ?? []), ...(lineups[1]?.members.slice(0, 1).map((m) => m.name) ?? [])] : [],
  trackedEquipment: firstRunBase ? [...new Set([...(lineups[0]?.equipment ?? []), ...(catalog.equipment.find((e) => e.tier === 3)?.name ? [catalog.equipment.find((e) => e.tier === 3)!.name] : [])])] : [],
  stage: null,
})
let session: Session = read<Session>('session', { ...defaultSession(), owned: [] })
if (firstRunBase) write('session', session)

let tips: MyTip[] = read<MyTip[]>('tips', [])
let history: MatchRecord[] = read<MatchRecord[]>('history', [])
let rosterData: Roster = read<Roster>('roster', { readAt: null, operators: [], customSquad: [] })
let matchStartedAt = read<string>('matchStartedAt', now())

// ── 本局：手动录入。开局所有盟约都在（未灰），由用户点「修正」标灰。 ──────────────
function freshMatch(): MatchInfo {
  return {
    ...emptyMatch(),
    source: 'none',
    matchKey: newId(),
    covenants: catalog.covenants.map((c) => ({ id: c.id, incomplete: false })),
    bansScanned: true,
  }
}
const initialMatch = (): MatchInfo => {
  const m = freshMatch()
  m.source = 'manual'
  return m
}
let match: MatchInfo = { ...initialMatch(), ...read<Partial<MatchInfo>>('match', {}) }
if (firstRunBase) write('match', match)

const manualBanOverrides = new Map<string, boolean>(read<[string, boolean][]>('manualBans', []))
const saveManualBans = () => write('manualBans', [...manualBanOverrides.entries()])

function recomputeBans(): MatchInfo {
  const incompleteIds = new Set(match.covenants.filter((c) => c.incomplete).map((c) => c.id))
  const bannedCoreNames = new Set(catalog.covenants.filter((c) => c.kind === 'core' && incompleteIds.has(c.id)).map((c) => c.name))
  const bannedExtraNames = new Set(catalog.covenants.filter((c) => c.kind === 'extra' && incompleteIds.has(c.id)).map((c) => c.name))
  const banned = new Set<string>()
  for (const op of catalog.operators) {
    if (op.obtain) continue
    const coreNames = op.core.map((id) => covenantById.get(id)?.name).filter((n): n is string => !!n)
    const extraNames = op.extra.map((id) => covenantById.get(id)?.name).filter((n): n is string => !!n)
    const hit = coreNames.length > 0
      ? coreNames.every((n) => bannedCoreNames.has(n))
      : extraNames.length > 0 && extraNames.every((n) => bannedExtraNames.has(n))
    if (hit) banned.add(op.name)
  }
  for (const [name, value] of manualBanOverrides) {
    if (value) banned.add(name)
    else banned.delete(name)
  }
  match = { ...match, bannedOperators: [...banned], banGroups: [], source: 'manual' }
  return match
}

function saveMatch() {
  write('match', match)
  emit('match', clone(match))
}

// 应用重启后没有当前捕获会话：持久化的实时状态只能作为“最后可信值”，必须标过期；
// matchKey 不匹配的旧对局状态直接丢弃，不能污染当前对局。
if (match.liveRecognition) {
  if (match.liveRecognition.version !== LIVE_MATCH_VERSION || match.liveRecognition.matchId !== match.matchKey) {
    match = { ...match, liveRecognition: null }
  } else {
    markUnavailable(match.liveRecognition, Date.now(), 'app_restarted')
    match.liveRecognition.lastObservationFrameNumber = null
  }
  saveMatch()
}

const currentTargetLineup = (): Lineup | null => (session.targetLineupId ? (lineups.find((l) => l.id === session.targetLineupId) ?? null) : null)

function recordCurrentMatch() {
  const m = match
  const meaningful = m.covenants.some((c) => c.incomplete) || m.bannedOperators.length > 0 || !!m.strategyId || !!m.bossId
  if (!meaningful) return
  const lineup = currentTargetLineup()
  history.unshift({
    id: `h-${newId()}`,
    time: matchStartedAt,
    local: {
      mode: m.mode,
      solo: m.solo,
      strategyId: m.strategyId,
      covenants: clone(m.covenants),
      bannedOperators: [...m.bannedOperators],
      bossId: m.bossId,
      lineup: lineup ? clone(lineup) : null,
      rounds: [],
      lastRound: null,
      lastSeenAt: now(),
    },
    skland: null,
  })
  history = history.slice(0, 300)
  write('history', history)
}

// ── 备份（沿用桌面版 BackupDocument 结构）────────────────────────────────────
const BACKUP_FORMAT = 'stronghold-assistant-backup'
interface BackupDocument {
  format: string
  version: number
  appVersion: string
  exportedAt: string
  settings: Settings
  lineups: Lineup[]
  history: MatchRecord[]
  deletedSklandIds: string[]
  tips: MyTip[]
}
const pendingBackups = new Map<string, BackupDocument>()

function sanitizeSettings(s: Settings): Settings {
  return { ...s, mirrorChyanCdk: '', githubToken: '', githubTokenExpiresAt: '', updateProxy: '', cloudSync: { enabled: false, since: null, pushedAt: null, prefsAt: null, deleted: [] } }
}

async function saveTextFile(name: string, text: string, mime = 'application/json'): Promise<string | null> {
  if (native && typeof native.saveTextFile === 'function') return bridgeCall<string | null>('saveTextFile', name, text, mime)
  try {
    const blob = new Blob([text], { type: mime })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    return name
  } catch {
    return null
  }
}

async function openTextFile(): Promise<string | null> {
  if (native && typeof native.openTextFile === 'function') return bridgeCall<string | null>('openTextFile')
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json,text/plain'
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return resolve(null)
      file.text().then(resolve, () => resolve(null))
    }
    input.click()
  })
}

function overlayUnsupported(): OverlayStatus {
  return {
    supported: false,
    canDrawOverlays: false,
    enabled: false,
    running: false,
    snapshotAvailable: false,
    message: '当前宿主未实现 Android 原生悬浮窗。',
  }
}

async function overlayBridgeStatus(method: 'overlayStatus' | 'overlayEnable' | 'overlayDisable'): Promise<OverlayStatus> {
  if (!native || typeof native[method] !== 'function') return overlayUnsupported()
  const raw = await bridgeCall<string>(method)
  try {
    return { ...overlayUnsupported(), ...(JSON.parse(raw) as Partial<OverlayStatus>) }
  } catch {
    return { ...overlayUnsupported(), message: '悬浮窗宿主返回了无法解析的状态。' }
  }
}

function screenCaptureUnsupported(): ScreenCaptureStatus {
  return {
    supported: false,
    state: 'idle',
    active: false,
    capturing: false,
    paused: false,
    awaitingConsent: false,
    width: null,
    height: null,
    rotation: 0,
    frameNumber: 0,
    targetFps: 1,
    actualFps: 0,
    sessionId: null,
    lastFrameAt: null,
    lastError: null,
    reason: null,
    contentVisible: false,
    hasLatestFrame: false,
    resources: { mediaProjection: false, virtualDisplay: false, imageReader: false, surface: false },
    appSharing: false,
    message: '当前宿主未实现 Android 实时屏幕捕获。',
  }
}

async function screenCaptureBridgeStatus(
  method: 'screenCaptureStatus' | 'screenCaptureStart' | 'screenCapturePause' | 'screenCaptureResume' | 'screenCaptureStop' | 'screenCaptureSetFps',
  ...args: unknown[]
): Promise<ScreenCaptureStatus> {
  if (!native || typeof native[method] !== 'function') return screenCaptureUnsupported()
  const raw = await bridgeCall<string>(method, ...args)
  try {
    return { ...screenCaptureUnsupported(), ...(JSON.parse(raw) as Partial<ScreenCaptureStatus>) }
  } catch {
    return { ...screenCaptureUnsupported(), message: '屏幕捕获宿主返回了无法解析的状态。' }
  }
}

async function latestCaptureFrame(): Promise<CapturedFrame | null> {
  if (!native || typeof native.screenCaptureLatestFrame !== 'function') return null
  const raw = await bridgeCall<string | null>('screenCaptureLatestFrame')
  if (raw == null) return null
  try {
    const frame = JSON.parse(raw) as CapturedFrame
    return frame && frame.image && frame.width > 0 && frame.height > 0 ? frame : null
  } catch {
    return null
  }
}

async function pickImageFile(): Promise<string | null> {
  if (native && typeof native.pickImage === 'function') return bridgeCall<string | null>('pickImage')
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/webp,image/*'
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return resolve(null)
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(file)
    }
    input.click()
  })
}

function backupSummary(b: BackupDocument): BackupSummary {
  return {
    appVersion: b.appVersion,
    exportedAt: b.exportedAt,
    lineups: b.lineups.length,
    focusCovenants: b.settings.focusCovenants?.length ?? 0,
    focusOperators: b.settings.focusOperators?.length ?? 0,
    tips: b.tips?.length ?? 0,
  }
}

const activeLineupIds = () => new Set(lineups.map((l) => l.id))

// ── Api 实现 ────────────────────────────────────────────────────────────────
export const standaloneApi: Api = {
  currentProfile: async () => null,
  listProfiles: async () => [],
  createProfile: async () => {
    throw new Error('安卓版使用单一配置，暂不支持多开。')
  },
  launchProfile: async () => {
    throw new Error('安卓版使用单一配置，暂不支持多开。')
  },

  catalog: async () => catalog,
  connection: async () => ({ state: 'searching' as const }),
  match: async () => clone(match),
  matchSource: async () => ({ mode: 'passive', status: 'waiting' }),
  selectMatchSource: async () => {
    throw new Error('安卓版不提供画面识别或旁路监听。')
  },
  onMatchSource: () => () => {},

  field: async () => null,
  setFieldOperator: async () => {
    throw new Error('安卓版暂不支持场上识别与手动摆盘。')
  },
  recognizeField: async () => {
    throw new Error('安卓版不提供画面识别。')
  },
  confirmField: async () => {
    throw new Error('安卓版不提供画面识别。')
  },
  collections: async () => [],
  exportCollection: async () => null,
  clearCollections: async () => {},
  board: async () => null,
  bossBoard: async (q) => {
    const map = bossBoards.boards[q.mapId]
    const level = map?.levels[bossBoards.levels[`${q.bossId}/${q.round}/${q.solo ? 's' : 'm'}`]]
    if (!map || !level) return null
    return {
      mapId: q.mapId,
      round: q.round,
      bossRound: true,
      solo: q.solo,
      // 首领路线视图只用 bossWalkable / cells / routes / bossSpots
      walkable: [],
      cells: map.cells,
      bossWalkable: map.bossWalkable,
      routes: level.routes,
      bossSpots: level.bossSpots,
      side: null,
    }
  },
  previewPlacement: async () => ({ outcome: null, assumptions: [], error: '当前宿主未接入战斗模拟器' }),
  placement: async () => null,

  rescan: async () => {
    throw new Error('安卓版不读游戏画面。请在「本局 → 修正」里手动勾选本局信息。')
  },
  setMatchStrategy: async (id) => {
    match = { ...match, strategyId: id, strategySource: id ? 'manual' : null, source: 'manual' }
    saveMatch()
    return clone(match)
  },
  setCovenantIncomplete: async (id, incomplete) => {
    if (!covenantById.has(id)) throw new Error('盟约不存在。')
    match = {
      ...match,
      covenants: match.covenants.some((c) => c.id === id)
        ? match.covenants.map((c) => (c.id === id ? { ...c, incomplete } : c))
        : [...match.covenants, { id, incomplete }],
      source: 'manual',
    }
    recomputeBans()
    saveMatch()
    return clone(match)
  },
  setOperatorBanned: async (name, banned) => {
    if (!opByName.has(name)) throw new Error('干员不存在。')
    manualBanOverrides.set(name, banned)
    saveManualBans()
    recomputeBans()
    saveMatch()
    return clone(match)
  },
  setRoundEnemy: async () => {
    throw new Error('安卓版暂不支持回合敌人录入（没有识别回合数据）。')
  },
  roundEnemyOptions: async () => null,
  setMatchBoss: async (id) => {
    match = { ...match, bossId: id && catalog.bosses.some((b) => b.id === id) ? id : null, source: 'manual' }
    saveMatch()
    return clone(match)
  },
  setMatchEnemyTypes: async (codes) => {
    const allowed = new Set(catalog.enemyTypes.map((t) => t.code))
    match = { ...match, enemyTypes: [...new Set(codes.filter((c) => allowed.has(c)))], source: 'manual' }
    saveMatch()
    return clone(match)
  },
  pickImage: pickImageFile,
  overlayStatus: () => overlayBridgeStatus('overlayStatus'),
  overlayEnable: () => overlayBridgeStatus('overlayEnable'),
  overlayDisable: () => overlayBridgeStatus('overlayDisable'),
  updateOverlaySnapshot: async (snapshot) => {
    // 单向的只读快照缓存；桥接不可用或宿主是浏览器时不报错，不改变 App 状态。
    if (!native || typeof native.overlayUpdate !== 'function') return
    try {
      native.overlayUpdate(JSON.stringify(snapshot))
    } catch {
      // 原生缓存失败不应影响界面里的本局数据。
    }
  },
  screenCaptureStatus: () => screenCaptureBridgeStatus('screenCaptureStatus'),
  screenCaptureStart: () => screenCaptureBridgeStatus('screenCaptureStart'),
  screenCapturePause: () => screenCaptureBridgeStatus('screenCapturePause'),
  screenCaptureResume: () => screenCaptureBridgeStatus('screenCaptureResume'),
  screenCaptureStop: () => screenCaptureBridgeStatus('screenCaptureStop'),
  screenCaptureSetFps: (fps) => screenCaptureBridgeStatus('screenCaptureSetFps', String(fps)),
  screenCaptureLatestFrame: latestCaptureFrame,
  applyShopReading: async (reading) => {
    const at = now()
    const e = reading.economy
    const previous = match.economy
    let economy = previous
    if (e.round != null && e.round >= 1 && e.money != null && e.money >= 0) {
      economy = {
        round: e.round,
        money: e.money,
        startMoney: e.money,
        // 这一版不自动读等级/升级费；识别结果或手动修正值优先，没有就沿用旧值。
        level: e.level ?? previous?.level ?? null,
        upgradeCost: e.upgradeCost ?? previous?.upgradeCost ?? null,
        readAt: at,
        next: null,
        extra: 0,
        incomes: [],
        rule: null,
        basis: 'none',
        estimated: false,
      }
    } else if (previous) {
      economy = {
        ...previous,
        level: e.level ?? previous.level,
        upgradeCost: e.upgradeCost ?? previous.upgradeCost,
        readAt: at,
      }
    }
    match = {
      ...match,
      source: 'manual',
      economy,
      shopReading: { ...clone(reading), at },
    }
    saveMatch()
    return clone(match)
  },
  applyLiveRecognition: async (state: LiveMatchState) => {
    if (!state || state.version !== LIVE_MATCH_VERSION) throw new Error('实时识别状态版本不兼容。')
    if (!match.matchKey || state.matchId !== match.matchKey) throw new Error('这是上一局的识别结果，已丢弃；不会写入当前对局。')
    const next = JSON.parse(JSON.stringify(state)) as LiveMatchState
    const economy = projectLiveEconomy(match.economy, next)
    match = { ...match, liveRecognition: next, economy }
    saveMatch()
    return clone(match)
  },
  resetMatch: async () => {
    recordCurrentMatch()
    match = initialMatch()
    manualBanOverrides.clear()
    saveManualBans()
    matchStartedAt = now()
    write('matchStartedAt', matchStartedAt)
    saveMatch()
    return clone(match)
  },

  lineups: async () => clone(lineups),
  saveLineup: async (l) => {
    const saved: Lineup = { ...clone(l), id: l.id || newId(), updatedAt: now() }
    const i = lineups.findIndex((x) => x.id === saved.id)
    if (i >= 0) lineups[i] = saved
    else lineups.unshift(saved)
    write('lineups', lineups)
    return clone(saved)
  },
  deleteLineup: async (id) => {
    lineups = lineups.filter((l) => l.id !== id)
    write('lineups', lineups)
    if (session.targetLineupId === id) {
      session = { ...session, targetLineupId: null }
      write('session', session)
    }
  },
  putLineups: async (put, removed) => {
    for (const l of put) {
      const i = lineups.findIndex((x) => x.id === l.id)
      if (i >= 0) lineups[i] = clone(l)
      else lineups.unshift(clone(l))
    }
    const rm = new Set(removed)
    lineups = lineups.filter((l) => !rm.has(l.id))
    write('lineups', lineups)
    if (session.targetLineupId && !activeLineupIds().has(session.targetLineupId)) {
      session = { ...session, targetLineupId: null }
      write('session', session)
    }
    return clone(lineups)
  },

  tips: async () => clone(tips).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  saveTip: async (t) => {
    const stamp = now()
    const saved: MyTip = { ...clone(t), id: t.id || newId(), createdAt: t.createdAt || stamp, updatedAt: stamp }
    const i = tips.findIndex((x) => x.id === saved.id)
    if (i >= 0) tips[i] = saved
    else tips.unshift(saved)
    write('tips', tips)
    return clone(saved)
  },
  putTips: async (put, removed) => {
    for (const t of put) {
      const i = tips.findIndex((x) => x.id === t.id)
      if (i >= 0) tips[i] = clone(t)
      else tips.unshift(clone(t))
    }
    const rm = new Set(removed)
    tips = tips.filter((t) => !rm.has(t.id))
    write('tips', tips)
    return clone(tips)
  },
  deleteTip: async (id) => {
    tips = tips.filter((t) => t.id !== id)
    write('tips', tips)
  },

  session: async () => clone(session),
  saveSession: async (s) => {
    session = clone(s)
    write('session', session)
  },

  settings: async () => clone(settings),
  saveSettings: async (s) => {
    settings = clone(s)
    // 安卓版没有的开关固定成安全值，避免旧 UI 入口打开后产生误导
    settings.autoCheckUpdate = false
    settings.shareIncome = false
    settings.control = { ...settings.control, enabled: false, external: false, api: false }
    write('settings', settings)
  },
  appInfo: async () => ({
    version: ANDROID_VERSION,
    dataDir: 'Android 应用私有存储（本机）',
    hotkeyFailed: false,
    workbench: false,
    elevated: false,
  }),

  checkUpdate: async (): Promise<UpdateStatus> => ({
    state: 'failed',
    message: '安卓移植版请在 GitHub Releases 手动下载新版本安装包。',
  }),
  validateGithubToken: async () => ({ valid: false, expiresAt: null, message: '安卓版不支持在线更新。' }),
  applyUpdate: async () => {
    throw new Error('安卓版请在 GitHub Releases 手动下载新版本安装包。')
  },
  downloadUpdate: async () => {
    throw new Error('安卓版不支持在线更新。')
  },
  openDataFolder: async () => {},
  emulatorInstances: async () => [],

  exportData: async () => {
    const backup: BackupDocument = {
      format: BACKUP_FORMAT,
      version: 1,
      appVersion: ANDROID_VERSION,
      exportedAt: now(),
      settings: sanitizeSettings(settings),
      lineups: clone(lineups),
      history: clone(history),
      deletedSklandIds: [],
      tips: clone(tips),
    }
    const date = new Date().toISOString().slice(0, 10)
    return saveTextFile(`高效雅雅-备份-${date}.json`, JSON.stringify(backup))
  },
  pickBackup: async () => {
    const text = await openTextFile()
    if (text == null) return null
    let backup: BackupDocument
    try {
      backup = JSON.parse(text) as BackupDocument
      if (!backup || backup.format !== BACKUP_FORMAT || backup.version !== 1 || !Array.isArray(backup.lineups) || !backup.settings) throw new Error('bad')
    } catch {
      throw new Error('这不是有效的备份文件，或者来自不兼容的版本。')
    }
    const token = newId()
    pendingBackups.set(token, backup)
    return { token, summary: backupSummary(backup) }
  },
  importData: async (token: string, mode: ImportMode) => {
    const backup = pendingBackups.get(token)
    if (!backup) throw new Error('请重新选择备份文件。')
    pendingBackups.delete(token)
    if (mode === 'replace') {
      lineups = clone(backup.lineups)
      tips = clone(backup.tips ?? [])
      settings = {
        ...clone(backup.settings),
        mirrorChyanCdk: settings.mirrorChyanCdk,
        githubToken: settings.githubToken,
        githubTokenExpiresAt: settings.githubTokenExpiresAt,
        updateProxy: settings.updateProxy,
        cloudSync: settings.cloudSync,
        control: settings.control,
      }
    } else {
      for (const l of backup.lineups) {
        const i = lineups.findIndex((x) => x.id === l.id)
        if (i >= 0) lineups[i] = clone(l)
        else lineups.unshift(clone(l))
      }
      for (const t of backup.tips ?? []) {
        const i = tips.findIndex((x) => x.id === t.id)
        if (i >= 0) tips[i] = clone(t)
        else tips.unshift(clone(t))
      }
      settings = {
        ...settings,
        focusCovenants: [...new Set([...settings.focusCovenants, ...(backup.settings.focusCovenants ?? [])])],
        focusOperators: [...new Set([...settings.focusOperators, ...(backup.settings.focusOperators ?? [])])],
        pinnedLineups: [...new Set([...settings.pinnedLineups, ...(backup.settings.pinnedLineups ?? [])])],
      }
    }
    const known = new Set(history.map((r) => r.id))
    for (const r of backup.history ?? []) if (r && r.id && !known.has(r.id)) history.push(clone(r))
    history.sort((a, b) => b.time.localeCompare(a.time))
    write('lineups', lineups)
    write('tips', tips)
    write('settings', settings)
    write('history', history)
    if (session.targetLineupId && !lineups.some((l) => l.id === session.targetLineupId)) {
      session = { ...session, targetLineupId: null }
      write('session', session)
    }
  },

  openUrl: async (url) => {
    if (native && typeof native.openUrl === 'function') native.openUrl(url)
    else window.open(url, '_blank', 'noopener')
  },
  listFonts: async () => [],
  copyText: async (text) => {
    if (native && typeof native.copyText === 'function') native.copyText(text)
    else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
  },

  plazaLogin: async () => {
    if (native && typeof native.plazaLogin === 'function') {
      const token = await bridgeCall<string | null>('plazaLogin')
      try {
        if (token) localStorage.setItem(PREFIX + 'plazaToken', token)
      } catch {}
      return token
    }
    throw new Error('安卓版暂不支持在应用内登录阵容广场；可以浏览和导入公开阵容。')
  },
  plazaToken: async () => {
    try {
      return localStorage.getItem(PREFIX + 'plazaToken')
    } catch {
      return null
    }
  },
  plazaLogout: async () => {
    try {
      localStorage.removeItem(PREFIX + 'plazaToken')
    } catch {}
  },

  sklandGuide: async () => {
    throw new Error('安卓版暂不支持森空岛。')
  },
  sklandGuides: async () => {
    throw new Error('安卓版暂不支持森空岛。')
  },
  sklandHistory: async () => {
    throw new Error('安卓版暂不支持森空岛。')
  },
  sklandAccount: async () => null,
  sklandLogout: async () => {},
  sklandLogin: async () => {
    throw new Error('安卓版暂不支持森空岛。')
  },

  setHotkey: async () => {
    throw new Error('安卓版没有桌面快捷键。')
  },
  setRunAsAdmin: async () => {
    throw new Error('安卓版没有管理员运行模式。')
  },
  exportDiagnostics: async () => null,
  addIncome: async () => {
    throw new Error('安卓版暂不支持回合资金录入。')
  },
  removeIncome: async () => {
    throw new Error('安卓版暂不支持回合资金录入。')
  },
  onHotkey: () => () => {},
  onFieldHotkey: () => () => {},

  history: async () => clone(history),
  deleteRecord: async (id) => {
    history = history.filter((r) => r.id !== id)
    write('history', history)
  },
  saveSklandRecords: async () => {
    throw new Error('安卓版暂不支持森空岛。')
  },
  resetShareId: async () => {},
  onUpdate: () => () => {},

  windowCommand: async () => {},
  resizeWindow: async () => {},
  logUiError: async (text) => console.error(text),
  onMaximized: () => () => {},
  collapseUp: async () => {},
  onWindow: () => () => {},

  onDeepLink: (cb) => {
    // MainActivity 收到 stronghold:// 链接时通过 window.__saDeepLink(url) 转进来
    ;(window as any).__saDeepLink = (url: unknown) => cb(String(url))
    return () => {
      if ((window as any).__saDeepLink) delete (window as any).__saDeepLink
    }
  },
  onMatch: listen('match'),
  onShopAdvice: () => () => {},
  onConnection: listen('connection'),
  onScan: () => () => {},
  onField: () => () => {},
  onBoard: () => () => {},
  onPlacement: () => () => {},

  roster: async () => clone(rosterData),
  startRosterScan: async () => {
    throw new Error('安卓版不提供读取我的干员：这需要画面识别和自动滑动。')
  },
  stopRosterScan: async () => {},
  setRosterOperator: async (name, patch) => {
    const i = rosterData.operators.findIndex((o) => o.name === name)
    const base = i >= 0 ? rosterData.operators[i] : { name, skin: null, skill: null, module: null, potential: null, readAt: now() }
    const next = { ...base, ...patch }
    if (i >= 0) rosterData.operators[i] = next
    else rosterData.operators.unshift(next)
    rosterData = { ...rosterData, readAt: now() }
    write('roster', rosterData)
    emit('roster', clone(rosterData))
    return clone(rosterData)
  },
  onRoster: listen('roster'),
  onRosterScan: () => () => {},

  runActions: async () => {
    throw new Error('安卓版不支持自动操作。')
  },
  runPlacement: async () => {
    throw new Error('安卓版不支持自动操作。')
  },
  confirmStep: async () => {},
  stopControl: async () => {},
  controlJob: async () => null,
  onControlJob: () => () => {},
  controlApi: async () => ({ address: null, profile: 'default' }),
}

// 让平台标记与宿主标记在运行时可见，便于排查
;(globalThis as any)[stateFlag] = { android: IS_ANDROID, version: ANDROID_VERSION }

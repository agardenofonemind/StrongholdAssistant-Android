// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
// 第三阶段 3A：Android 原生悬浮窗的数据契约。
// 这些类型只描述 App 根状态到原生悬浮窗的只读快照，不引入第二份局势状态。
// 快照由 JS 侧唯一写入，原生只负责缓存/显示和把切换目标动作回传给 JS。

export interface OverlayStatus {
  /** 当前宿主是否实现了原生悬浮窗（Windows/浏览器为 false） */
  supported: boolean
  /** 系统悬浮窗权限是否已授予 */
  canDrawOverlays: boolean
  /** 用户上次开启/关闭的持久化开关 */
  enabled: boolean
  /** 当前是否真的在运行悬浮窗服务 */
  running: boolean
  /** 原生是否已经有一份本机快照 */
  snapshotAvailable: boolean
  /** 助手 WebView 当前是否可接收 overlay 动作 */
  hostConnected?: boolean
  /** 这次调用是否打开了系统授权页（仅 overlayEnable 的即时返回可能有） */
  permissionRequested?: boolean
  message?: string
}

export interface OverlayTargetMember {
  name: string
  key: boolean
}

export interface OverlayTargetGroup {
  need: number
  members: string[]
}

export interface OverlayTargetInfo {
  id: string
  name: string
  /** 当前阶段名，例如“1～3 回合”或“成型阵容” */
  stage: string
  members: OverlayTargetMember[]
  groups: OverlayTargetGroup[]
  equipment: string[]
  /** 目标盟约与档位，例如“叙拉古 I” */
  goals: string[]
}

export interface OverlayTracked {
  name: string
  /** 是否是当前目标里的关键干员 */
  key: boolean
}

export interface OverlayEconomy {
  round: number | null
  money: number | null
  level: number | null
  upgradeCost: number | null
  next: number | null
  hasData: boolean
}

export interface OverlayBondSummary {
  name: string
  candidates: number
  need: number
  canStart: boolean
}

export interface OverlayRecommendation {
  ready: boolean
  partial: boolean
  fitCount: number
  topLineup: string | null
  topBond: OverlayBondSummary | null
  /** 已有推荐规划器给出的摘要；未就绪时固定为“等待本局信息” */
  summary: string
}

export interface OverlayTargetChoice {
  id: string
  name: string
}

export interface OverlayLive {
  available: boolean
  screenType: 'shop' | 'non_shop' | 'unknown'
  shopOpen: boolean | null
  round: number | null
  money: number | null
  shopRefreshPending: boolean
  shopAdviceEligible: boolean
  stale: boolean
  updatedAt: number | null
  frameNumber: number | null
  label: string
}

export interface OverlaySnapshot {
  v: 1
  updatedAt: number
  target: OverlayTargetInfo | null
  tracked: OverlayTracked[]
  trackedEquipment: string[]
  economy: OverlayEconomy
  recommendation: OverlayRecommendation
  /** 3C 实时识别状态摘要；不影响/不重算 3A 的推荐。 */
  live: OverlayLive
  targets: OverlayTargetChoice[]
  /** 有目标、经济、推荐或可选阵容中的任意一项时为 true；全空时原生显示等待 */
  hasData: boolean
}

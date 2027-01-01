// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
// 第三阶段 3A：把 App 根状态压缩成原生悬浮窗可读的只读快照。
// 这里不计算新的推荐：推荐摘要只取现有 matchLineups（availability + rankLineups）的结果。
import { allStages, stageLabel } from './stages.ts'
import type { Catalog, Economy, Lineup } from './api/types'
import type { OverlaySnapshot } from './overlayTypes'
import type { LiveMatchState } from './liveRecognition/types'

export interface OverlayPlanBond {
  c: { name: string }
  canStart: boolean
  ops: readonly unknown[]
  need: number
}

export interface OverlayPlan {
  ready: boolean
  partial: boolean
  bonds: readonly OverlayPlanBond[]
}

export interface OverlayRankedItem {
  l: Pick<Lineup, 'id' | 'name'>
  fit: boolean
}

export interface OverlaySnapshotInput {
  target: Lineup | null
  active: Lineup | null
  stageIndex: number
  trackedOps: readonly string[]
  trackedEquipment: readonly string[]
  economy: Economy | null
  round: number | null
  lineups: readonly Lineup[]
  plan: OverlayPlan
  ranked: readonly OverlayRankedItem[]
  catalog: Pick<Catalog, 'covenants'>
  liveRecognition?: LiveMatchState | null
  now?: number
}

/**
 * 由当前 App 状态生成悬浮窗快照。
 * 关键约束：没有就绪的 matchLineups 时绝不给推荐摘要里的“首选/推荐盟约”，只显示等待；目标、追踪、局势为空时也分别等待。
 */
export function buildOverlaySnapshot(input: OverlaySnapshotInput): OverlaySnapshot {
  const view = input.active ?? input.target
  let target: OverlaySnapshot['target'] = null
  if (input.target) {
    const stages = allStages(input.target)
    const stage = stages[Math.min(Math.max(input.stageIndex, 0), stages.length - 1)]
    target = {
      id: input.target.id,
      name: input.target.name,
      stage: stage.final ? stage.name.trim() || '成型阵容' : stageLabel(stage),
      members: (view?.members ?? []).map((m) => ({ name: m.name, key: !!m.key })),
      groups: (view?.groups ?? []).map((g) => ({ need: g.need, members: g.members.map((m) => m.name) })),
      equipment: [
        ...new Set([
          ...(view?.equipment ?? []),
          ...(view?.members ?? []).flatMap((m) => m.equipment?.map((e) => e.name) ?? []),
        ]),
      ],
      goals: (view?.goals ?? []).map((g) => {
        const c = input.catalog.covenants.find((x) => x.id === g.id)
        return c ? `${c.name} ${g.level === 2 ? 'II' : 'I'}` : String(g.id)
      }),
    }
  }

  const tracked = input.trackedOps.map((name) => ({
    name,
    key: !!view?.members.some((m) => m.name === name && m.key),
  }))
  const trackedEquipment = [...new Set(input.trackedEquipment)]

  const e = input.economy
  const round = input.round ?? e?.round ?? null
  const economy: OverlaySnapshot['economy'] = {
    round,
    money: e?.money ?? null,
    level: e?.level ?? null,
    upgradeCost: e?.upgradeCost ?? null,
    next: e?.next ?? null,
    hasData: e != null || round != null,
  }

  const ready = input.plan.ready
  const fits = ready ? input.ranked.filter((x) => x.fit) : []
  const topLineup = fits[0]?.l.name ?? null
  const topBondRaw = ready ? input.plan.bonds.find((b) => b.canStart) ?? null : null
  let summary = '等待本局信息'
  if (ready) {
    if (fits.length) summary = `本局适配 ${fits.length} 套${topLineup ? ` · 首选 ${topLineup}` : ''}`
    else if (topBondRaw) summary = `推荐 ${topBondRaw.c.name} · 候选 ${topBondRaw.ops.length} 人`
    else summary = '暂无可用推荐'
  }
  const recommendation: OverlaySnapshot['recommendation'] = {
    ready,
    partial: input.plan.partial,
    fitCount: fits.length,
    topLineup,
    topBond: topBondRaw
      ? { name: topBondRaw.c.name, candidates: topBondRaw.ops.length, need: topBondRaw.need, canStart: topBondRaw.canStart }
      : null,
    summary,
  }

  const liveState = input.liveRecognition ?? null
  let liveLabel = '实时识别未开启'
  const liveStale = !!liveState && (
    liveState.shopRefreshPending
    || liveState.shopOpen.stale
    || liveState.round.stale
    || liveState.money.stale
    || liveState.screenType !== 'shop'
  )
  if (liveState) {
    if (liveState.shopRefreshPending) liveLabel = '商店刷新中 · 暂停使用上一轮商店建议'
    else if (liveState.screenType === 'non_shop') liveLabel = '当前不是商店画面 · 最后状态已过期'
    else if (liveState.screenType === 'unknown') liveLabel = '画面无法确认 · 最后状态保留并标过期'
    else if (liveState.shopAdviceEligible) liveLabel = '商店画面已确认'
    else if (liveStale) liveLabel = '商店画面已识别 · 部分字段过期'
    else liveLabel = '商店画面已识别'
  }
  const live = {
    available: !!liveState,
    screenType: liveState?.screenType ?? 'unknown',
    shopOpen: liveState?.shopOpen.status === 'confirmed_present' || liveState?.shopOpen.status === 'manual'
      ? !!liveState.shopOpen.value : null,
    round: liveState?.round.value ?? null,
    money: liveState?.money.value ?? null,
    shopRefreshPending: liveState?.shopRefreshPending ?? false,
    shopAdviceEligible: liveState?.shopAdviceEligible ?? false,
    stale: liveStale,
    updatedAt: liveState?.updatedAt ?? null,
    frameNumber: liveState?.frameNumber ?? null,
    label: liveLabel,
  }
  const targets = input.lineups.map((l) => ({ id: l.id, name: l.name }))
  const hasData = !!(target || targets.length || tracked.length || trackedEquipment.length || economy.hasData || ready || live.available)
  return {
    v: 1,
    updatedAt: input.now ?? Date.now(),
    target,
    tracked,
    trackedEquipment,
    economy,
    recommendation,
    live,
    targets,
    hasData,
  }
}

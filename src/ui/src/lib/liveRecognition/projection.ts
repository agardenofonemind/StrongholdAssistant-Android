// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3C); see PORTING.md.
// 将 LiveMatchState 中已确认/手动的回合金币投影到已有 Economy；不触碰推荐算法。
import type { Economy } from '../api/types'
import type { LiveField, LiveMatchState } from './types'

function usable<T>(field: LiveField<T>) {
  return field.status === 'manual' || (field.status === 'confirmed_present' && !field.stale && !field.candidate)
}

/** 只有当前已确认或手动的回合/资金才写入 Economy；过期/候选值不写成新局势。 */
export function projectLiveEconomy(previous: Economy | null, state: LiveMatchState): Economy | null {
  // 显式解除不能回填旧手动值。普通断帧继续沿用原有过期策略。
  if (state.round.reason === 'manual_cleared' || state.money.reason === 'manual_cleared') return null
  if (previous && state.level.reason === 'manual_cleared') previous = { ...previous, level: null }
  if (previous && state.upgradeCost.reason === 'manual_cleared') previous = { ...previous, upgradeCost: null }
  const roundUsable = usable(state.round) && state.round.value !== null
  const moneyUsable = usable(state.money) && state.money.value !== null
  if (!roundUsable || !moneyUsable) return previous
  const round = state.round!.value as number
  const money = state.money!.value as number
  if (!Number.isFinite(round) || round < 1 || round > 20 || !Number.isFinite(money) || money < 0 || money > 999) return previous
  const level = state.level.status === 'manual' ? (state.level.value as number | null) : previous?.level ?? null
  const upgradeCost = state.upgradeCost.status === 'manual' ? (state.upgradeCost.value as number | null) : previous?.upgradeCost ?? null
  const readAtMs = Math.max(state.round.provenance.timestamp, state.money.provenance.timestamp)
  return {
    round,
    money,
    // 同一回合保留首次读到资金；换回合重新开始。
    startMoney: previous && previous.round === round ? previous.startMoney ?? money : money,
    level,
    upgradeCost,
    readAt: new Date(readAtMs || state.updatedAt).toISOString(),
    next: previous?.next ?? null,
    extra: previous?.extra ?? 0,
    incomes: previous?.incomes ? [...previous.incomes] : [],
    rule: previous?.rule ?? null,
    basis: previous?.basis ?? 'none',
    estimated: previous?.estimated ?? false,
  }
}

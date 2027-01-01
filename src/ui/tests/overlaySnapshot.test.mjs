// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildOverlaySnapshot } from '../src/lib/overlaySnapshot.ts'
import { createLiveMatchState, manualOverride } from '../src/lib/liveRecognition/state.ts'

const catalog = {
  covenants: [
    { id: 'siracusa', name: '叙拉古' },
    { id: 'yan', name: '炎' },
  ],
}

function target() {
  return {
    id: 'l1',
    name: '目标阵容 A',
    goals: [{ id: 'yan', level: 1 }],
    members: [
      { name: '迷迭香', key: true, equipment: [{ name: '控制中枢', priority: true }] },
      { name: '调香师' },
    ],
    groups: [{ need: 1, members: [{ name: '琴柳' }, { name: '桃金娘' }] }],
    equipment: ['银灰的剑'],
    stages: [
      {
        name: '早期',
        fromRound: 1,
        toRound: 3,
        goals: [{ id: 'siracusa', level: 1 }],
        members: [{ name: '迷迭香', key: true }],
        equipment: [],
      },
    ],
    strategyId: null,
    source: 'user',
  }
}

function base(overrides = {}) {
  return {
    target: null,
    active: null,
    stageIndex: 0,
    trackedOps: [],
    trackedEquipment: [],
    economy: null,
    round: null,
    lineups: [],
    plan: { ready: false, partial: true, bonds: [] },
    ranked: [],
    catalog,
    now: 1234,
    ...overrides,
  }
}

test('没有本局数据时只生成等待状态，不虚构目标或推荐', () => {
  const s = buildOverlaySnapshot(base())
  assert.equal(s.v, 1)
  assert.equal(s.updatedAt, 1234)
  assert.equal(s.target, null)
  assert.deepEqual(s.targets, [])
  assert.equal(s.economy.hasData, false)
  assert.equal(s.recommendation.ready, false)
  assert.equal(s.recommendation.topLineup ?? null, null)
  assert.equal(s.recommendation.topBond ?? null, null)
  assert.equal(s.recommendation.summary, '等待本局信息')
  assert.equal(s.hasData, false)
})

test('目标阶段、关键干员、一组、装备和盟约全部来自当前 App 状态', () => {
  const t = target()
  const active = {
    ...t,
    members: [
      { name: '迷迭香', key: true, equipment: [{ name: '控制中枢', priority: true }] },
      { name: '调香师' },
    ],
    goals: [{ id: 'siracusa', level: 1 }],
    equipment: ['银灰的剑'],
  }
  const s = buildOverlaySnapshot(base({
    target: t,
    active,
    stageIndex: 0,
    trackedOps: ['迷迭香', '调香师', '单独追踪'],
    trackedEquipment: ['控制中枢', '控制中枢', '额外装备'],
  }))
  assert.equal(s.target.name, '目标阵容 A')
  assert.equal(s.target.stage, '早期')
  assert.deepEqual(s.target.members, [
    { name: '迷迭香', key: true },
    { name: '调香师', key: false },
  ])
  assert.deepEqual(s.target.groups, [{ need: 1, members: ['琴柳', '桃金娘'] }])
  assert.ok(s.target.equipment.includes('控制中枢'))
  assert.ok(s.target.equipment.includes('银灰的剑'))
  assert.deepEqual(s.target.goals, ['叙拉古 I'])
  assert.deepEqual(s.tracked, [
    { name: '迷迭香', key: true },
    { name: '调香师', key: false },
    { name: '单独追踪', key: false },
  ])
  assert.deepEqual(s.trackedEquipment, ['控制中枢', '额外装备'])
  assert.equal(s.hasData, true)
})

test('阶段下标越界时分别回落到首阶段和成型阵容，不产生负下标', () => {
  const final = buildOverlaySnapshot(base({ target: target(), active: target(), stageIndex: 99 }))
  assert.equal(final.target.stage, '成型阵容')
  const first = buildOverlaySnapshot(base({ target: target(), active: target(), stageIndex: -5 }))
  assert.equal(first.target.stage, '早期')
})

test('推荐摘要直接取已有 rankLineups/availability 结果，不另写推荐算法', () => {
  const { ranked, plan } = {
    plan: {
      ready: true,
      partial: false,
      bonds: [
        { c: { name: '炎' }, canStart: false, ops: [{}, {}], need: 1 },
        { c: { name: '叙拉古' }, canStart: true, ops: [{}, {}, {}], need: 2 },
      ],
    },
    ranked: [
      { l: { id: 'l1', name: '目标阵容 A' }, fit: true },
      { l: { id: 'l2', name: '目标阵容 B' }, fit: true },
      { l: { id: 'l3', name: '目标阵容 C' }, fit: false },
    ],
  }
  const s = buildOverlaySnapshot(base({
    plan,
    ranked,
    lineups: [{ id: 'l1', name: '目标阵容 A' }, { id: 'l2', name: '目标阵容 B' }],
  }))
  assert.equal(s.recommendation.ready, true)
  assert.equal(s.recommendation.partial, false)
  assert.equal(s.recommendation.fitCount, 2)
  assert.equal(s.recommendation.topLineup, '目标阵容 A')
  assert.deepEqual(s.recommendation.topBond, { name: '叙拉古', candidates: 3, need: 2, canStart: true })
  assert.equal(s.recommendation.summary, '本局适配 2 套 · 首选 目标阵容 A')
  assert.deepEqual(s.targets, [
    { id: 'l1', name: '目标阵容 A' },
    { id: 'l2', name: '目标阵容 B' },
  ])
  assert.equal(s.hasData, true)
})

test('没有适配阵容时只给已有盟约候选摘要；无候选就明确写暂无推荐', () => {
  const withBond = buildOverlaySnapshot(base({
    plan: { ready: true, partial: true, bonds: [{ c: { name: '炎' }, canStart: true, ops: [{}, {}], need: 1 }] },
    ranked: [{ l: { id: 'l1', name: 'A' }, fit: false }],
  }))
  assert.equal(withBond.recommendation.fitCount, 0)
  assert.equal(withBond.recommendation.topLineup ?? null, null)
  assert.equal(withBond.recommendation.summary, '推荐 炎 · 候选 2 人')
  assert.equal(withBond.hasData, true)

  const empty = buildOverlaySnapshot(base({
    plan: { ready: true, partial: false, bonds: [] },
    ranked: [],
  }))
  assert.equal(empty.recommendation.summary, '暂无可用推荐')
  assert.equal(empty.recommendation.topLineup ?? null, null)
})

test('推荐未就绪时即使排名数据有 fit 也不能泄漏成推荐', () => {
  const s = buildOverlaySnapshot(base({
    target: target(),
    active: target(),
    plan: { ready: false, partial: true, bonds: [{ c: { name: '炎' }, canStart: true, ops: [{}], need: 1 }] },
    ranked: [{ l: { id: 'l1', name: '目标阵容 A' }, fit: true }],
  }))
  assert.equal(s.recommendation.ready, false)
  assert.equal(s.recommendation.topLineup ?? null, null)
  assert.equal(s.recommendation.topBond ?? null, null)
  assert.equal(s.recommendation.fitCount, 0)
  assert.equal(s.recommendation.summary, '等待本局信息')
})

test('局势字段缺项不填零或猜测，只有存在的字段才输出', () => {
  const s = buildOverlaySnapshot(base({
    economy: { round: 4, money: 7, level: null, upgradeCost: null, next: null },
    round: 4,
  }))
  assert.deepEqual(s.economy, {
    round: 4,
    money: 7,
    level: null,
    upgradeCost: null,
    next: null,
    hasData: true,
  })
})

test('实时识别摘要：只投影 LiveMatchState，刷新中不宣称商店建议可用', () => {
  const live = createLiveMatchState('m1', 1000)
  assert.equal(manualOverride(live, 'round', 2, 2000), true)
  assert.equal(manualOverride(live, 'money', 6, 2000), true)
  live.screenType = 'shop'
  live.shopRefreshPending = true
  live.shopAdviceEligible = false
  const s = buildOverlaySnapshot(base({ liveRecognition: live }))
  assert.equal(s.live.available, true)
  assert.equal(s.live.round, 2)
  assert.equal(s.live.money, 6)
  assert.equal(s.live.shopRefreshPending, true)
  assert.equal(s.live.shopAdviceEligible, false)
  assert.equal(s.live.stale, true)
  assert.match(s.live.label, /商店刷新中/)
  assert.equal(s.hasData, true)
})

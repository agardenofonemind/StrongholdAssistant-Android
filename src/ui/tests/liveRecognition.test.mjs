// SPDX-License-Identifier: GPL-3.0-only
// 第三阶段 3C：识别流水线/状态一致性的逻辑测试。帧、签名和 OCR 结果都是合成样本；
// 真实截图字段表现另见 liveClassification.test.mjs 与 docs/PHASE3C。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  beginNewLiveMatch,
  clearManualOverride,
  createLiveMatchState,
  manualOverride,
  observeLiveObservation,
} from '../src/lib/liveRecognition/state.ts'
import { LiveRecognitionPipeline } from '../src/lib/liveRecognition/pipeline.ts'
import { projectLiveEconomy } from '../src/lib/liveRecognition/projection.ts'

const MATCH = 'match-1'
const SESSION = 'session-1'
const SIG_A = new Uint8Array(128 * 72).fill(100)
const SIG_B = new Uint8Array(128 * 72).fill(10)
const CONFIG = { revalidateIntervalMs: 60_000 }

function frame(n, extra = {}) {
  return {
    source: 'live',
    image: 'data:image/jpeg;base64,AA==',
    width: 1920,
    height: 1080,
    timestamp: 1000 + n * 1000,
    frameNumber: n,
    rotation: 0,
    sessionId: SESSION,
    ...extra,
  }
}

function cards() {
  return [
    { slot: 2, name: '褐果', kind: 'operator', price: 2, nameConfidence: 0.95, priceConfidence: 0.9, confidence: 0.95, lowConfidence: false, priceFromCatalog: false, cardPresent: true },
    { slot: 3, name: '烈夏', kind: 'operator', price: 2, nameConfidence: 0.95, priceConfidence: 0.9, confidence: 0.95, lowConfidence: false, priceFromCatalog: false, cardPresent: true },
    { slot: 4, name: '拜松', kind: 'operator', price: 2, nameConfidence: 0.95, priceConfidence: 0.9, confidence: 0.95, lowConfidence: false, priceFromCatalog: false, cardPresent: true },
    { slot: 5, name: '盟约之币', kind: 'equipment', price: 1, nameConfidence: 0.95, priceConfidence: 0.9, confidence: 0.95, lowConfidence: false, priceFromCatalog: false, cardPresent: true },
  ]
}

function observation(f, extra = {}) {
  return {
    frameNumber: f.frameNumber,
    sessionId: f.sessionId ?? null,
    timestamp: f.timestamp,
    shopOpen: true,
    theme: 'closure',
    cards: cards(),
    round: 1,
    money: 4,
    roundConfidence: 0.95,
    moneyConfidence: 0.95,
    warnings: [],
    engine: 'fake-live-ocr',
    ...extra,
  }
}

function inspection(extra = {}) {
  return {
    kind: 'shop_candidate',
    theme: 'closure',
    content: { x: 0, y: 0, width: 1, height: 1 },
    signature: SIG_A,
    presentSlots: [2, 3, 4, 5],
    evidence: ['主题色:closure', '卡位:4'],
    ...extra,
  }
}

function engineFor({ inspect = () => inspection(), recognize = (f) => observation(f), counters = { inspect: 0, recognize: 0 } } = {}) {
  return {
    counters,
    async inspect(f) { counters.inspect++; return inspect(f) },
    async recognize(f, i) { counters.recognize++; return recognize(f, i) },
  }
}

function makePipeline(engine = engineFor(), extra = {}) {
  return new LiveRecognitionPipeline({ matchId: MATCH, engine, config: CONFIG, now: () => 5000, ...extra })
}

async function feed(pipeline, n) {
  return pipeline.processFrame(frame(n))
}

async function confirm(pipeline, start = 1) {
  for (let i = 0; i < 3; i++) await pipeline.processFrame(frame(start + i))
  return pipeline.state
}

test('正常连续帧：两次/三次确认后才落库，字段带来源/时间/置信度/对局/帧号', async () => {
  const engine = engineFor()
  const pipeline = makePipeline(engine)
  const a = await feed(pipeline, 1)
  assert.equal(a.status, 'recognized')
  assert.equal(pipeline.state.shopOpen.status, 'unknown')
  const b = await feed(pipeline, 2)
  assert.equal(b.status, 'recognized')
  assert.equal(pipeline.state.cards[2].name.status, 'confirmed_present')
  assert.equal(pipeline.state.round.status, 'unknown')
  const c = await feed(pipeline, 3)
  assert.equal(c.status, 'recognized')
  const state = pipeline.state
  assert.equal(state.shopOpen.status, 'confirmed_present')
  assert.equal(state.round.status, 'confirmed_present')
  assert.equal(state.money.status, 'confirmed_present')
  for (const card of state.cards.slice(2, 6)) {
    assert.equal(card.name.status, 'confirmed_present')
    assert.equal(card.price.status, 'confirmed_present')
    assert.equal(card.name.provenance.source, 'recognizer')
    assert.equal(card.name.provenance.matchId, MATCH)
    assert.equal(card.name.provenance.frameNumber, 3)
    assert.equal(card.name.provenance.confidence, 0.95)
    assert.equal(card.name.stale, false)
  }
  assert.equal(engine.counters.recognize, 3)
  assert.equal(state.shopAdviceEligible, true)
})

test('重复帧：同帧号不重新 OCR，不重复累计稳定性', async () => {
  const engine = engineFor()
  const pipeline = makePipeline(engine)
  await feed(pipeline, 1)
  const again = await feed(pipeline, 1)
  assert.equal(again.status, 'duplicate')
  assert.equal(engine.counters.recognize, 1)
  assert.equal(pipeline.state.shopOpen.status, 'unknown')
})

test('乱序帧：较旧帧号被丢弃；状态层也拒绝旧帧覆盖新数据', async () => {
  const engine = engineFor()
  const pipeline = makePipeline(engine)
  await feed(pipeline, 2)
  const old = await feed(pipeline, 1)
  assert.equal(old.status, 'duplicate')
  assert.equal(engine.counters.recognize, 1)
  assert.equal(pipeline.state.frameNumber, 2)

  const state = await confirm(makePipeline(engineFor()), 1)
  const before = state.money.value
  const stale = observeLiveObservation(state, observation(frame(2), { money: 99 }), frame(2), CONFIG)
  assert.equal(stale.accepted, false)
  assert.equal(state.money.value, before)
  assert.equal(state.money.status, 'confirmed_present')
})

test('低置信度：不确认、显示候选；没有变化时不每帧 OCR', async () => {
  const engine = engineFor({
    recognize: (f) => observation(f, {
      cards: cards().map((c) => (c.slot === 2 ? { ...c, nameConfidence: 0.5, lowConfidence: true } : c)),
    }),
  })
  const pipeline = makePipeline(engine)
  await feed(pipeline, 1)
  await feed(pipeline, 2)
  await feed(pipeline, 3)
  const state = pipeline.state
  assert.equal(state.cards[2].name.status, 'unknown')
  assert.equal(state.cards[2].name.stale, true)
  assert.equal(state.cards[2].name.candidate?.lowConfidence, true)
  assert.equal(state.cards[2].name.candidate?.confidence, 0.5)
  const before = engine.counters.recognize
  await feed(pipeline, 4)
  await feed(pipeline, 5)
  assert.equal(engine.counters.recognize, before, '低置信度静态画面不应每帧重跑完整识别')
})

test('部分识别失败：缺失字段保留最后可信值并标过期，不变成“确认不存在”', async () => {
  const engine = engineFor({
    inspect: () => inspection({ signature: SIG_B }),
    recognize: (f, i) => observation(f, {
      cards: cards().filter((c) => c.slot !== 3),
      money: null,
      round: null,
      moneyConfidence: 0,
      roundConfidence: 0,
    }),
  })
  const pipeline = makePipeline(engine)
  // 先确认完整的一帧。
  const full = engineFor()
  pipeline.setEngine(full)
  await confirm(pipeline)
  const before = {
    money: pipeline.state.money.value,
    round: pipeline.state.round.value,
    card3: pipeline.state.cards[3].name.value,
  }
  // 新画面 + 部分字段缺失。
  pipeline.setEngine(engine)
  const beforeCount = engine.counters.recognize
  await pipeline.processFrame(frame(4, { timestamp: 9000 }))
  assert.ok(engine.counters.recognize > beforeCount)
  const state = pipeline.state
  assert.equal(state.money.value, before.money)
  assert.equal(state.round.value, before.round)
  assert.equal(state.cards[3].name.value, before.card3)
  assert.equal(state.money.stale, true)
  assert.equal(state.round.stale, true)
  assert.equal(state.cards[3].name.stale, true)
  assert.notEqual(state.money.status, 'confirmed_absent')
  assert.notEqual(state.cards[3].name.status, 'confirmed_absent')
})

test('识别冲突：高置信度候选摇摆时标记 conflict，稳定后才确认', async () => {
  let name = '褐果'
  let signature = SIG_A
  const engine = engineFor({
    inspect: () => inspection({ signature }),
    recognize: (f) => observation(f, {
      cards: cards().map((c) => (c.slot === 2 ? { ...c, name } : c)),
    }),
  })
  const pipeline = makePipeline(engine)
  await confirm(pipeline)
  name = '灰喉'
  signature = SIG_B
  await pipeline.processFrame(frame(4))
  assert.equal(pipeline.state.cards[2].name.status, 'confirmed_present')
  assert.equal(pipeline.state.cards[2].name.stale, true)
  name = '灰烬'
  await pipeline.processFrame(frame(5))
  assert.equal(pipeline.state.cards[2].name.status, 'conflict')
  assert.equal(pipeline.state.cards[2].name.stale, true)
  assert.equal(pipeline.state.cards[2].name.value, '褐果')
  name = '灰烬'
  await pipeline.processFrame(frame(6))
  // 第 5/6 帧连续同值，达到 2 帧后确认，但第 6 帧时已经不是 conflict。
  assert.equal(pipeline.state.cards[2].name.status, 'confirmed_present')
  assert.equal(pipeline.state.cards[2].name.value, '灰烬')
})

test('手动修正优先：manual 不被后续识别覆盖', async () => {
  const engine = engineFor()
  const pipeline = makePipeline(engine)
  await confirm(pipeline)
  const state = pipeline.state
  assert.equal(manualOverride(state, 'money', 9, 8000), true)
  assert.equal(state.money.status, 'manual')
  assert.equal(state.money.value, 9)
  assert.equal(state.money.stale, false)
  // 新画面识别回报 money=4；manual 字段必须保持 9。
  pipeline.setEngine(engineFor({ inspect: () => inspection({ signature: SIG_B }), recognize: (f) => observation(f, { money: 4 }) }))
  await pipeline.processFrame(frame(4, { timestamp: 9000 }))
  await pipeline.processFrame(frame(5, { timestamp: 10000 }))
  await pipeline.processFrame(frame(6, { timestamp: 11000 }))
  assert.equal(pipeline.state.money.value, 9)
  assert.equal(pipeline.state.money.status, 'manual')
})

test('新旧对局：新状态不携带上一局字段/来源，旧状态对象不能复用', async () => {
  const old = await confirm(makePipeline(engineFor()), 1)
  assert.equal(old.round.value, 1)
  const next = beginNewLiveMatch(old, 'match-2', 9999)
  assert.notEqual(next, old)
  assert.equal(next.matchId, 'match-2')
  assert.equal(next.round.value, null)
  assert.equal(next.round.status, 'unknown')
  assert.equal(next.cards[2].name.value, null)
  assert.notEqual(next.frameNumber, old.frameNumber)
})

test('商店刷新：先撤销建议资格、保留旧值标过期，稳定新帧后更新', async () => {
  const first = engineFor()
  const pipeline = makePipeline(first)
  await confirm(pipeline)
  assert.equal(pipeline.state.shopAdviceEligible, true)
  const oldMoney = pipeline.state.money.value
  const nextCards = cards().map((c) => (c.slot === 2 ? { ...c, name: '灰喉', price: 3 } : c))
  pipeline.setEngine(engineFor({
    inspect: () => inspection({ signature: SIG_B }),
    recognize: (f) => observation(f, { cards: nextCards, money: 3, round: 2 }),
  }))
  await pipeline.processFrame(frame(4, { timestamp: 9000 }))
  assert.equal(pipeline.state.shopRefreshPending, true)
  assert.equal(pipeline.state.shopAdviceEligible, false)
  assert.equal(pipeline.state.money.value, oldMoney)
  assert.equal(pipeline.state.money.stale, true)
  // 新回合/资金是高风险 3 帧；继续确认，最终替换旧值。
  await pipeline.processFrame(frame(5, { timestamp: 10000 }))
  await pipeline.processFrame(frame(6, { timestamp: 11000 }))
  assert.equal(pipeline.state.round.value, 2)
  assert.equal(pipeline.state.money.value, 3)
  assert.equal(pipeline.state.cards[2].name.value, '灰喉')
  assert.equal(pipeline.state.shopRefreshPending, false)
  assert.equal(pipeline.state.shopAdviceEligible, true)
})

test('非游戏画面：识别为 non_shop，字段 not_visible，不清旧值、不触发新局', async () => {
  const shopEngine = engineFor()
  const pipeline = makePipeline(shopEngine)
  await confirm(pipeline)
  const old = { round: pipeline.state.round.value, money: pipeline.state.money.value }
  const nonShop = engineFor({ inspect: () => ({ ...inspection(), kind: 'non_shop', presentSlots: [], evidence: ['非商店'] }) })
  pipeline.setEngine(nonShop)
  const r = await pipeline.processFrame(frame(4, { timestamp: 9000 }))
  assert.equal(r.status, 'non_shop')
  assert.equal(shopEngine.counters.recognize, 3)
  assert.equal(nonShop.counters.recognize, 0)
  assert.equal(pipeline.state.screenType, 'non_shop')
  assert.equal(pipeline.state.round.status, 'not_visible')
  assert.equal(pipeline.state.round.value, old.round)
  assert.equal(pipeline.state.money.value, old.money)
  assert.equal(pipeline.state.shopAdviceEligible, false)
  assert.equal(pipeline.state.matchId, MATCH)
})

test('长时间无变化：已确认后跳过 OCR，状态保持稳定', async () => {
  const engine = engineFor()
  const pipeline = makePipeline(engine)
  await confirm(pipeline)
  const count = engine.counters.recognize
  for (let n = 4; n <= 12; n++) {
    const r = await pipeline.processFrame(frame(n, { timestamp: 5000 + n }))
    assert.equal(r.status, 'skipped_unchanged')
  }
  assert.equal(engine.counters.recognize, count)
  assert.equal(pipeline.state.money.value, 4)
  assert.equal(pipeline.state.money.stale, false)
})

test('确认不存在只来自显式证据；缺项永不设 confirmed_absent', async () => {
  const state = await confirm(makePipeline(engineFor()), 1)
  const card = state.cards[2]
  // 显式缺席（测试/未来识别器）：给足两帧。
  const s1 = observeLiveObservation(state, observation(frame(4), { shopOpen: true, cards: [{ slot: 2, name: null, kind: 'unknown', price: null, nameConfidence: 0, priceConfidence: 0, confidence: 0, lowConfidence: false, priceFromCatalog: false, cardPresent: false, absent: true }] }), frame(4), CONFIG)
  assert.equal(card.presence.status, 'confirmed_present', `explicit absence must still be stable: ${s1.stale}`)
  observeLiveObservation(state, observation(frame(5), { shopOpen: true, cards: [{ slot: 2, name: null, kind: 'unknown', price: null, nameConfidence: 0, priceConfidence: 0, confidence: 0, lowConfidence: false, priceFromCatalog: false, cardPresent: false, absent: true }] }), frame(5), CONFIG)
  assert.equal(card.presence.status, 'confirmed_absent')
  assert.equal(card.name.status, 'confirmed_absent')
  // 之后完整观察里没有 slot 2：不能推断为不存在，应保留最后可信值并标过期。
  const missing = observation(frame(6), { shopOpen: true, cards: [] })
  observeLiveObservation(state, missing, frame(6), CONFIG)
  assert.equal(state.cards[2].name.stale, true)
  assert.equal(state.cards[2].name.status, 'confirmed_absent')
  assert.equal(state.cards[3].name.stale, true)
  assert.notEqual(state.cards[3].name.status, 'confirmed_absent')
})

test('Economy 投影：只写确认/手动回合金币；换回合重置起始资金', () => {
  const previous = {
    round: 1, money: 5, startMoney: 3, level: 2, upgradeCost: 10, readAt: '2026-12-28T00:00:00.000Z',
    next: 7, extra: 0, incomes: [], rule: null, basis: 'none', estimated: false,
  }
  const state = createLiveMatchState('m-proj', 1000)
  // 未确认前不覆盖旧的已保存经济。
  assert.deepEqual(projectLiveEconomy(previous, state), previous)
  manualOverride(state, 'round', 2, 2000)
  manualOverride(state, 'money', 6, 2000)
  const next = projectLiveEconomy(previous, state)
  assert.equal(next.round, 2)
  assert.equal(next.money, 6)
  assert.equal(next.startMoney, 6)
  assert.equal(next.level, 2)
  // 同一回合保留首次读到的起始资金。
  manualOverride(state, 'money', 8, 3000)
  const same = projectLiveEconomy(next, state)
  assert.equal(same.money, 8)
  assert.equal(same.startMoney, 6)
})

test('稳定帧数可配置：降低为 1 帧会更快确认（同时仍拒绝缺失/低置信度）', async () => {
  const engine = engineFor()
  const pipeline = makePipeline(engine)
  pipeline.setConfig({ minStableFrames: 1, highRiskStableFrames: 1 })
  await feed(pipeline, 1)
  assert.equal(pipeline.state.shopOpen.status, 'confirmed_present')
  assert.equal(pipeline.state.round.status, 'confirmed_present')
  assert.equal(pipeline.state.money.status, 'confirmed_present')
  assert.equal(pipeline.state.cards[2].name.status, 'confirmed_present')
})

test('捕获暂停/停止：保留最后可信值、标过期，不换局；新捕获会话需重新确认', async () => {
  const engine = engineFor()
  const pipeline = makePipeline(engine)
  await confirm(pipeline)
  const old = pipeline.state.money.value
  pipeline.markCaptureUnavailable('capture_paused')
  assert.equal(pipeline.state.matchId, MATCH)
  assert.equal(pipeline.state.screenType, 'unknown')
  assert.equal(pipeline.state.money.value, old)
  assert.equal(pipeline.state.money.stale, true)
  assert.equal(pipeline.state.shopAdviceEligible, false)

  // 3B 重新授权后 sessionId 变化、帧号从 1 开始：不能沿用旧会话的稳定性。
  const next = await pipeline.processFrame(frame(1, { sessionId: 'session-2', timestamp: 50000 }))
  assert.equal(next.status, 'recognized')
  assert.equal(pipeline.state.money.value, old)
  assert.equal(pipeline.state.money.stale, true)
  assert.equal(pipeline.state.sessionId, 'session-2')
  await pipeline.processFrame(frame(2, { sessionId: 'session-2', timestamp: 51000 }))
  await pipeline.processFrame(frame(3, { sessionId: 'session-2', timestamp: 52000 }))
  assert.equal(pipeline.state.money.stale, false)
})

test('停用期间迟到的检查和识别均不能恢复旧状态',async()=>{
  for(const phase of ['inspect','recognize']) {
    for(const fail of [false,true]) {
      const pipeline=makePipeline()
      await confirm(pipeline)
      let ready,finish
      const started=new Promise(r=>ready=r)
      const delay=async result=>{
        ready()
        await new Promise(r=>finish=r)
        if(fail)throw new Error('late failure')
        return result
      }
      pipeline.setEngine(engineFor({
        inspect:()=>phase==='inspect'?delay(inspection()):inspection({signature:SIG_B}),
        recognize:f=>delay(observation(f))
      }))
      const result=feed(pipeline,4)
      await started
      pipeline.markCaptureUnavailable('disabled')
      finish()
      assert.equal((await result).status,'stale')
      assert.equal(pipeline.state.screenReason,'disabled')
      assert.equal(pipeline.state.shopAdviceEligible,false)
      assert.equal(pipeline.state.money.stale,true)
    }
  }
})

test('连续商店候选仅有资金回合，没有商品时不得显示可参考',async()=>{
  const pipeline=makePipeline(engineFor({recognize:f=>observation(f,{cards:[]})}))
  await confirm(pipeline)
  await feed(pipeline,4)
  assert.equal(pipeline.state.money.value,4)
  assert.equal(pipeline.state.shopAdviceEligible,false)
})

test('D04 手动数字校验失败不写入，接受边界与合法零', () => {
  const s = createLiveMatchState('m-valid',1000)
  for (const [id,min,max] of [['round',1,20],['money',0,999],['level',1,6],['upgradeCost',0,999],['card.2.price',0,9]]) {
    const field = id.startsWith('card') ? s.cards[2].price : s[id]
    for (const n of [min,max,...(min===0?[-0]:[])]) {
      assert.equal(manualOverride(s,id,n,2000),true)
      assert.equal(field.value,n===0?0:n)
      assert.equal(field.status,'manual')
      const snapshot=structuredClone(s)
      for(const bad of [min-1,max+1,1.5,-0.5,NaN,Infinity,-Infinity,'','  ','4',null,undefined]) {
        assert.equal(manualOverride(s,id,bad,3000),false)
        assert.deepEqual(s,snapshot)
      }
    }
  }
})

test('D04 资金 4 保持，解除后必须连续三帧才能确认 7',async()=>{
  const p=makePipeline()
  const s=await confirm(p)
  manualOverride(s,'money',4,8000)
  manualOverride(s,'level',3,8000)
  const money7=signature=>engineFor({inspect:()=>inspection({signature}),recognize:f=>observation(f,{money:7})})
  p.setEngine(money7(SIG_B))
  await confirm(p,4)
  assert.equal(s.money.value,4)
  assert.equal(s.money.status,'manual')
  assert.equal(clearManualOverride(s,'money',12000),true)
  for(const key of ['value','candidate','lastTrusted']) assert.equal(s.money[key],null)
  assert.equal(s.money.stale,false)
  assert.equal(s.money.status,'unknown')
  assert.equal(s.shopAdviceEligible,false)
  assert.equal(s.level.value,3)
  assert.equal(s.level.status,'manual')
  assert.equal(s.matchId,MATCH)
  assert.equal(clearManualOverride(s,'money',12500),false)
  p.setEngine(money7(new Uint8Array(128*72).fill(50)))
  for(let n=7;n<=9;n++) {
    await p.processFrame(frame(n,{timestamp:6000+n*1000}))
    assert.equal(s.money.value,n<9?null:7)
    assert.equal(s.money.status,n<9?'unknown':'confirmed_present')
  }
  assert.equal(s.money.stale,false)
  assert.equal(s.shopAdviceEligible,true)
})

test('D04 商品名、价格分别解除，未知槽、其他字段和局号保持独立',()=>{
  const s=createLiveMatchState('m-card',1000)
  manualOverride(s,'card.0.name','褐果',2000,{kind:'operator'})
  manualOverride(s,'card.0.price',2,2000)
  manualOverride(s,'card.1.price',1,2000)
  assert.equal(clearManualOverride(s,'card.0.name'),true)
  assert.equal(s.cards[0].name.status,'unknown')
  assert.equal(s.cards[0].name.value,null)
  assert.equal(s.cards[0].kind,'unknown')
  assert.equal(s.cards[0].price.status,'manual')
  assert.equal(s.cards[0].price.value,2)
  assert.equal(clearManualOverride(s,'card.0.price'),true)
  assert.equal(s.cards[0].price.value,null)
  assert.equal(s.cards[0].price.status,'unknown')
  assert.equal(s.cards[0].presence.status,'unknown')
  assert.equal(s.cards[1].price.value,1)
  for(const id of ['card.99.price','card.2.name']) assert.equal(clearManualOverride(s,id),false)
  manualOverride(s,'level',4)
  manualOverride(s,'upgradeCost',12)
  assert.equal(clearManualOverride(s,'level'),true)
  assert.equal(s.level.value,null)
  assert.equal(s.level.status,'unknown')
  assert.equal(s.upgradeCost.value,12)
  const next=beginNewLiveMatch(s,'m-card-2',5000)
  assert.equal(next.cards[1].price.value,null)
  assert.equal(next.cards[1].price.status,'unknown')
  assert.equal(next.upgradeCost.value,null)
  assert.equal(next.upgradeCost.status,'unknown')
})

test('D04 解除后静止画面也重新识别，重复帧不计数',async()=>{
  const p=makePipeline()
  const s=await confirm(p)
  manualOverride(s,'money',4)
  p.setEngine(engineFor({recognize:f=>observation(f,{money:7})}))
  assert.equal((await feed(p,4)).status,'skipped_unchanged')
  clearManualOverride(s,'money')
  p.requestFreshObservation()
  assert.equal((await feed(p,4)).status,'duplicate')
  for(const n of [5,6,7]){
    assert.equal((await feed(p,n)).status,'recognized')
    assert.equal(s.money.value,n===7?7:null)
  }
})

test('D04 显式清除不回填旧经济值',async()=>{
  const s=await confirm(makePipeline())
  manualOverride(s,'upgradeCost',12)
  manualOverride(s,'level',4)
  manualOverride(s,'money',0)
  const prev=projectLiveEconomy(null,s)
  clearManualOverride(s,'level')
  assert.equal(projectLiveEconomy(prev,s).level,null)
  assert.equal(projectLiveEconomy(prev,s).upgradeCost,12)
  clearManualOverride(s,'upgradeCost')
  assert.equal(projectLiveEconomy(prev,s).upgradeCost,null)
  clearManualOverride(s,'money')
  assert.equal(projectLiveEconomy(prev,s),null)
  assert.equal(prev.level,4)
})

test('D04 解除前启动的 OCR 晚到，不得参与解除后的三帧确认',async()=>{
  const p=makePipeline()
  const s=await confirm(p)
  manualOverride(s,'money',4)
  let started, release
  const ready=new Promise(r=>started=r)
  const pending=new Promise(r=>release=r)
  p.setEngine(engineFor({
    inspect:()=>inspection({signature:SIG_B}),
    recognize:async f=>{started(); await pending; return observation(f,{money:7})}
  }))
  const old=feed(p,4)
  await ready
  assert.equal(clearManualOverride(s,'money'),true)
  p.requestFreshObservation()
  release()
  assert.equal((await old).status,'stale')
  assert.equal(s.money.candidate,null)
  assert.equal((await feed(p,4)).status,'duplicate')
  for (const n of [5,6,7]) {
    await feed(p,n)
    assert.equal(s.money.value,n===7?7:null)
  }
})

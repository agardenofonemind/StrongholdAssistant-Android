<!-- SPDX-License-Identifier: GPL-3.0-only -->
<!-- Modified for the Android port on 2026-12-28 (stage 3C); see PORTING.md. -->
<script lang="ts">
  import { app } from '../lib/state.svelte'
  import { liveRuntime } from '../lib/liveRecognition/runtime.svelte'
  import type { LiveField, LiveFieldId, LiveFieldStatus, LiveMatchState } from '../lib/liveRecognition/types'

  const s = $derived<LiveMatchState | null>(
    liveRuntime.activeMatchId === (app.match.matchKey ?? 'local') && liveRuntime.state ? liveRuntime.state : app.liveRecognition,
  )
  const cardSlots = $derived(s?.cards ?? [])

  function statusLabel(status: LiveFieldStatus) {
    switch (status) {
      case 'not_visible':
        return '当前未显示'
      case 'confirmed_present':
        return '已确认存在'
      case 'confirmed_absent':
        return '已确认不存在'
      case 'conflict':
        return '识别冲突'
      case 'manual':
        return '手动修正'
      default:
        return '未知'
    }
  }

  function phaseLabel() {
    switch (liveRuntime.phase) {
      case 'running':
        return '识别运行中'
      case 'stale':
        return '状态已过期/无法确认'
      case 'waiting_for_capture':
        return '等待屏幕捕获'
      default:
        return '未开启'
    }
  }

  function cardStatus(field: LiveField<unknown>) {
    return statusLabel(field.status)
  }

  function shownName(card: LiveMatchState['cards'][number]) {
    return card.name.value ?? (card.name.candidate?.value as string | null) ?? ''
  }

  function shownPrice(card: LiveMatchState['cards'][number]) {
    return String(card.price.value ?? (card.price.candidate?.value as number | null) ?? '')
  }

  let inputError = $state('')

  function setNumber(id: LiveFieldId, el: HTMLInputElement, fallback: string) {
    const raw = el.value.trim()
    const n = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < Number(el.min) || n > Number(el.max)) {
      inputError = '未保存，请输入 ' + el.min + '–' + el.max + ' 的整数。清空输入不会解除手动修正。'
      el.value = fallback
      return
    }
    inputError = ''
    void liveRuntime.manual(id, n)
  }

  function setName(slot: number, el: HTMLInputElement, fallback: string) {
    const name = el.value.trim()
    if (!name) {
      inputError = '未保存，名称不能为空。需要恢复识别时请点解除。'
      el.value = fallback
      return
    }
    inputError = ''
    const kind = app.catalog.operators.some((o) => o.name === name)
      ? 'operator'
      : app.catalog.equipment.some((e) => e.name === name)
        ? 'equipment'
        : 'unknown'
    void liveRuntime.manual(`card.${slot}.name` as LiveFieldId, name, kind)
  }

  function clearManual(id: LiveFieldId) {
    inputError = ''
    void liveRuntime.clearManual(id)
  }

  function toggle() {
    void liveRuntime.setEnabled(!liveRuntime.enabled)
  }
</script>

<section class="live-panel">
  <h4>实时识别 <small>第三阶段 3C · 商店画面</small></h4>
  <div class="statusrow">
    <span class="dot" class:on={liveRuntime.enabled}></span>
    <b>{phaseLabel()}</b>
    {#if s}
      <span class="meta">{s.screenType === 'shop' ? '商店画面' : s.screenType === 'non_shop' ? '非商店画面' : '画面未知'} · 帧 {s.frameNumber}</span>
    {/if}
  </div>
  {#if liveRuntime.note}<p class="note">{liveRuntime.note}</p>{/if}
  {#if inputError}<p class="notice" role="alert">{inputError}</p>{/if}
  {#if liveRuntime.lastError}<p class="notice">{liveRuntime.lastError}</p>{/if}

  <div class="actions">
    <button class="btn" class:main={!liveRuntime.enabled} disabled={liveRuntime.busy} onclick={toggle}>
      {liveRuntime.enabled ? '关闭实时识别' : '开启实时识别'}
    </button>
    <span class="meta">需要先开启 3B 屏幕捕获；关闭后需重新开启。</span>
  </div>

  <p class="note">
    只消费 3B 已授权的当前帧，先做无 OCR 的画面类型/有效区域/内容变化判断，只有画面变化、需要多帧确认或定期重验证时才调用第二阶段商店识别。
    画面只在本机内存处理，不上传、不写入文件；不会根据未识别到的字段推断“不存在”，也不改推荐算法。
  </p>

  {#if s}
    <div class="summary">
      <div><span>对局</span><b class="mono">{s.matchId}</b></div>
      <div><span>采样会话</span><b class="mono">{s.sessionId ?? '—'}</b></div>
      <div><span>商店已确认</span><b>{s.shopOpen.status === 'confirmed_present' ? '是' : statusLabel(s.shopOpen.status)}</b></div>
      <div><span>商店刷新中</span><b>{s.shopRefreshPending ? '是（暂停使用上一轮商店建议）' : '否'}</b></div>
      <div><span>已确认商品可供参考</span><b>{s.shopAdviceEligible ? '是' : '否'}</b></div>
      <div><span>识别引擎</span><b>{s.engine ?? '—'}</b></div>
    </div>

    <div class="fieldgrid">
      {#each ['round', 'money', 'level', 'upgradeCost'] as key}
        {@const id = key as 'round' | 'money' | 'level' | 'upgradeCost'}
        {@const field = s[id]}
        {@const label = {round:'回合',money:'资金',level:'等级',upgradeCost:'升级费用'}[id]}
        {@const action = id === 'level' || id === 'upgradeCost' ? '清除' : '解除'}
        <div class="numberfield">
          <span>{id === 'level' ? '调度中心等级' : label} <em>{statusLabel(field.status)}{field.stale ? ' · 过期' : ''}</em></span>
          <div class="inputrow">
            <input class:manual={field.status === 'manual'} type="number" step="1" inputmode="numeric"
              min={id === 'level' || id === 'round' ? 1 : 0} max={id === 'level' ? 6 : id === 'round' ? 20 : 999}
              value={field.value ?? ''} onchange={(e) => setNumber(id, e.currentTarget, String(field.value ?? ''))}
              aria-label={'手动修正' + label} />
            {#if field.status === 'manual'}
              <button type="button" class="clearbtn" onclick={() => clearManual(id)} aria-label={action+label+'手动修正'}>{action}</button>
            {/if}
          </div>
        </div>
      {/each}
    </div>

    <div class="cards">
      <div class="cardhead"><span>槽位</span><span>干员/装备（可手动修正）</span><span>价格</span></div>
      {#each cardSlots as card (card.slot)}
        <div class="cardrow">
          <span class="slot">{card.slot + 1}</span>
          <div class="cardfields">
            <input
              class:manual={card.name.status === 'manual'}
              value={shownName(card)}
              onchange={(e) => setName(card.slot, e.currentTarget, shownName(card))}
              placeholder="未确认"
              aria-label={`手动修正第 ${card.slot + 1} 格名称`}
            />
            {#if card.name.status === 'manual'}
              <button type="button" class="clearbtn" onclick={() => clearManual(`card.${card.slot}.name`)}
                aria-label={`解除第 ${card.slot + 1} 格名称手动修正`}>解除</button>
            {/if}
            <small>{cardStatus(card.name)}{card.name.stale ? ' · 过期' : ''}{card.name.candidate?.lowConfidence ? ' · 低置信度候选' : ''}</small>
          </div>
          <div class="pricefield">
            <input
              class:manual={card.price.status === 'manual'}
              type="number"
              inputmode="numeric"
              step="1"
              min="0"
              max="9"
              value={shownPrice(card)}
              onchange={(e) => setNumber(`card.${card.slot}.price`, e.currentTarget, shownPrice(card))}
              placeholder="—"
              aria-label={`手动修正第 ${card.slot + 1} 格价格`}
            />
            {#if card.price.status === 'manual'}
              <button type="button" class="clearbtn" onclick={() => clearManual(`card.${card.slot}.price`)}
                aria-label={`解除第 ${card.slot + 1} 格价格手动修正`}>解除</button>
            {/if}
            <small>{cardStatus(card.price)}{card.price.stale ? ' · 过期' : ''}{card.priceFromCatalog ? ' · 图鉴价（未确认为图上价）' : ''}</small>
          </div>
        </div>
      {/each}
    </div>

    <details class="manual">
      <summary>手动修正与字段边界</summary>
      <p class="note">
        上面的回合/资金/卡名/价格改动会立即标为 <b>手动修正</b>，自动识别之后不能覆盖。点“解除”后等待新帧重新确认。等级与升级费只能手填，点“清除”后显示未知。
        本阶段现有商店识别器<b>不读</b>“已持有干员”“已激活羁绊及等级”，它们只保留手动入口/状态，未识别到不会当作不存在；等级和升级费同样保留手动修改。
      </p>
      <p class="note">当前阶段没有接入自动商店购买建议；<code>shopAdviceEligible</code> 只是给后续消费者的安全门，商店刷新/内容变化期间为否。</p>
    </details>

    <details class="config">
      <summary>稳定性帧数与阈值（本机可调）</summary>
      <div class="fieldgrid">
        <label>
          <span>普通字段确认帧数</span>
          <input type="number" min="1" max="6" value={liveRuntime.config.minStableFrames} onchange={(e) => liveRuntime.setConfig({ minStableFrames: Number(e.currentTarget.value) })} aria-label="普通字段确认帧数" />
        </label>
        <label>
          <span>高风险确认帧数</span>
          <input type="number" min="1" max="10" value={liveRuntime.config.highRiskStableFrames} onchange={(e) => liveRuntime.setConfig({ highRiskStableFrames: Number(e.currentTarget.value) })} aria-label="高风险确认帧数" />
        </label>
        <label>
          <span>名称置信阈值</span>
          <input type="number" min="0.3" max="0.99" step="0.01" value={liveRuntime.config.nameConfidenceThreshold} onchange={(e) => liveRuntime.setConfig({ nameConfidenceThreshold: Number(e.currentTarget.value) })} aria-label="名称置信阈值" />
        </label>
        <label>
          <span>价格/经济阈值</span>
          <input type="number" min="0.3" max="0.99" step="0.01" value={liveRuntime.config.priceConfidenceThreshold} onchange={(e) => liveRuntime.setConfig({ priceConfidenceThreshold: Number(e.currentTarget.value), economyConfidenceThreshold: Number(e.currentTarget.value) })} aria-label="价格经济置信阈值" />
        </label>
        <label>
          <span>画面变化像素阈值</span>
          <input type="number" min="5" max="64" value={liveRuntime.config.framePixelDelta} onchange={(e) => liveRuntime.setConfig({ framePixelDelta: Number(e.currentTarget.value) })} aria-label="画面变化像素阈值" />
        </label>
        <label>
          <span>变化点占比（%）</span>
          <input type="number" min="0.01" max="5" step="0.01" value={(liveRuntime.config.frameChangedRatioThreshold * 100).toFixed(2)} onchange={(e) => liveRuntime.setConfig({ frameChangedRatioThreshold: Number(e.currentTarget.value) / 100 })} aria-label="变化点占比" />
        </label>
        <label>
          <span>重验证间隔（秒）</span>
          <input type="number" min="5" max="300" value={liveRuntime.config.revalidateIntervalMs / 1000} onchange={(e) => liveRuntime.setConfig({ revalidateIntervalMs: Number(e.currentTarget.value) * 1000 })} aria-label="重验证间隔秒" />
        </label>
      </div>
      <p class="note">
        默认普通字段 2 帧、高风险（回合/资金/刷新后）3 帧。1 FPS 捕获下约 2–4 秒确认；名称 0.8、价格/经济 0.5 沿用第二阶段低置信度边界。
        阈值越高越保守；降低帧数会更快但更易受单帧误读影响。配置只保存在本机，不进入截图/备份，也不自动重启捕获。
      </p>
    </details>

    <details class="debug">
      <summary>开发调试信息</summary>
      <p class="note mono">match={s.matchId} frame={s.frameNumber} lastObservation={s.lastObservationFrameNumber ?? '—'} session={s.sessionId ?? '—'}</p>
      <p class="note">screenReason={s.screenReason ?? '—'} theme={s.theme} warnings={s.warnings.join(' / ') || '—'}</p>
      {#if s.screenEvidence.length}<p class="note">分类证据：{s.screenEvidence.join(' · ')}</p>{/if}
      <p class="note">未支持/需手动：已持有干员={statusLabel(s.heldOperators.status)}，已激活羁绊={statusLabel(s.activeBonds.status)}。回合计/资金失败时仍保留最后可信值并标为过期，不把缺项写成不存在。</p>
    </details>
  {/if}
</section>

<style>
  .live-panel { margin-top: 16px; }
  h4 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 8px; font-size: var(--fs-md); color: var(--fg-1); }
  h4 small { font-size: var(--fs-sm); color: var(--fg-4); }
  .statusrow { display: flex; align-items: center; gap: 8px; min-height: 24px; flex-wrap: wrap; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--fg-4); flex: none; }
  .dot.on { background: var(--mint); box-shadow: var(--mint-glow); }
  .meta { color: var(--fg-4); font-size: var(--fs-sm); }
  .note { margin: 8px 0 0; color: var(--fg-4); font-size: var(--fs-sm); line-height: 1.6; }
  .notice { margin: 8px 0 0; color: var(--red-fg); font-size: var(--fs-sm); }
  .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
  .btn { height: 28px; padding: 0 12px; border: 0; border-radius: 2px; font-size: var(--fs-base); font-weight: var(--fw-bold); color: var(--fg-1); background: var(--bg-4); cursor: pointer; }
  .btn.main { color: var(--mint-ink); background: var(--mint); }
  .btn:disabled { color: var(--fg-4); cursor: default; }
  .summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 6px 12px; margin-top: 10px; }
  .summary div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .summary span { color: var(--fg-4); font-size: var(--fs-xs); }
  .summary b { color: var(--fg-1); font-size: var(--fs-sm); font-weight: var(--fw-base); overflow-wrap: anywhere; }
  .mono { font-family: var(--font-mono); font-size: var(--fs-xs) !important; }
  .fieldgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px 12px; margin-top: 12px; }
  .fieldgrid label, .fieldgrid .numberfield { display: flex; flex-direction: column; gap: 4px; }
  .fieldgrid span { color: var(--fg-4); font-size: var(--fs-xs); }
  .fieldgrid em { font-style: normal; color: var(--fg-4); }
  input { min-width: 0; height: 28px; padding: 0 6px; color: var(--fg-1); background: var(--bg-2); border: 1px solid var(--line); border-radius: 2px; }
  input.manual { border-color: var(--mint-lo); }
  .inputrow { display: flex; align-items: center; gap: 5px; }
  .inputrow input { flex: 1; }
  .clearbtn { flex: none; min-height: 40px; min-width: 48px; border: 1px solid var(--line); background: var(--bg-2); color: var(--fg-1); }
  .inputrow input, .cards input { height: 40px; box-sizing: border-box; }
  .cards { margin-top: 12px; border-top: 1px solid var(--line-soft); }
  .cardhead, .cardrow { display: grid; grid-template-columns: 26px minmax(0, 1fr) 68px; gap: 8px; align-items: start; padding: 6px 0; border-bottom: 1px solid var(--line-soft); }
  .cardhead { color: var(--fg-4); font-size: var(--fs-xs); }
  .slot { color: var(--fg-4); font-size: var(--fs-sm); padding-top: 5px; }
  .cardfields, .pricefield { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .cardfields input, .pricefield input { width: 100%; }
  .cardfields small, .pricefield small { color: var(--fg-4); font-size: var(--fs-xs); line-height: 1.35; overflow-wrap: anywhere; }
  .manual, .debug, .config { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--line-soft); }
  summary { color: var(--fg-3); font-size: var(--fs-sm); cursor: pointer; }
  code { font-family: var(--font-mono); font-size: var(--fs-xs); color: var(--fg-2); }
</style>

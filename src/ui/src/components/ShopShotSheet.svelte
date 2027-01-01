<!-- Modified for the Android port on 2026-12-26; see PORTING.md.
     第二阶段：从相册选一张游戏截图，在本机识别商店干员、价格和当前局势。
     结果先在本面板里确认/修正，再由用户点“应用到本局”。 -->
<script lang="ts">
  import { fade } from 'svelte/transition'
  import { app } from '../lib/state.svelte'
  import { api } from '../lib/api'
  import { IS_ANDROID } from '../lib/platform'
  import { sheet } from '../lib/sheet'
  import { recognizeShopDataUrl } from '../lib/recognition/browser'
  import type {
    ShopCardRecognition,
    ShopRecognitionResult,
    ShopShotCard,
    ShopShotReading,
  } from '../lib/recognition/types'
  import Icon from './Icon.svelte'

  type EditCard = ShopCardRecognition & { manual?: boolean }

  let busy = $state(false)
  let applyBusy = $state(false)
  let stage = $state('')
  let progress = $state(0)
  let error = $state('')
  let applyError = $state('')
  let result = $state<ShopRecognitionResult | null>(null)
  let preview = $state('')
  let cards = $state<EditCard[]>([])
  let economy = $state<{ round: number | null; money: number | null; level: number | null; upgradeCost: number | null }>({
    round: null,
    money: null,
    level: null,
    upgradeCost: null,
  })
  let epoch = 0

  const operatorNames = $derived(app.catalog.operators.map((o) => o.name))
  const equipmentNames = $derived(app.catalog.equipment.map((e) => e.name))

  function catalogMeta(name: string | null) {
    if (!name) return null
    const op = app.catalog.operators.find((o) => o.name === name)
    if (op) return { kind: 'operator' as const, price: op.price ?? null }
    const eq = app.catalog.equipment.find((e) => e.name === name)
    if (eq) return { kind: 'equipment' as const, price: eq.price?.normal ?? null }
    return null
  }

  function emptyEconomy() {
    economy = { round: null, money: null, level: null, upgradeCost: null }
  }

  // 每次打开面板都从“还没选图”开始；关闭时也作废尚未返回的识别。
  $effect(() => {
    if (!app.shotOpen) return
    epoch++
    busy = false
    applyBusy = false
    stage = ''
    progress = 0
    error = ''
    applyError = ''
    result = null
    preview = ''
    cards = []
    emptyEconomy()
  })

  function close() {
    epoch++
    app.shotOpen = false
  }

  function setEconomic(key: 'round' | 'money' | 'level' | 'upgradeCost', value: string) {
    const n = value.trim() === '' ? null : Number(value)
    economy[key] = n !== null && Number.isFinite(n) ? Math.max(0, Math.round(n)) : null
  }

  function setCardName(card: EditCard, name: string) {
    const meta = catalogMeta(name || null)
    card.name = meta ? name : null
    card.kind = meta?.kind ?? 'unknown'
    card.manual = true
    card.lowConfidence = false
    card.confidence = 1
    if (meta) {
      if (card.price === null || card.priceFromCatalog) {
        if (meta.price !== null) {
          card.price = meta.price
          card.priceFromCatalog = true
        }
      }
    } else {
      card.priceFromCatalog = false
    }
  }

  function chooseCandidate(card: EditCard, candidate: { name: string }) {
    setCardName(card, candidate.name)
  }

  function setPrice(card: EditCard, value: string) {
    const n = value.trim() === '' ? null : Number(value)
    card.price = n !== null && Number.isFinite(n) ? Math.max(0, Math.round(n)) : null
    card.priceFromCatalog = false
    card.manual = true
    card.lowConfidence = false
    card.priceConfidence = card.price === null ? 0 : 1
  }

  function setSlot(card: EditCard, value: string) {
    const n = Number(value)
    if (!Number.isFinite(n)) return
    card.slot = Math.max(0, Math.min(5, Math.round(n) - 1))
    card.manual = true
  }

  function removeCard(card: EditCard) {
    cards = cards.filter((c) => c !== card)
  }

  function addCard() {
    if (cards.length >= 6) {
      applyError = '商店最多 6 个商品位。'
      return
    }
    const used = new Set(cards.map((c) => c.slot))
    let slot = 0
    while (slot < 6 && used.has(slot)) slot++
    cards = [
      ...cards,
      {
        slot,
        cardPresent: true,
        name: null,
        kind: 'unknown',
        price: null,
        priceFromCatalog: false,
        nameConfidence: 0,
        priceConfidence: 0,
        confidence: 0,
        rawName: '',
        rawPrice: '',
        candidates: [],
        cardBox: null,
        nameBox: null,
        priceBox: null,
        lowConfidence: true,
        manual: true,
      },
    ]
  }

  const namedCards = $derived(cards.filter((c) => !!c.name))
  const emptyNamed = $derived(cards.length > namedCards.length)
  const duplicateSlots = $derived(new Set(cards.map((c) => c.slot)).size !== cards.length)
  const hasEconomy = $derived(economy.round !== null && economy.money !== null)
  const canApply = $derived(
    !!result && !busy && !applyBusy && !duplicateSlots && !emptyNamed && cards.length > 0 && (namedCards.length > 0 || hasEconomy),
  )

  async function pick() {
    if (busy) return
    if (!api.pickImage) {
      error = '这个版本的宿主没有提供图片选择。'
      return
    }
    error = ''
    applyError = ''
    let dataUrl: string | null = null
    try {
      dataUrl = await api.pickImage()
    } catch (e) {
      error = (e as Error).message
      return
    }
    if (!dataUrl) return
    const myEpoch = ++epoch
    busy = true
    stage = '正在解码截图…'
    progress = 0
    result = null
    preview = ''
    cards = []
    emptyEconomy()
    try {
      const out = await recognizeShopDataUrl(dataUrl, app.catalog, (s, done, total) => {
        if (epoch !== myEpoch) return
        stage = s
        progress = total > 0 ? Math.round((done / total) * 100) : 0
      })
      if (epoch !== myEpoch) return
      result = out.result
      preview = out.previewUrl
      cards = out.result.cards.map((card) => ({ ...card }))
      economy = {
        round: out.result.economy.round,
        money: out.result.economy.money,
        level: out.result.economy.level,
        upgradeCost: out.result.economy.upgradeCost,
      }
    } catch (e) {
      if (epoch === myEpoch) error = (e as Error).message
    } finally {
      if (epoch === myEpoch) busy = false
    }
  }

  function buildReading(): ShopShotReading {
    const meta = result!
    const shotCards: ShopShotCard[] = cards
      .filter((c) => !!c.name)
      .map((c) => ({
        slot: c.slot,
        kind: c.kind,
        name: c.name,
        price: c.price,
        confidence: c.manual ? 1 : c.confidence,
        lowConfidence: c.manual ? false : c.lowConfidence,
        priceFromCatalog: c.priceFromCatalog,
        manual: c.manual,
      }))
      .sort((a, b) => a.slot - b.slot)
    return {
      at: new Date().toISOString(),
      width: meta.width,
      height: meta.height,
      theme: meta.theme,
      uiScale: meta.uiScale,
      engine: meta.engine,
      cards: shotCards,
      economy: {
        round: economy.round,
        money: economy.money,
        level: economy.level,
        upgradeCost: economy.upgradeCost,
        rest: meta.economy.rest,
        confidence: meta.economy.confidence,
      },
      warnings: [...meta.warnings],
    }
  }

  async function apply() {
    if (!canApply || !result) return
    applyBusy = true
    applyError = ''
    try {
      await app.applyShopReading(buildReading())
      app.shotOpen = false
      app.showToast('截图商店已写入本局')
    } catch (e) {
      applyError = (e as Error).message
    } finally {
      applyBusy = false
    }
  }

  function lowText(card: EditCard) {
    if (card.manual) return '已手动确认'
    if (!card.lowConfidence) return '已识别'
    return '低置信度，建议核对'
  }

  const kindLabels = { operator: '干员', equipment: '装备', unknown: '未识别' } as const
</script>

<svelte:window onkeydown={(e) => app.shotOpen && e.key === 'Escape' && close()} />

{#if IS_ANDROID && app.shotOpen}
  <div class="scrim" transition:fade={{ duration: 160 }} onclick={close} role="presentation"></div>
  <aside class="sheet win" transition:sheet={{ y: 420, duration: 240 }}>
    <header>
      <span class="hi"><Icon name="scan" size={17} /></span>
      <div>
        <h3>识别商店截图</h3>
        <p class="sub">从相册选择游戏截图；识别全部在本机完成，不上传。</p>
      </div>
      <button class="x" onclick={close} aria-label="关闭"><Icon name="close" size={16} /></button>
    </header>

    <div class="scroll">
      {#if !result && !busy}
        <p class="hint">
          请在游戏里打开<strong>休整期商店</strong>，把卡名、价签、右下角「收起」和顶栏回合都截进去，然后再选择图片。
        </p>
        <button class="choose" onclick={pick} disabled={busy}>
          <Icon name="scan" size={22} />
          <span class="choosetx"><b>从相册选择截图</b><small>PNG / JPEG；支持 16:9、带黑边和不同分辨率</small></span>
          <Icon name="arrowRight" size={16} />
        </button>
      {/if}

      {#if error}
        <p class="err">{error}</p>
      {/if}

      {#if busy}
        <div class="reading">
          <i class="spin"></i>
          <div>
            <b>{stage || '正在识别…'}</b>
            <span>{progress}% · 首次识别会加载本机中文/数字模型</span>
            <div class="bar"><i style:width="{progress}%"></i></div>
          </div>
        </div>
      {/if}

      {#if result}
        {#if preview}
          <div class="preview" aria-label="截图预览和识别位置">
            <img src={preview} alt="已选择的游戏截图" />
            {#each cards as card (card)}
              {#if card.nameBox}
                <span
                  class="box"
                  class:low={card.lowConfidence && !card.manual}
                  style="left:{card.nameBox.x * 100}%;top:{card.nameBox.y * 100}%;width:{card.nameBox.width * 100}%;height:{card.nameBox.height * 100}%"
                ><b>{card.slot + 1}</b></span>
              {/if}
            {/each}
          </div>
        {/if}

        <div class="meta">
          <span class="tag term">本地识别</span>
          <span>主题 {result.theme === 'unknown' ? '未确定' : result.theme === 'closure' ? '可露希尔' : result.theme === 'ursus' ? '乌萨斯' : '终端'}</span>
          <span>UI 缩放 {result.uiScale.toFixed(3)}</span>
          <span>{result.width}×{result.height}</span>
          {#if result.shopOpen}<span class="ok">已确认商店展开</span>{:else}<span class="bad">未确认商店</span>{/if}
        </div>

        {#each result.warnings as w (w)}
          <p class="warn"><Icon name="warn" size={12} />{w}</p>
        {/each}

        {#if !result.shopOpen}
          <p class="hint">没有确认这是展开的商店。可以重新选择一张带「收起」按钮的商店截图。</p>
        {/if}

        <section class="block">
          <h4>当前局势 <span>回合、资金自动识别；等级/升级费用请手动确认</span></h4>
          <div class="econ">
            <label>回合<input type="number" inputmode="numeric" min="1" max="20" value={economy.round ?? ''} oninput={(e) => setEconomic('round', e.currentTarget.value)} /><em>第几回合</em></label>
            <label>资金<input type="number" inputmode="numeric" min="0" max="999" value={economy.money ?? ''} oninput={(e) => setEconomic('money', e.currentTarget.value)} /><em>当前可用资金</em></label>
            <label>调度中心等级<input type="number" inputmode="numeric" min="1" max="6" value={economy.level ?? ''} oninput={(e) => setEconomic('level', e.currentTarget.value)} /><em>图上 LEVEL 下面的数字</em></label>
            <label>升级费用<input type="number" inputmode="numeric" min="0" max="999" value={economy.upgradeCost ?? ''} oninput={(e) => setEconomic('upgradeCost', e.currentTarget.value)} /><em>升级按钮上方数字</em></label>
          </div>
          <p class="tiny">识别到：{result.economy.round ?? '—'} 回合 / {result.economy.money ?? '—'} 资金。识别置信度不是 100% 时请核对。</p>
        </section>

        <section class="block">
          <h4>商店商品 <span>{namedCards.length} 个已命名</span></h4>
          {#if cards.length === 0}
            <p class="hint">这次没有识别到商店干员或装备。可以重新选择截图，或在展开的商店里让卡名完整可见。</p>
          {/if}
          {#each cards as card (card)}
            <div class="card" class:low={card.lowConfidence && !card.manual}>
              <div class="cardhead">
                <span class="slot">第 {card.slot + 1} 格</span>
                <span class="kind">{kindLabels[card.kind]}</span>
                {#if card.manual}<span class="manual">已手动</span>{/if}
                <span class="conf" class:bad={card.lowConfidence && !card.manual}>{lowText(card)}</span>
                <button class="del" aria-label="移除第 {card.slot + 1} 格" onclick={() => removeCard(card)}><Icon name="trash" size={13} /></button>
              </div>
              <div class="row">
                <label class="sl">位置
                  <select value={card.slot + 1} onchange={(e) => setSlot(card, e.currentTarget.value)}>
                    {#each [1, 2, 3, 4, 5, 6] as n (n)}<option value={n}>{n}</option>{/each}
                  </select>
                </label>
                <label class="nm">名称
                  <select value={card.name ?? ''} onchange={(e) => setCardName(card, e.currentTarget.value)}>
                    <option value="">— 选择干员/装备 —</option>
                    <optgroup label="干员">
                      {#each operatorNames as n (n)}<option value={n}>{n}</option>{/each}
                    </optgroup>
                    <optgroup label="装备">
                      {#each equipmentNames as n (n)}<option value={n}>{n}</option>{/each}
                    </optgroup>
                  </select>
                </label>
                <label class="pr">价格
                  <input type="number" inputmode="numeric" min="0" max="999" value={card.price ?? ''} oninput={(e) => setPrice(card, e.currentTarget.value)} />
                </label>
              </div>
              {#if card.lowConfidence && !card.manual && card.candidates.length}
                <div class="cands">
                  <span>可能是</span>
                  {#each card.candidates as c (c.name)}
                    <button onclick={() => chooseCandidate(card, c)}>{c.name}<em>{c.score.toFixed(2)}</em></button>
                  {/each}
                  {#if card.rawName}<span class="raw">OCR：{card.rawName.replace(/\s+/g, ' ').slice(0, 24)}</span>{/if}
                </div>
              {/if}
            </div>
          {/each}
          <button class="add" onclick={addCard} disabled={cards.length >= 6}><Icon name="add" size={13} />手动添加一项</button>
        </section>

        {#if emptyNamed}
          <p class="err">有商品还没有选择名称。请在下面的下拉框里选择，或移除这一项，再应用。</p>
        {/if}
        {#if duplicateSlots}
          <p class="err">有两个商品占用了同一个位置，请改成不同位置。</p>
        {/if}
        {#if applyError}<p class="err">{applyError}</p>{/if}

        <p class="footnote">
          本版只识别商店截图里的商品、价签、回合和资金；不会读取棋盘、不会自动点击，也不会持续录屏。识别结果保存在本机，供本局页和阵容卡继续使用。
        </p>

        <button class="choose again" onclick={pick} disabled={busy}><Icon name="refresh" size={15} /><span class="choosetx"><b>重新选择截图</b></span></button>
      {/if}
    </div>

    <footer>
      <button class="ghost" onclick={close}>取消</button>
      <span class="sp"></span>
      <button class="primary" disabled={!canApply} onclick={apply}>{applyBusy ? '写入中…' : '应用到本局'}</button>
    </footer>
  </aside>
{/if}

<style>
  .scrim {
    position: absolute;
    inset: 0;
    background: var(--scrim);
    z-index: 22;
  }
  .sheet {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    max-height: 92%;
    overflow: hidden;
    z-index: 23;
    display: flex;
    flex-direction: column;
    background:
      var(--noise),
      linear-gradient(180deg, var(--sheet-top), var(--sheet-bottom) 120px);
    box-shadow:
      0 -1px 0 var(--line),
      0 -12px 30px rgb(var(--shade-rgb) / 0.6);
  }
  .sheet::before {
    content: '';
    position: absolute;
    top: 0;
    left: 12px;
    width: 64px;
    height: 2px;
    background: var(--mint);
    box-shadow: var(--mint-glow);
  }
  header {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 14px 14px 8px;
    flex: none;
  }
  .hi {
    display: grid;
    color: var(--mint);
    margin-top: 1px;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-xl);
  }
  .sub {
    margin: 3px 0 0;
    font-size: var(--fs-sm);
    color: var(--fg-4);
    line-height: 1.4;
  }
  .x {
    margin-left: auto;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    color: var(--fg-3);
    flex: none;
  }
  .x:hover {
    color: var(--fg-1);
    background: var(--bg-4);
  }
  .scroll {
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: auto;
    padding: 4px 14px 12px;
    min-height: 0;
  }
  .hint,
  .tiny,
  .footnote {
    margin: 0;
    font-size: var(--fs-sm);
    line-height: 1.5;
    color: var(--fg-4);
  }
  .hint strong {
    color: var(--fg-2);
    font-weight: var(--fw-bold);
  }
  .choose {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    padding: 13px;
    text-align: left;
    color: var(--fg-1);
    background: linear-gradient(135deg, rgb(var(--mint-rgb) / 0.12), var(--bg-2));
    box-shadow: inset 0 0 0 1px var(--mint-lo);
  }
  .choose:hover:not(:disabled) {
    background: linear-gradient(135deg, rgb(var(--mint-rgb) / 0.2), var(--bg-2));
  }
  .choose > .choosetx {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
    min-width: 0;
  }
  .choose b {
    font-size: var(--fs-lg);
  }
  .choose small {
    font-size: var(--fs-sm);
    color: var(--fg-4);
  }
  .choose.again {
    padding: 9px 12px;
    background: var(--bg-2);
    box-shadow: inset 0 0 0 1px var(--line);
    margin-top: 2px;
  }
  .choose.again b {
    font-size: var(--fs-base);
    font-weight: var(--fw-normal);
  }
  .choose:disabled {
    opacity: 0.55;
  }
  .reading {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px;
    background: var(--bg-2);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .reading > div {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .reading b {
    font-size: var(--fs-base);
  }
  .reading span {
    font-size: var(--fs-sm);
    color: var(--fg-4);
  }
  .bar {
    height: 4px;
    margin-top: 5px;
    background: var(--bg-4);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--mint);
  }
  .spin {
    width: 16px;
    height: 16px;
    border: 2px solid var(--line);
    border-top-color: var(--mint);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
    flex: none;
    margin-top: 2px;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .err {
    margin: 0;
    font-size: var(--fs-base);
    line-height: 1.5;
    color: var(--red-fg);
    padding: 6px 8px;
    background: var(--red-tint);
    box-shadow: inset var(--edge) 0 0 var(--red);
  }
  .warn {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    padding: 6px 8px;
    font-size: var(--fs-sm);
    line-height: 1.45;
    color: var(--fg-3);
    background: var(--bg-2);
    box-shadow: inset var(--edge) 0 0 var(--gold);
  }
  .preview {
    position: relative;
    overflow: hidden;
    flex: none;
    align-self: center;
    max-width: 100%;
    background: #000;
    line-height: 0;
  }
  .preview img {
    display: block;
    max-width: 100%;
    max-height: 230px;
    width: auto;
    height: auto;
  }
  .box {
    position: absolute;
    border: 1.5px solid var(--mint);
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.4);
    pointer-events: none;
  }
  .box.low {
    border-color: var(--gold);
  }
  .box b {
    position: absolute;
    left: -1px;
    top: -1px;
    min-width: 15px;
    padding: 0 3px;
    font-size: 9px;
    line-height: 15px;
    text-align: center;
    color: #101212;
    background: var(--mint);
  }
  .box.low b {
    background: var(--gold);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    font-size: var(--fs-sm);
    color: var(--fg-4);
  }
  .meta .ok {
    color: var(--mint);
  }
  .meta .bad {
    color: var(--gold);
  }
  .tag {
    padding: 1px 5px;
    font-size: 10px;
    letter-spacing: 0.04em;
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding-top: 4px;
  }
  h4 {
    margin: 0;
    font-size: var(--fs-base);
    color: var(--fg-2);
  }
  h4 span {
    margin-left: 6px;
    font-size: var(--fs-sm);
    font-weight: var(--fw-normal);
    color: var(--fg-4);
  }
  .econ {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }
  .econ label {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: 4px 7px;
    padding: 7px 8px;
    font-size: var(--fs-sm);
    color: var(--fg-3);
    background: var(--bg-2);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .econ input,
  .row input,
  .row select,
  .sl select {
    min-width: 0;
    width: 100%;
    height: 28px;
    padding: 0 6px;
    font: inherit;
    font-size: var(--fs-base);
    color: var(--fg-1);
    background: var(--bg-1);
    border: 0;
    outline: 0;
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .econ input:focus,
  .row input:focus,
  .row select:focus,
  .sl select:focus {
    box-shadow: inset 0 0 0 1px var(--mint-lo);
  }
  .econ em {
    grid-column: 1 / -1;
    font-style: normal;
    font-size: 10px;
    color: var(--fg-4);
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px;
    background: var(--bg-2);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .card.low {
    box-shadow: inset var(--edge) 0 0 var(--gold), inset 0 0 0 1px var(--line);
  }
  .cardhead {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-sm);
    color: var(--fg-4);
  }
  .slot {
    color: var(--fg-2);
    font-weight: var(--fw-bold);
  }
  .kind {
    padding: 0 4px;
    color: var(--fg-3);
    background: var(--bg-4);
  }
  .manual {
    color: var(--mint);
  }
  .conf {
    margin-left: auto;
    color: var(--fg-4);
  }
  .conf.bad {
    color: var(--gold);
  }
  .del {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    color: var(--fg-4);
  }
  .del:hover {
    color: var(--red-fg);
    background: var(--bg-4);
  }
  .row {
    display: grid;
    grid-template-columns: 62px minmax(0, 1fr) 76px;
    gap: 7px;
    align-items: end;
  }
  .row label {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    font-size: 10px;
    color: var(--fg-4);
  }
  .row .nm {
    min-width: 0;
  }
  .sl select {
    padding: 0 2px;
  }
  .cands {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-sm);
    color: var(--fg-4);
  }
  .cands button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px;
    font-size: var(--fs-sm);
    color: var(--fg-2);
    background: var(--bg-4);
  }
  .cands button:hover {
    background: var(--bg-5, var(--bg-4));
  }
  .cands button em {
    font-style: normal;
    font-size: 10px;
    color: var(--fg-4);
  }
  .cands .raw {
    width: 100%;
    font-size: 10px;
    color: var(--fg-4);
    word-break: break-all;
  }
  .add {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    align-self: flex-start;
    padding: 3px 6px;
    font-size: var(--fs-sm);
    color: var(--mint);
  }
  .add:hover:not(:disabled) {
    background: var(--bg-2);
  }
  .add:disabled {
    color: var(--fg-4);
  }
  footer {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 14px;
    border-top: 1px solid var(--line);
    background: var(--bg-1);
  }
  .sp {
    flex: 1;
  }
  .ghost {
    padding: 5px 8px;
    font-size: var(--fs-base);
    color: var(--fg-3);
  }
  .ghost:hover {
    color: var(--fg-1);
  }
  .primary {
    height: 30px;
    padding: 0 12px;
    font-size: var(--fs-md);
    font-weight: var(--fw-bold);
    white-space: nowrap;
    color: var(--mint-ink);
    background: var(--mint);
  }
  .primary:hover:not(:disabled) {
    background: var(--mint-hi);
  }
  .primary:disabled {
    color: var(--fg-4);
    background: var(--bg-3);
    cursor: default;
  }
  @media (max-width: 430px) {
    .econ {
      grid-template-columns: 1fr;
    }
    .row {
      grid-template-columns: 56px minmax(0, 1fr) 68px;
    }
  }
</style>

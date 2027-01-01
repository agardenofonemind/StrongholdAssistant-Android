<!-- SPDX-License-Identifier: GPL-3.0-only | Android local placement editor -->
<script lang="ts">
  import { app } from '../lib/state.svelte'
  import { layoutOf, facePiece, movePiece, sameCell, overrides, type Layout } from '../lib/placement'
  import type { Facing, FieldCell } from '../lib/api/types'
  import { maps, melee } from '../lib/mobileBoard.json'

  let mapId = $state(maps[0].id)
  const map = $derived(maps.find(m => m.id === mapId)!)
  let layout = $state<Layout>([])
  let baseline = $state<Layout | null>(null)
  let selected = $state<FieldCell | null>(null)
  let name = $state('')
  let notice = $state('')
  const operators = $derived([...app.catalog.operators].sort((a,b) => a.name.localeCompare(b.name,'zh')))
  const current = $derived(layout.find(p => selected && sameCell(p.at,selected)))
  const arrows: Record<Facing,string> = { up:'↑', right:'→', down:'↓', left:'←' }
  const directions: Facing[] = ['up','right','down','left']
  const terrain: Record<string,string> = { G:'地面',H:'高台',T:'特殊地面',D:'防守点',S:'入口',X:'禁放',B:'整备区' }
  const cells = $derived(map.cells.flatMap((row,y) => [...row].map((kind,x) => ({
    kind, at:{zone:'board' as const, col:x-2,row:y}
  }))))
  const bench = Array.from({length:10},(_,i) => ({zone:'bench' as const,col:i+1,row:0}))
  function legal(p:Layout[number]) {
    if (p.at.zone === 'bench') return true
    const tile = map.cells[p.at.row]?.[p.at.col+2]
    return tile==='G' || tile==='T' || (tile==='H' && !melee.includes(p.unit.operator!))
  }
  const count = (pieces:Layout) => pieces.filter(p => p.at.zone === 'board').length
  // During setup each occupied cell becomes the new origin. Freeze identities only when trial begins.
  function commit(next:Layout) {
    if (!next.every(legal)) { notice='高台只能放远程干员，请检查交换双方。'; return }
    if (baseline && count(next)>count(baseline)) { notice='上阵人数不能超过原阵，请与场上干员交换。'; return }
    layout = baseline ? next : layoutOf(next.map(p => ({...p.unit,...p.at,facing:p.facing})))
    selected=null
    notice=''
  }
  function tap(at:FieldCell) {
    if (current) {
      if (sameCell(current.at,at)) { selected=null; notice=''; return }
      commit(movePiece(layout,current.unit,at))
    } else if (layout.some(p => sameCell(p.at,at))) {
      selected=at
      notice=''
    } else if (!baseline) {
      const op=operators.find(o=>o.name===name)
      if (!op) { notice='请先选择干员，再点空格。'; return }
      const unit = {...at,operator:op.name,tier:op.tier,source:'manual' as const,status:'sure' as const,candidates:[]}
      commit([...layout,...layoutOf([unit])])
    } else notice='先点要移动的干员。'
  }
  function start() {
    layout=layoutOf(layout.map(p=>({...p.unit,...p.at,facing:p.facing})))
    baseline=layout
    selected=null
    notice=''
  }
  function reset() {
    layout=baseline ?? []
    baseline=null
    selected=null
    notice=''
  }
</script>

{#snippet slot(at:FieldCell, kind:string)}
  {@const piece=layout.find(p=>sameCell(p.at,at))}
  {@const label=at.zone==='bench'?'整备区'+at.col:'第'+(at.row+1)+'行第'+(at.col+3)+'列'}
  <button class="tile" class:chosen={!!selected && sameCell(at,selected)} class:filled={!!piece}
    data-tile={kind} disabled={'XSD'.includes(kind)}
    aria-label={label+' '+terrain[kind]+' '+(piece?.unit.operator??'空')} onclick={()=>tap(at)}>
    {#if piece}{piece.unit.operator}{at.zone==='board' && piece.facing ? arrows[piece.facing]:''}
    {:else}{({H:'高',T:'特',D:'守',S:'入',G:'·',B:'+'} as Record<string,string>)[kind]??''}{/if}
  </button>
{/snippet}

<details class="trial">
  <summary>手动试摆 <small>离线棋盘 · 上阵 {count(layout)} 人</small></summary>
  <div class="panel">
    <p>仅在助手内试摆，不操作游戏。叠层和漏怪数未估算。离开本页可能清除草稿。</p>
    <select aria-label="试摆地图" bind:value={mapId} disabled={layout.length>0 || !!baseline}>
      {#each maps as m}<option value={m.id}>{m.name}</option>{/each}
    </select>
    {#if !baseline}
      <select aria-label="试摆干员" bind:value={name}>
        <option value="">选择干员后点空格</option>
        {#each operators as o}<option value={o.name}>{o.name} · {melee.includes(o.name)?'近战':'远程'}</option>{/each}
      </select>
    {/if}
    <p>{baseline?'试摆中 · 与原阵不同的干员 '+overrides(layout).length+' 名':'录入原阵 · 可重复放同名干员'}。点棋子后点目标格移动或交换，再点自身取消。</p>
    <div class="scroll">
      <div class="grid">{#each cells as c}{@render slot(c.at,c.kind)}{/each}</div>
      <div class="grid bench">{#each bench as at}{@render slot(at,'B')}{/each}</div>
    </div>
    <small>高＝高台　特＝特殊地面　下排为整备区。可横滑查看全图。</small>
    <div class="actions">
      {#if current}
        <b>{current.unit.operator}</b>
        {#if current.at.zone==='board'}
          {#each directions as dir}
            <button class:chosen={current.facing===dir} onclick={()=>commit(facePiece(layout,current!.unit,dir))}>{arrows[dir]}</button>
          {/each}
        {/if}
        {#if !baseline}<button onclick={()=>commit(layout.filter(p=>p!==current))}>移除</button>{/if}
      {/if}
    </div>
    <div role="status">{notice}</div>
    <div class="actions">
      {#if baseline}
        <button onclick={reset}>还原退出</button>
      {:else}
        <button disabled={!count(layout)} onclick={start}>以当前阵容试摆</button>
        <button disabled={!layout.length} onclick={reset}>清空棋盘</button>
      {/if}
    </div>
  </div>
</details>

<style>
  .trial{margin:8px 0;border:1px solid var(--line-soft);max-width:100%;min-width:0;contain:inline-size;font-size:14px}
  summary{padding:14px;cursor:pointer;font-weight:700}
  small{opacity:.78;font-weight:400}
  .panel{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:0 12px 14px}
  p{margin:0;line-height:1.55}
  select,button{font:inherit;color:inherit;background:transparent;border:1px solid var(--line-soft);border-radius:5px;padding:7px;min-height:40px}
  select{width:100%}
  option{color:#14252c;background:white}
  .scroll{overflow-x:auto}
  .grid{display:grid;grid-template-columns:repeat(12,minmax(43px,1fr));gap:3px;min-width:549px}
  .bench{margin-top:9px}
  .tile{min-height:46px;font-size:12px;line-height:1.1;overflow-wrap:anywhere;padding:2px;background:#608f9b30}
  .tile[data-tile=H]{background:#bc913c50}
  .tile[data-tile=T]{background:#9865bd50}
  button:disabled{opacity:.4}
  .tile:disabled{background:#8881}
  .tile.filled{background:#165965;color:white}
  button.chosen{box-shadow:inset 0 0 0 3px #efb840}
  .actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
  .actions button{min-width:40px}
  [role=status]:empty,.actions:empty{display:none}
</style>

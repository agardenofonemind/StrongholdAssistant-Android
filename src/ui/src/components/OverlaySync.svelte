<!-- SPDX-License-Identifier: GPL-3.0-only -->
<!-- Modified for the Android port on 2026-12-27 (stage 3A); see PORTING.md. -->
<script lang="ts">
  import { app } from '../lib/state.svelte'
  import { matchLineups } from '../lib/matchLineups.svelte'
  import { api } from '../lib/api'
  import { IS_ANDROID } from '../lib/platform'
  import { buildOverlaySnapshot } from '../lib/overlaySnapshot'

  // 把当前 App 状态压成很小的只读快照，交给原生 OverlayService。
  // App 根状态是唯一局势来源；原生只显示/缓存快照，不读图鉴、不自己算推荐。
  let lastJson = ''
  $effect(() => {
    if (!IS_ANDROID || !api.updateOverlaySnapshot) return
    const snapshot = buildOverlaySnapshot({
      target: app.target,
      active: app.active,
      stageIndex: app.stageIx,
      trackedOps: app.trackedOps,
      trackedEquipment: app.session.trackedEquipment,
      economy: app.match.economy ?? null,
      round: app.round,
      lineups: app.lineups,
      plan: matchLineups.plan,
      ranked: matchLineups.ranked,
      catalog: app.catalog,
      liveRecognition: app.liveRecognition,
      now: Date.now(),
    })
    const json = JSON.stringify(snapshot)
    if (json === lastJson) return
    lastJson = json
    void api.updateOverlaySnapshot(snapshot)
  })

  // 原生悬浮窗的“切换目标阵容”只回传目标 id；真正的切换、追踪更新和持久化仍在 App 里做。
  $effect(() => {
    if (!IS_ANDROID) return
    const handler = (raw: unknown) => {
      try {
        const action = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { type?: unknown; id?: unknown }
        if (action?.type === 'selectTarget' && typeof action.id === 'string') {
          const lineup = app.lineups.find((l) => l.id === action.id)
          if (lineup && app.target?.id !== lineup.id) app.setTarget(lineup.id)
        }
      } catch {
        // 畸形动作不应影响当前本局数据。
      }
    }
    ;(window as unknown as { __saOverlayAction?: (raw: unknown) => void }).__saOverlayAction = handler
    return () => {
      const w = window as unknown as { __saOverlayAction?: (raw: unknown) => void }
      if (w.__saOverlayAction === handler) delete w.__saOverlayAction
    }
  })
</script>

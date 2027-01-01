<!-- SPDX-License-Identifier: GPL-3.0-only -->
<!-- Modified for the Android port on 2026-12-28 (stage 3B); see PORTING.md. -->
<script lang="ts">
  import { api, type CapturedFrame, type ScreenCaptureStatus } from '../lib/api'
  import { createLiveFrameSource } from '../lib/frameSource'

  const FPS_OPTIONS = [1, 2, 3, 4, 5]

  let status = $state<ScreenCaptureStatus | null>(null)
  let busy = $state(false)
  let notice = $state('')
  let debug = $state(false)
  let fpsChoice = $state(1)
  let fpsInitialized = false
  let preview = $state<string | null>(null)
  let previewFrame = $state<CapturedFrame | null>(null)
  let previewBusy = $state(false)

  // 这个调试面板用真实时来源演示统一 FrameSource；它不会自动把帧交给识别算法。
  const liveSource = createLiveFrameSource({
    getLatestFrame: async () => (api.screenCaptureLatestFrame ? api.screenCaptureLatestFrame() : null),
  })

  const supported = $derived(!!status?.supported)
  const active = $derived(!!status && (status.active || status.awaitingConsent))
  const allReleased = $derived(
    !!status &&
      !status.resources.mediaProjection &&
      !status.resources.virtualDisplay &&
      !status.resources.imageReader &&
      !status.resources.surface,
  )

  $effect(() => {
    if (!api.screenCaptureStatus) return
    let stopped = false
    const tick = async () => {
      if (stopped) return
      try {
        const next = await api.screenCaptureStatus!()
        if (stopped) return
        accept(next)
      } catch (e) {
        if (!stopped) notice = (e as Error).message || '无法读取捕获状态。'
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), 1000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  })

  function accept(next: ScreenCaptureStatus) {
    status = next
    if (!fpsInitialized) {
      fpsChoice = Math.round(next.targetFps)
      fpsInitialized = true
    }
    if (!next.hasLatestFrame || !(next.state === 'capturing' || next.state === 'paused')) {
      preview = null
      previewFrame = null
    }
  }

  function clearPreview() {
    preview = null
    previewFrame = null
  }

  function toggleDebug(checked: boolean) {
    debug = checked
    if (!checked) clearPreview()
  }

  function stateLabel(s: ScreenCaptureStatus | null) {
    if (!s) return '正在检查…'
    switch (s.state) {
      case 'awaiting_consent':
        return '等待系统授权…'
      case 'starting':
        return '正在启动捕获…'
      case 'capturing':
        return '捕获中'
      case 'paused':
        return '已暂停'
      case 'stopped':
        return '已停止'
      case 'denied':
        return '未授权（拒绝或取消）'
      case 'error':
        return '错误'
      default:
        return '未开启'
    }
  }

  function reasonLabel(reason: string | null) {
    switch (reason) {
      case 'user_stop':
        return '用户停止'
      case 'system_stopped':
        return '系统共享已停止'
      case 'screen_locked':
        return '屏幕锁定'
      case 'screen_off':
        return '屏幕关闭'
      case 'service_terminated':
        return '捕获服务被终止'
      case 'start_interrupted':
        return '启动被中断'
      case 'consent_denied':
        return '拒绝或取消授权'
      case 'start_failed':
        return '启动失败'
      case 'resize_failed':
        return '捕获尺寸调整失败'
      case 'start_foreground_failed':
        return '前台服务启动失败'
      case 'invalid_consent':
        return '授权数据无效'
      case 'start_service_failed':
        return '服务启动失败'
      case 'service_destroyed':
        return '服务销毁'
      case 'resume_failed':
        return '继续捕获失败'
      default:
        return reason || '—'
    }
  }

  function clock(ms: number | null) {
    if (ms == null) return '—'
    const d = new Date(ms)
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
  }

  function run(action: () => Promise<ScreenCaptureStatus>) {
    if (busy) return
    busy = true
    notice = ''
    action()
      .then((next) => {
        accept(next)
        if (next.state === 'stopped' || next.state === 'error' || next.state === 'denied') clearPreview()
      })
      .catch((e) => {
        notice = (e as Error).message || '操作失败。'
      })
      .finally(() => {
        busy = false
      })
  }

  function start() {
    if (!api.screenCaptureStart) return
    run(() => api.screenCaptureStart!())
  }

  function pause() {
    if (!api.screenCapturePause) return
    run(() => api.screenCapturePause!())
  }

  function resume() {
    if (!api.screenCaptureResume) return
    run(() => api.screenCaptureResume!())
  }

  function stop() {
    if (!api.screenCaptureStop) return
    clearPreview()
    run(() => api.screenCaptureStop!())
  }

  function setFps(value: number) {
    if (!api.screenCaptureSetFps) return
    fpsChoice = value
    run(() => api.screenCaptureSetFps!(value))
  }

  async function loadPreview() {
    if (previewBusy || !status?.hasLatestFrame) return
    previewBusy = true
    notice = ''
    try {
      const frame = await liveSource.nextFrame()
      previewFrame = frame
      preview = frame?.image ?? null
      if (!frame) notice = '当前内存里没有最新帧。'
    } catch (e) {
      notice = (e as Error).message || '读取最新帧失败。'
    } finally {
      previewBusy = false
    }
  }
</script>

<section class="capture-panel">
  <h4>实时屏幕捕获 <small>第三阶段 3B · 仅画面来源</small></h4>
  <div class="statusrow">
    <span class="dot" class:on={status?.capturing} class:paused={status?.paused}></span>
    <b class="state">{stateLabel(status)}</b>
    {#if status?.capturing && status.width && status.height}
      <span class="meta">{status.width}×{status.height} · {status.actualFps.toFixed(1)} FPS · 帧 {status.frameNumber}</span>
    {:else if status?.paused}
      <span class="meta">暂停期间不读取新帧；继续不需要重新授权</span>
    {:else if status?.awaitingConsent}
      <span class="meta">系统对话框中选择单个应用或整个屏幕</span>
    {:else if status?.reason}
      <span class="meta">{reasonLabel(status.reason)}</span>
    {/if}
  </div>

  {#if status && !supported}
    <p class="note">当前宿主不支持 Android 实时屏幕捕获。</p>
  {:else if status}
    <div class="actions">
      {#if status.state === 'starting'}
        <button class="btn" disabled>正在启动…</button>
      {:else if status.awaitingConsent}
        <button class="btn" disabled>等待系统授权…</button>
      {:else if status.paused}
        <button class="btn main" disabled={busy} onclick={resume}>继续捕获</button>
        <button class="btn danger" disabled={busy} onclick={stop}>停止并释放</button>
      {:else if status.capturing}
        <button class="btn" disabled={busy} onclick={pause}>暂停</button>
        <button class="btn danger" disabled={busy} onclick={stop}>停止并释放</button>
      {:else}
        <button class="btn main" disabled={busy || active} onclick={start}>开启屏幕捕获</button>
      {/if}
      <label class="fpslabel">
        <span>目标频率</span>
        <select
          value={String(fpsChoice)}
          disabled={busy || !api.screenCaptureSetFps}
          onchange={(e) => setFps(Number(e.currentTarget.value))}
        >
          {#each FPS_OPTIONS as n (n)}
            <option value={String(n)}>{n} FPS</option>
          {/each}
        </select>
      </label>
    </div>
  {:else}
    <p class="note">正在读取捕获状态…</p>
  {/if}

  {#if notice}<p class="notice">{notice}</p>{/if}

  <p class="note">
    使用 Android MediaProjection；开始前由系统确认授权（Android 14+ 可优先选择单个应用）。画面只在内存里处理，最多保留最新 1 帧，
    不上传、不写入文件、不接入识别；静止画面时系统可能不产生新帧，实际 FPS 以服务统计为准。
  </p>
  <p class="note">
    暂停会释放 ImageReader/Surface 但保留当前授权；停止会释放整个投影，下次开始必须重新授权。锁屏、系统共享条停止、系统终止服务或划掉助手任务后
    不会自动重启；此时会显示为已停止，需要重新开启。没有授予通知权限时，Android 13+ 的常驻通知可能不可见，但系统共享提示和本页仍可停止。
  </p>

  <label class="dbgtoggle">
    <input type="checkbox" checked={debug} onchange={(e) => toggleDebug(e.currentTarget.checked)} />
    <span>显示开发调试信息（可关闭）</span>
  </label>

  {#if debug}
    <div class="debug">
      <div class="grid">
        <div><span>状态</span><b>{stateLabel(status)}</b></div>
        <div><span>捕获尺寸</span><b>{status?.width && status?.height ? `${status.width}×${status.height}` : '—'}</b></div>
        <div><span>旋转</span><b>{status ? `${status.rotation}°` : '—'}</b></div>
        <div><span>帧编号</span><b>{status?.frameNumber ?? '—'}</b></div>
        <div><span>目标 / 实际频率</span><b>{status ? `${status.targetFps} / ${status.actualFps.toFixed(2)} FPS` : '—'}</b></div>
        <div><span>最近帧时间</span><b>{clock(status?.lastFrameAt ?? null)}</b></div>
        <div><span>会话</span><b class="mono">{status?.sessionId ?? '—'}</b></div>
        <div><span>被共享内容可见</span><b>{status ? (status.contentVisible ? '是' : '否') : '—'}</b></div>
        <div><span>系统选择单应用</span><b>{status?.appSharing ? '支持（Android 14+）' : '不支持'}</b></div>
        <div><span>运行 / 暂停 / 等待授权</span><b>{status ? `${status.active ? '是' : '否'} / ${status.paused ? '是' : '否'} / ${status.awaitingConsent ? '是' : '否'}` : '—'}</b></div>
      </div>
      <div class="resources">
        <span class="rtitle">资源释放状态</span>
        <span class="res" class:on={status?.resources.mediaProjection}>MediaProjection {status?.resources.mediaProjection ? '占用' : '已释放'}</span>
        <span class="res" class:on={status?.resources.virtualDisplay}>VirtualDisplay {status?.resources.virtualDisplay ? '占用' : '已释放'}</span>
        <span class="res" class:on={status?.resources.imageReader}>ImageReader {status?.resources.imageReader ? '占用' : '已释放'}</span>
        <span class="res" class:on={status?.resources.surface}>Surface {status?.resources.surface ? '占用' : '已释放'}</span>
        {#if status && !status.active && allReleased}<span class="released">全部已释放</span>{/if}
      </div>
      <div class="dbgline">
        <span>原因：<b>{reasonLabel(status?.reason ?? null)}</b></span>
        <span>最近错误：<b>{status?.lastError ?? '—'}</b></span>
      </div>
      <div class="previewrow">
        <button class="btn" disabled={previewBusy || !status?.hasLatestFrame} onclick={loadPreview}>
          {previewBusy ? '读取中…' : '读取最近一帧（仅内存）'}
        </button>
        {#if previewFrame}
          <small>{previewFrame.source} · 帧 {previewFrame.frameNumber} · {previewFrame.width}×{previewFrame.height}</small>
        {/if}
      </div>
      {#if preview}
        <img class="preview" src={preview} alt="实时捕获的最近一帧（仅内存预览）" />
        <p class="note">预览只保留在当前页面内存；关闭调试、暂停、停止或离开面板后清空。</p>
      {:else}
        <p class="note">没有显示预览。可以先捕获一帧再读取；读取失败或服务停止时不会显示旧图。</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .capture-panel {
    margin-top: 14px;
  }
  h4 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 0 0 8px;
    font-size: var(--fs-md);
    color: var(--fg-1);
  }
  h4 small {
    font-size: var(--fs-sm);
    color: var(--fg-4);
  }
  .statusrow {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 26px;
    flex-wrap: wrap;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--fg-4);
    flex: none;
  }
  .dot.on {
    background: var(--mint);
    box-shadow: var(--mint-glow);
  }
  .dot.paused {
    background: var(--gold);
  }
  .state {
    color: var(--fg-1);
    font-size: var(--fs-base);
  }
  .meta {
    color: var(--fg-4);
    font-size: var(--fs-sm);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .btn {
    height: 28px;
    padding: 0 12px;
    border: 0;
    border-radius: 2px;
    font-size: var(--fs-base);
    font-weight: var(--fw-bold);
    color: var(--fg-1);
    background: var(--bg-4);
    cursor: pointer;
  }
  .btn:hover:not(:disabled) {
    background: var(--bg-5);
  }
  .btn:disabled {
    color: var(--fg-4);
    cursor: default;
  }
  .btn.main {
    color: var(--mint-ink);
    background: var(--mint);
  }
  .btn.danger {
    color: var(--red-fg);
    background: var(--bg-4);
  }
  .fpslabel {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
    color: var(--fg-4);
    font-size: var(--fs-sm);
  }
  select {
    height: 28px;
    padding: 0 6px;
    color: var(--fg-1);
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: 2px;
  }
  .note {
    margin: 8px 0 0;
    color: var(--fg-4);
    font-size: var(--fs-sm);
    line-height: 1.6;
  }
  .notice {
    margin: 8px 0 0;
    color: var(--red-fg);
    font-size: var(--fs-sm);
  }
  .dbgtoggle {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    color: var(--fg-3);
    font-size: var(--fs-sm);
    cursor: pointer;
  }
  .debug {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--line-soft);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 6px 12px;
  }
  .grid div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .grid span {
    color: var(--fg-4);
    font-size: var(--fs-xs);
  }
  .grid b {
    color: var(--fg-1);
    font-size: var(--fs-sm);
    font-weight: var(--fw-base);
    overflow-wrap: anywhere;
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-xs) !important;
  }
  .resources {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
    font-size: var(--fs-xs);
  }
  .rtitle {
    color: var(--fg-4);
  }
  .res {
    padding: 2px 6px;
    color: var(--fg-4);
    border: 1px solid var(--line-soft);
  }
  .res.on {
    color: var(--mint);
    border-color: var(--mint-lo);
  }
  .released {
    color: var(--mint);
  }
  .dbgline {
    display: flex;
    flex-direction: column;
    gap: 3px;
    margin-top: 8px;
    color: var(--fg-4);
    font-size: var(--fs-xs);
  }
  .dbgline b {
    color: var(--fg-2);
    font-weight: var(--fw-base);
    overflow-wrap: anywhere;
  }
  .previewrow {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
  }
  .previewrow small {
    color: var(--fg-4);
    font-size: var(--fs-xs);
  }
  .preview {
    display: block;
    max-width: 100%;
    margin-top: 8px;
    border: 1px solid var(--line);
    border-radius: 2px;
  }
</style>

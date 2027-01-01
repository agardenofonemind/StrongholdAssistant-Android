// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createGalleryFrameSource, createLiveFrameSource } from '../src/lib/frameSource.ts'

const IMAGE = 'data:image/png;base64,iVBORw0KGgo='

function liveFrame(n = 3) {
  return {
    source: 'live',
    image: IMAGE,
    width: 2400,
    height: 1080,
    timestamp: 1700000000000 + n,
    frameNumber: n,
    rotation: 90,
    sessionId: 'session-a',
  }
}

test('相册来源提供统一帧字段，取消不覆盖上一张，dispose 清掉内存帧', async () => {
  let calls = 0
  const source = createGalleryFrameSource({
    pickImage: async () => {
      calls += 1
      return calls === 1 ? IMAGE : null
    },
    measure: async () => ({ width: 1600, height: 900 }),
    now: () => 1234,
  })
  assert.equal(source.kind, 'gallery')
  assert.equal(await source.latestFrame(), null)
  const first = await source.nextFrame()
  assert.deepEqual(first, {
    source: 'gallery',
    image: IMAGE,
    width: 1600,
    height: 900,
    timestamp: 1234,
    frameNumber: 1,
    rotation: 0,
  })
  assert.equal(await source.nextFrame(), null)
  assert.deepEqual(await source.latestFrame(), first)
  await source.dispose()
  assert.equal(await source.latestFrame(), null)
})

test('相册来源拒绝无效尺寸，不把坏帧当可识别画面', async () => {
  const source = createGalleryFrameSource({
    pickImage: async () => IMAGE,
    measure: async () => ({ width: 0, height: 720 }),
    now: () => 1,
  })
  await assert.rejects(() => source.nextFrame(), /尺寸无效/)
  assert.equal(await source.latestFrame(), null)
})

test('实时来源只读当前最新帧，不缓存或堆积历史帧', async () => {
  let current = liveFrame(1)
  let calls = 0
  const source = createLiveFrameSource({
    getLatestFrame: async () => {
      calls += 1
      return current
    },
  })
  assert.equal(source.kind, 'live')
  const first = await source.nextFrame()
  assert.equal(first.source, 'live')
  assert.equal(first.frameNumber, 1)
  assert.equal(first.rotation, 90)
  assert.equal(first.sessionId, 'session-a')
  const second = await source.latestFrame()
  assert.equal(second.frameNumber, 1)
  current = null
  assert.equal(await source.latestFrame(), null)
  await source.dispose()
  assert.equal(calls >= 2, true)
})

test('两个来源都满足识别侧只依赖 FrameSource 的用法', async () => {
  const gallery = createGalleryFrameSource({
    pickImage: async () => IMAGE,
    measure: async () => ({ width: 800, height: 600 }),
    now: () => 5,
  })
  const live = createLiveFrameSource({ getLatestFrame: async () => liveFrame(9) })

  const describe = async (source) => {
    const f = await source.nextFrame()
    return f ? { source: f.source, w: f.width, h: f.height, n: f.frameNumber, rot: f.rotation, ts: f.timestamp } : null
  }
  assert.deepEqual(await describe(gallery), { source: 'gallery', w: 800, h: 600, n: 1, rot: 0, ts: 5 })
  const liveDesc = await describe(live)
  assert.equal(liveDesc.source, 'live')
  assert.equal(liveDesc.w, 2400)
  assert.equal(liveDesc.rot, 90)
  assert.equal(liveDesc.n, 9)
})

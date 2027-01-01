#!/usr/bin/env node
// 用上游 v1.5.0 TestData/live398 的 49 帧和 truth.tsv 复现第二阶段报告里的评估。
// 用法：node tools/evaluate-upstream.mjs /path/to/StrongholdAssistant.Tests/TestData [--details]
// 这个工具只用于开发验证；截图识别本身不依赖它。
import fs from 'node:fs'
import path from 'node:path'
import { recognizeShopScreenshot } from '../src/lib/recognition/shop.ts'
import { createOcrPair, decodeImage, encodePng } from '../tests/helpers/recognition-node.mjs'

const root = process.argv[2]
if (!root) {
  console.error('用法：node tools/evaluate-upstream.mjs <TestData 目录> [--details]')
  process.exit(2)
}
const details = process.argv.includes('--details')
const truthFile = path.join(root, 'live398', 'truth.tsv')
if (!fs.existsSync(truthFile)) {
  console.error(`找不到 ${truthFile}`)
  process.exit(2)
}
const catalog = JSON.parse(fs.readFileSync(new URL('../src/lib/standalone/catalog.json', import.meta.url), 'utf8'))
const rows = fs.readFileSync(truthFile, 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map((line) => line.split('\t'))
const parseLabel = (text) => {
  const match = text.match(/^(.*?)(\d*)$/)
  const name = match[1] === '-' || match[1] === '?' ? null : match[1]
  return { name, price: match[2] ? Number(match[2]) : null, unknown: match[1] === '?' }
}
const ocr = createOcrPair()
await ocr.init()

const result = {
  frames: 0,
  shopFrames: 0,
  nonShopFrames: 0,
  shopOpen: { tp: 0, fn: 0, fp: 0, tn: 0 },
  names: { correct: 0, unread: 0, wrong: 0, missing: 0, extraNamed: 0, extraUnnamed: 0 },
  prices: { correct: 0, wrong: 0, missing: 0, catalogFallback: 0, actualRead: 0 },
  round: { total: 0, correct: 0, wrong: 0 },
  money: { total: 0, correct: 0, wrong: 0 },
  allowedUnknownFrames: [],
  framesWithErrors: [],
}
for (const row of rows) {
  const id = row[0]
  const truthRound = Number(row[2])
  const truthMoney = Number(row[4])
  const truthCards = row[8].split(' ').map(parseLabel)
  const isShop = truthCards.some((card) => card.name !== null)
  if (row[11]?.includes('允许未知')) result.allowedUnknownFrames.push(id)
  const image = decodeImage(path.join(root, 'live398', `${id}.jpg`))
  const reading = await recognizeShopScreenshot(image, {
    nameOcr: ocr.nameOcr,
    digitOcr: ocr.digitOcr,
    encodePng,
    catalog,
    onProgress: () => {},
  })
  result.frames++
  if (isShop) {
    result.shopFrames++
    if (reading.shopOpen) result.shopOpen.tp++
    else result.shopOpen.fn++
  } else {
    result.nonShopFrames++
    if (reading.shopOpen) result.shopOpen.fp++
    else result.shopOpen.tn++
  }

  const bySlot = new Map(reading.cards.map((card) => [card.slot, card]))
  for (let slot = 0; slot < 6; slot++) {
    const truth = truthCards[slot] ?? { name: null, price: null, unknown: false }
    const card = bySlot.get(slot)
    if (truth.name) {
      if (!card) {
        result.names.missing++
        if (truth.price !== null) result.prices.missing++
      } else {
        if (card.name === truth.name) result.names.correct++
        else if (card.name === null) result.names.unread++
        else result.names.wrong++
        if (truth.price !== null) {
          if (card.price === null) result.prices.missing++
          else if (card.price === truth.price) result.prices.correct++
          else result.prices.wrong++
        }
      }
    } else if (card) {
      if (card.name) result.names.extraNamed++
      else result.names.extraUnnamed++
    }
    if (card) {
      if (card.priceFromCatalog) result.prices.catalogFallback++
      else if (card.price !== null) result.prices.actualRead++
    }
  }

  if (Number.isFinite(truthRound) && truthRound > 0) {
    result.round.total++
    if (reading.economy.round === truthRound) result.round.correct++
    else result.round.wrong++
  }
  if (Number.isFinite(truthMoney)) {
    result.money.total++
    if (reading.economy.money === truthMoney) result.money.correct++
    else result.money.wrong++
  }
  if (details && (reading.cards.length || reading.shopOpen)) {
    result.framesWithErrors.push({
      id,
      screen: row[1],
      shopOpen: reading.shopOpen,
      round: reading.economy.round,
      money: reading.economy.money,
      cards: reading.cards.map((card) => ({ slot: card.slot, name: card.name, price: card.price, priceFromCatalog: card.priceFromCatalog })),
    })
  }
}
console.log(JSON.stringify(result, null, 2))
await ocr.terminate()

#!/usr/bin/env node
/**
 * FILE: tools/ebt-judge/score.mjs
 * PURPOSE: Score the label files `run.mjs` writes: agreement between raters (Fleiss κ,
 *          Krippendorff α on codes and on families), each rater's run-to-run stability
 *          (Cohen κ), the consensus label per item, and the items with no majority.
 *          Run 1 of each rater votes; run 2 only measures stability. Optional comparison
 *          files (`--compare dir`) are scored against the consensus without voting.
 *
 *   node tools/ebt-judge/score.mjs --labels <dir> [--compare <dir>] [--json out.json]
 *
 * No dependencies. Pure helpers are exported for the test.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const FAMILY = {
  ack: 'T', wait: 'T', con: 'T', reg: 'R', dup: 'R', exp: 'R', mis: 'R',
  dead: 'F', void: 'F', lang: 'W', hab: 'B', body: 'B', other: 'O', none: 'N',
}
export const toFamily = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, FAMILY[v]]))

/** Cohen's κ for two {item: label} maps, over the items both labelled. */
export function cohen(a, b) {
  const keys = Object.keys(a).filter((k) => k in b)
  const n = keys.length
  if (!n) return null
  let agree = 0
  const ca = {}
  const cb = {}
  for (const k of keys) {
    if (a[k] === b[k]) agree++
    ca[a[k]] = (ca[a[k]] ?? 0) + 1
    cb[b[k]] = (cb[b[k]] ?? 0) + 1
  }
  const po = agree / n
  let pe = 0
  for (const c of Object.keys(ca)) pe += (ca[c] / n) * ((cb[c] ?? 0) / n)
  return pe === 1 ? 1 : (po - pe) / (1 - pe)
}

/** Fleiss' κ for {item: [label per rater]} with the same number of raters per item. */
export function fleiss(table) {
  const rows = Object.values(table).filter((r) => r.length >= 2)
  if (!rows.length) return null
  const m = rows[0].length
  const usable = rows.filter((r) => r.length === m)
  const N = usable.length
  const totals = {}
  let pBar = 0
  for (const r of usable) {
    const counts = {}
    for (const l of r) counts[l] = (counts[l] ?? 0) + 1
    let s = 0
    for (const [l, c] of Object.entries(counts)) {
      s += c * (c - 1)
      totals[l] = (totals[l] ?? 0) + c
    }
    pBar += s / (m * (m - 1))
  }
  pBar /= N
  let pe = 0
  for (const c of Object.values(totals)) pe += (c / (N * m)) ** 2
  return pe === 1 ? 1 : (pBar - pe) / (1 - pe)
}

/** Krippendorff's α (nominal) for {item: [labels]}; items with fewer than 2 labels are skipped. */
export function krippendorff(table) {
  const rows = Object.values(table).filter((r) => r.length >= 2)
  const o = {}
  let n = 0
  for (const r of rows) {
    const m = r.length
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < m; j++) {
        if (i === j) continue
        const key = `${r[i]}|${r[j]}`
        o[key] = (o[key] ?? 0) + 1 / (m - 1)
      }
    }
    n += m
  }
  const nc = {}
  for (const [key, v] of Object.entries(o)) {
    const c = key.split('|')[0]
    nc[c] = (nc[c] ?? 0) + v
  }
  let doSum = 0
  for (const [key, v] of Object.entries(o)) {
    const [a, b] = key.split('|')
    if (a !== b) doSum += v
  }
  let deSum = 0
  const cats = Object.keys(nc)
  for (const a of cats) for (const b of cats) if (a !== b) deSum += nc[a] * nc[b]
  if (!deSum) return 1
  return 1 - ((n - 1) * doSum) / deSum
}

/** Majority label per item; null when no label has a strict majority of votes. */
export function consensus(table) {
  const out = {}
  for (const [k, labels] of Object.entries(table)) {
    const counts = {}
    for (const l of labels) counts[l] = (counts[l] ?? 0) + 1
    const [best, c] = Object.entries(counts).sort((x, y) => y[1] - x[1])[0]
    out[k] = c > labels.length / 2 ? best : null
  }
  return out
}

function loadDir(dir) {
  const raters = {}
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const d = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    const labels = Object.fromEntries(d.labels.map((r) => [r.no, r.primary]))
    raters[d.rater] ??= {}
    raters[d.rater][d.run] = labels
  }
  return raters
}

const f2 = (x) => (x == null ? 'n/a' : x.toFixed(2))

function main() {
  const { values: a } = parseArgs({ options: { labels: { type: 'string' }, compare: { type: 'string' }, json: { type: 'string' } } })
  if (!a.labels) throw new Error('--labels is required')
  const raters = loadDir(resolve(a.labels))
  const names = Object.keys(raters).sort()
  const voters = names.filter((r) => raters[r][1])
  const items = [...new Set(voters.flatMap((r) => Object.keys(raters[r][1])))]
  const table = {}
  for (const it of items) table[it] = voters.map((r) => raters[r][1][it]).filter(Boolean)
  const famTable = Object.fromEntries(Object.entries(table).map(([k, v]) => [k, v.map((l) => FAMILY[l])]))
  const cons = consensus(table)
  const consLabels = Object.fromEntries(Object.entries(cons).filter(([, v]) => v))
  const result = {
    raters: voters,
    items: items.length,
    fleiss_codes: fleiss(table),
    fleiss_families: fleiss(famTable),
    alpha_codes: krippendorff(table),
    alpha_families: krippendorff(famTable),
    stability: Object.fromEntries(voters.filter((r) => raters[r][2]).map((r) => [r, cohen(raters[r][1], raters[r][2])])),
    pairwise: Object.fromEntries(voters.flatMap((x, i) => voters.slice(i + 1).map((y) => [`${x} ~ ${y}`, cohen(raters[x][1], raters[y][1])]))),
    no_majority: Object.entries(cons).filter(([, v]) => !v).map(([k]) => Number(k)).sort((x, y) => x - y),
    distribution: Object.values(consLabels).reduce((acc, l) => ({ ...acc, [l]: (acc[l] ?? 0) + 1 }), {}),
    compared: {},
  }
  if (a.compare) {
    const other = loadDir(resolve(a.compare))
    for (const [r, runs] of Object.entries(other)) {
      result.compared[r] = {
        vs_consensus_codes: cohen(runs[1], consLabels),
        vs_consensus_families: cohen(toFamily(runs[1]), toFamily(consLabels)),
        stability: runs[2] ? cohen(runs[1], runs[2]) : null,
      }
    }
  }
  console.log(`raters: ${voters.join(', ')}  items: ${items.length}  no majority: ${result.no_majority.length}`)
  console.log(`Fleiss κ codes ${f2(result.fleiss_codes)}  families ${f2(result.fleiss_families)}  α codes ${f2(result.alpha_codes)}  families ${f2(result.alpha_families)}`)
  for (const [r, k] of Object.entries(result.stability)) console.log(`  run-to-run ${r}: ${f2(k)}`)
  for (const [r, c] of Object.entries(result.compared)) {
    console.log(`  compared ${r}: codes ${f2(c.vs_consensus_codes)} families ${f2(c.vs_consensus_families)} run-to-run ${f2(c.stability)}`)
  }
  if (a.json) writeFileSync(a.json, JSON.stringify(result, null, 1))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

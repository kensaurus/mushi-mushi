/**
 * The lists of upkeep (ADR 0161, ADR 0162) are gate_runs and gate_findings rows of gates of their own, often hundreds.
 * They are work somebody may do, not problems: they must raise no count, badge, score or notice.
 *
 * Every read of the two tables in the Edge Functions therefore names its gate, reads rows of a run or a
 * finding it already has, or leaves both gates out. A new read that does none of these fails here.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CI_UPKEEP_GATE, GATE_IDS, UPKEEP_GATE } from '../../supabase/functions/_shared/gate-ids.ts'

const ROOT = resolve(__dirname, '../../supabase/functions')
const FILES = readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/test/i.test(f))

interface Read { place: string; chain: string }

/** The calls chained behind each `.from(…)` of a table, without those that `skip` names. */
function reads(from: RegExp, skip: RegExp): Read[] {
  const out: Read[] = []
  for (const f of FILES) {
    const text = readFileSync(resolve(ROOT, f), 'utf8').replace(/^[ \t]*\/\/.*$/gm, '')
    for (const m of text.matchAll(from)) {
      let at = m.index + m[0].length
      for (;;) {
        const call = /^\s*\.\w+(?:<[^(]*>)?\(/.exec(text.slice(at))
        if (!call) break
        let depth = 1
        at += call[0].length
        while (depth > 0) { const ch = text[at++]; if (ch === '(') depth++; else if (ch === ')') depth-- }
      }
      const chain = text.slice(m.index + m[0].length, at)
      if (skip.test(chain)) continue
      out.push({ place: `${relative(ROOT, resolve(ROOT, f)).replace(/\\/g, '/')}:${text.slice(0, m.index).split('\n').length}`, chain })
    }
  }
  return out
}

const NAMED = /\.(?:eq|in)\(\s*'(?:gate|gate_runs\.gate)'/
const OF_ONE_RUN = /\.(?:eq|in)\(\s*'(?:gate_run_id|id)'/
/** Only upkeep's rows have a finding_key. */
const ONLY_UPKEEP = /\.not\(\s*'finding_key',\s*'is',\s*null\s*\)/
const LEFT_OUT = ['UPKEEP_GATE', 'CI_UPKEEP_GATE'].map((g) => new RegExp(`\\.neq\\(\\s*'(?:gate|gate_runs\\.gate)',\\s*${g}\\s*\\)`))

describe('upkeep lists stay apart from the checks', () => {
  const all = reads(/\.from\('gate_(?:runs|findings)'\)/g, /^\s*\.(?:insert|update|upsert|delete)\(/)
  it('finds the reads', () => {
    expect(all.length).toBeGreaterThan(40)
  })
  it('no read takes every gate without leaving upkeep out', () => {
    expect(all.filter((r) => !NAMED.test(r.chain) && !OF_ONE_RUN.test(r.chain) && !ONLY_UPKEEP.test(r.chain) && !LEFT_OUT.every((l) => l.test(r.chain))).map((r) => r.place)).toEqual([])
  })
  it('upkeep is not one of the checks whose newest runs are counted', () => {
    expect(GATE_IDS as readonly string[]).not.toContain(UPKEEP_GATE)
    expect(GATE_IDS as readonly string[]).not.toContain(CI_UPKEEP_GATE)
  })
  it('every step on skill runs says which kind it means, or names one run', () => {
    const runs = reads(/\.from\('skill_runs'\)/g, /^\s*\.insert\(/)
    expect(runs.length).toBeGreaterThan(8)
    expect(runs.filter((r) => !/\.eq\(\s*'(?:kind|id)'/.test(r.chain)).map((r) => r.place)).toEqual([])
  })
})

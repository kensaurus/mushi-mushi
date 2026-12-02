/**
 * FILE: packages/server/src/__tests__/published-default-prompts.test.ts
 * PURPOSE: Prompt Lab shows and clones the published text of a global default
 *          prompt (_shared/published-default-prompts.ts), never the stored
 *          row. "Published" means: the literal the latest migration writes for
 *          that stage and version, which is what a fresh install holds. This
 *          test reads each literal from its migration and requires the entry
 *          to equal it, so an edit on either side fails here.
 *
 *          20261202260100 moves nine defaults to the wording the hosted
 *          service runs, but only where a row still holds the earlier seed
 *          text (matched by md5), so an operator's edit survives. The md5
 *          guards are checked against those earlier literals here; the
 *          migration's behaviour on a fresh, a hosted and an edited database
 *          was run on bare Postgres before it landed.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  PUBLISHED_DEFAULT_PROMPT_KEYS,
  publishedDefaultPrompt,
} from '../../supabase/functions/_shared/published-default-prompts.ts'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const SEED = '20260418002000_phase1_backfill_seed.sql'
const EXPANSION = '20260422110000_prompt_registry_expansion.sql'
const V3 = '20260423050000_seed_stage2_v3_visual_layout.sql'
const MANAGED = '20260511120200_seed_managed_prompts.sql'
const RECONCILE = '20261202260100_publish_hosted_default_prompts.sql'
const SIX = ['judge', 'intelligence', 'fix', 'nl_plan', 'nl_summary', 'synthetic']

/** stage/version → the latest migration that writes its text, and the text right before the literal. */
const SOURCES: Array<[string, string, RegExp]> = [
  ['stage2/v1-baseline', SEED, /\('stage2', 'v1-baseline',/],
  ['stage2/v2-experiment', SEED, /\('stage2', 'v2-experiment',/],
  ['stage2/v3-visual-layout', V3, /'stage2',\s*'v3-visual-layout',/],
  // 20261202260100 publishes the hosted wording and repeats the stage1 step.
  ...['stage1/v1-baseline', 'stage1/v2-experiment', ...SIX.map((s) => `${s}/v1-baseline`), 'inventory-propose/v1', 'sentinel/v1'].map(
    (k): [string, string, RegExp] => {
      const [s, v] = k.split('/')
      return [k, RECONCILE, new RegExp(`\\('${s}', '${v}', '[0-9a-f]{32}',`)]
    },
  ),
  ...SIX.map((s): [string, string, RegExp] => [`${s}/v2-experiment`, RECONCILE, new RegExp(`\\('${s}', 'v2-experiment',(?= \\$p\\$)`)]),
]

/** Each guarded update in 20261202260100: the text it expects to replace, as an earlier seed wrote it. */
const REPLACES: Array<[string, string, RegExp]> = [
  ['stage1/v1-baseline', SEED, /\('stage1', 'v1-baseline',/],
  ['stage1/v2-experiment', SEED, /\('stage1', 'v2-experiment',/],
  ...SIX.map((s): [string, string, RegExp] => [`${s}/v1-baseline`, EXPANSION, new RegExp(`'${s}', 'v1-baseline',`)]),
  ['inventory-propose/v1', MANAGED, /'inventory-propose',\s*'v1',/],
  ['sentinel/v1', MANAGED, /'sentinel',\s*'v1',/],
]

/** The SQL string literal ('…' with '' escapes, or $tag$…$tag$) right after a unique anchor. */
function literalAfter(sql: string, anchor: RegExp): string {
  const hits = [...sql.matchAll(new RegExp(anchor.source, 'g'))]
  expect(hits, `anchor ${anchor} must occur exactly once`).toHaveLength(1)
  let i = hits[0].index! + hits[0][0].length
  while (/\s/.test(sql[i])) i++
  const dollar = /^\$([A-Za-z_]*)\$/.exec(sql.slice(i))
  if (dollar) {
    const start = i + dollar[0].length
    return sql.slice(start, sql.indexOf(dollar[0], start))
  }
  expect(sql[i], `a string literal follows ${anchor}`).toBe("'")
  let out = ''
  for (let j = i + 1; j < sql.length; j++) {
    if (sql[j] === "'") {
      if (sql[j + 1] !== "'") return out
      j++
    }
    out += sql[j]
  }
  throw new Error(`unterminated literal after ${anchor}`)
}

describe('published default prompts', () => {
  it('lists exactly the defaults the seed migrations publish', () => {
    expect([...PUBLISHED_DEFAULT_PROMPT_KEYS].sort()).toEqual(SOURCES.map(([k]) => k).sort())
  })

  it.each(SOURCES)('%s equals the literal in %s', (key, file, anchor) => {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/\r\n/g, '\n')
    const [stage, version] = key.split('/')
    const text = publishedDefaultPrompt(stage, version)
    expect(text).not.toBeNull()
    expect(text!.length).toBeGreaterThan(50)
    expect(text).toBe(literalAfter(sql, anchor))
  })

  // A wrong md5 would leave a fresh install on the old text while the map
  // claims the new one.
  it.each(REPLACES)('20261202260100 replaces %s only where it holds the text %s wrote', (key, file, anchor) => {
    const [stage, version] = key.split('/')
    const earlier = literalAfter(readFileSync(join(MIGRATIONS, file), 'utf8').replace(/\r\n/g, '\n'), anchor)
    const reconcile = readFileSync(join(MIGRATIONS, RECONCILE), 'utf8')
    const row = new RegExp(`\\('${stage}', '${version}', '([0-9a-f]{32})',`).exec(reconcile)
    expect(row, `${key} has a guarded update`).not.toBeNull()
    expect(row![1]).toBe(createHash('md5').update(earlier, 'utf8').digest('hex'))
    expect(earlier).not.toBe(publishedDefaultPrompt(stage, version))
  })

  it('the helm copy of 20261202260100 is identical', () => {
    const helm = resolve(__dirname, '../../../../deploy/helm/migrations', RECONCILE)
    expect(readFileSync(helm, 'utf8')).toBe(readFileSync(join(MIGRATIONS, RECONCILE), 'utf8'))
  })

  it('publishes nothing for an unknown stage or version', () => {
    expect(publishedDefaultPrompt('fix', 'v1-baseline-auto-20261202')).toBeNull()
    expect(publishedDefaultPrompt('modernizer', 'v1-baseline')).toBeNull()
    expect(publishedDefaultPrompt('toString', '')).toBeNull()
  })
})

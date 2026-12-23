/**
 * FILE: packages/server/src/__tests__/fix-context-pinned-and-playbook.test.ts
 * PURPOSE: Two follow-ups to the native config check (ADR 0086) in the fix
 *          agent's context (2026-12-02):
 *          - A native_config report's config file seeds the repo map. The
 *            pin after the map (pinContextCandidate) only puts the config
 *            first; the code that wires the plugin from it (a native-bridge
 *            helper importing capacitor.config) was never found, because
 *            nothing the report quotes points at it.
 *          - The native error playbook counts inside the context byte budget,
 *            at most a tenth like the repo map, instead of on top of it.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildFullFileContext,
  FULL_CONTEXT_LIMITS,
  nativeConfigPath,
  pinContextCandidate,
  rankContextCandidates,
  type CandidateSources,
} from '../../supabase/functions/_shared/fix-context.ts'
import type { BaseFileState } from '../../supabase/functions/_shared/fix-file-guard.ts'
import { rankRepoMap, withRepoMapNeighbours, type RepoGraph } from '../../supabase/functions/_shared/repo-map.ts'

const CONFIG = 'capacitor.config.ts'
const BRIDGE = 'src/lib/native-bridge/google-signin.ts'
const WHY = 'the config file the Mushi Mushi check flagged'
const report = { source: 'native_config', environment: { configPath: CONFIG, pluginId: 'GoogleAuth', key: 'serverClientId' } }

/** `[a, b]` = a imports b. */
function graphOf(imports: Array<[string, string]>): RepoGraph {
  const paths = [...new Set(imports.flat())]
  const at = new Map(paths.map((p, i) => [p, i]))
  return { paths, edges: imports.flatMap(([a, b]) => [at.get(a)!, at.get(b)!]) }
}

// GLOT-IT-EC's shape: the report's text is found in two screens, RAG finds
// auth screens, and the config is read by one native-bridge helper that
// nothing the report names imports.
const screens = Array.from({ length: 6 }, (_, i) => `src/auth/screen-${i}.tsx`)
const graph = graphOf([
  ['src/app/login/page.tsx', 'src/components/error-banner.tsx'],
  ['src/app/login/page.tsx', 'src/lib/api.ts'],
  ['src/components/error-banner.tsx', 'src/lib/format.ts'],
  ...screens.map((s): [string, string] => [s, 'src/components/error-banner.tsx']),
  [BRIDGE, CONFIG],
  ['src/hooks/use-google-sign-in.ts', BRIDGE],
])
const sources: CandidateSources = {
  literalHits: new Map([
    ['src/components/error-banner.tsx', ['Something went wrong']],
    ['src/app/login/page.tsx', ['Something went wrong']],
  ]),
  framePaths: [],
  rag: screens.map((filePath, i) => ({ filePath, preview: 'x', similarity: 0.8 - i / 100 })),
}

/** The fix worker's order: rank with the pin, add map neighbours, pin first again. */
function contextOrder(pinnedPaths: CandidateSources['pinnedPaths']) {
  const evidence = rankContextCandidates({ ...sources, pinnedPaths })
  const ranking = rankRepoMap(graph, evidence)
  return { evidence, ranking, candidates: pinContextCandidate(withRepoMapNeighbours(evidence, ranking), CONFIG, WHY) }
}

describe('a pinned path seeds the repo map', () => {
  it('without the seed, the helper that reads the config never joins the context', () => {
    const { ranking, candidates } = contextOrder([])
    expect(ranking.ranked.some((r) => r.path === BRIDGE)).toBe(false)
    expect(candidates[0].path).toBe(CONFIG) // the pin alone still puts the config first
    expect(candidates.some((c) => c.path === BRIDGE)).toBe(false)
  })

  it('with it, the helper ranks first on the map and is read with the config', () => {
    const { ranking, candidates } = contextOrder([{ path: nativeConfigPath(report)!, why: WHY }])
    expect(ranking.ranked[0].path).toBe(BRIDGE)
    expect(ranking.via.get(BRIDGE)).toEqual({ path: CONFIG, relation: 'imports' })
    const read = candidates.slice(0, FULL_CONTEXT_LIMITS.maxFiles).map((c) => c.path)
    expect(read[0]).toBe(CONFIG)
    expect(read).toContain(BRIDGE)
  })
})

describe('rankContextCandidates pinnedPaths', () => {
  it('puts pinned paths first in the given order, ahead of three literal hits', () => {
    const ranked = rankContextCandidates({
      literalHits: new Map([['src/app/login/page.tsx', ['a', 'b', 'c']]]),
      framePaths: [],
      rag: [],
      pinnedPaths: [
        { path: CONFIG, why: WHY },
        { path: 'android/app/src/main/res/values/strings.xml', why: 'second' },
      ],
    })
    expect(ranked.map((c) => c.path)).toEqual([CONFIG, 'android/app/src/main/res/values/strings.xml', 'src/app/login/page.tsx'])
    expect(ranked[0].pinned).toBe(WHY)
  })

  it('merges with other evidence for the same path, once, and normalises the path', () => {
    const ranked = rankContextCandidates({
      literalHits: new Map([[CONFIG, ['serverClientId']]]),
      framePaths: [],
      rag: [],
      pinnedPaths: [
        { path: `./${CONFIG}`, why: WHY },
        { path: CONFIG, why: 'duplicate' },
      ],
    })
    expect(ranked).toHaveLength(1)
    expect(ranked[0]).toMatchObject({ path: CONFIG, literals: ['serverClientId'], pinned: WHY })
  })

  it("drops a path another linked repo owns", () => {
    const ranked = rankContextCandidates({
      literalHits: new Map(),
      framePaths: [],
      rag: [],
      attribute: (p) => (p.startsWith('backend/') ? 'other' : 'target'),
      pinnedPaths: [{ path: 'backend/capacitor.config.ts', why: WHY }],
    })
    expect(ranked).toEqual([])
  })
})

describe('the native playbook counts inside the context budget', () => {
  const file = 'x'.repeat(950) + '\n'
  const candidates = rankContextCandidates({
    literalHits: new Map(),
    framePaths: ['src/a.ts', 'src/b.ts'],
    rag: [],
  })
  const readFile = async (): Promise<BaseFileState> => ({ kind: 'exists', contents: file })
  const playbook = ['## Known native error: ApiException 10', ...Array.from({ length: 40 }, (_, i) => `${i + 1}. check ${'y'.repeat(40)}`)].join('\n')

  it('its bytes leave less room for files', async () => {
    // 2,000 bytes: both 951-byte files fit alone (1,902); with a 188-byte playbook the second does not.
    const small = playbook.split('\n').slice(0, 4).join('\n')
    const without = await buildFullFileContext(candidates, readFile, { maxTotalBytes: 2_000 })
    expect(without.outcomes.map((o) => o.shown)).toEqual(['full', 'full'])
    const withIt = await buildFullFileContext(candidates, readFile, { maxTotalBytes: 2_000, playbook: small })
    expect(withIt.playbook).toBe(small)
    expect(withIt.playbookBytes).toBe(new TextEncoder().encode(small).length)
    expect(withIt.outcomes[1].shown).not.toBe('full')
    expect(withIt.outcomes[1].reason).toContain('total context cap')
  })

  it('takes at most a tenth of the budget, cut at a line end with a note', async () => {
    const ctx = await buildFullFileContext(candidates, readFile, { maxTotalBytes: 10_000, playbook })
    expect(new TextEncoder().encode(playbook).length).toBeGreaterThan(1_000)
    expect(ctx.playbookBytes).toBeLessThanOrEqual(1_000)
    expect(ctx.playbook.startsWith('## Known native error: ApiException 10\n1. check')).toBe(true)
    expect(ctx.playbook.endsWith('\n(The rest is cut to fit the context budget.)')).toBe(true)
    // Whole lines only.
    for (const line of ctx.playbook.split('\n').slice(1, -1)) expect(line).toMatch(/^\d+\. check y{40}$/)
  })

  it('is empty when there is none', async () => {
    const ctx = await buildFullFileContext(candidates, readFile)
    expect(ctx.playbook).toBe('')
    expect(ctx.playbookBytes).toBe(0)
  })
})

describe('fix-worker wiring', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')

  it('seeds the map with the config path and still pins it after the map', () => {
    const rank = src.indexOf('pinnedPaths: configPath ? [{ path: configPath, why: configWhy, anyScope: configPath === scanPath }] : []')
    const map = src.indexOf('candidates = withRepoMapNeighbours(evidence, ranking)')
    const pin = src.indexOf('candidates = pinContextCandidate(candidates, configPath, configWhy)')
    expect(rank).toBeGreaterThan(0)
    expect(map).toBeGreaterThan(rank)
    expect(pin).toBeGreaterThan(map)
  })

  it('hands the playbook to the context budget and prompts with the fitted text', () => {
    expect(src).toMatch(/nativePlaybook: await nativePlaybookForReport\(db, report, \{ quoteEvidence: true \}\),\n\s+\}\);/)
    expect(src).toContain("playbook: args.nativePlaybook ?? ''")
    expect(src).toMatch(/base \? \{ branch: base\.branch, sha: base\.sha \} : null,\n\s+fullContext\.playbook,\n\s+agentNotice,\n\s+\);/)
  })
})

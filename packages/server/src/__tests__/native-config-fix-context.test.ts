/**
 * FILE: packages/server/src/__tests__/native-config-fix-context.test.ts
 * PURPOSE: A native_config report (ADR 0086) is fixed in the config file the
 *          check read. Nothing the fix context searches for points there: the
 *          report text names the plugin and the key, the stack (when there is
 *          one) is the sign-in code, and RAG finds the screens. These tests
 *          pin that the config file is context file #1, after the repo map
 *          has re-sorted, and that the fix worker wires it in.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  buildFullFileContext,
  nativeConfigPath,
  pinContextCandidate,
  rankContextCandidates,
} from '../../supabase/functions/_shared/fix-context.ts'
import type { BaseFileState } from '../../supabase/functions/_shared/fix-file-guard.ts'
import { withRepoMapNeighbours } from '../../supabase/functions/_shared/repo-map.ts'

const CONFIG = 'capacitor.config.ts'
const report = {
  source: 'native_config',
  environment: { configPath: CONFIG, pluginId: 'GoogleAuth', key: 'serverClientId', platforms: ['android'] },
}

describe('nativeConfigPath', () => {
  it('returns the checked config file for a native_config report', () => {
    expect(nativeConfigPath(report)).toBe(CONFIG)
    expect(nativeConfigPath({ ...report, environment: { configPath: './apps/app/capacitor.config.json' } })).toBe(
      'apps/app/capacitor.config.json',
    )
  })

  it('is null for any other source, and for a missing or unsafe path', () => {
    expect(nativeConfigPath({ ...report, source: 'sentry' })).toBeNull()
    expect(nativeConfigPath({ environment: report.environment })).toBeNull()
    expect(nativeConfigPath({ source: 'native_config', environment: null })).toBeNull()
    expect(nativeConfigPath({ source: 'native_config', environment: { configPath: 42 } })).toBeNull()
    for (const bad of ['', '../secrets/capacitor.config.ts', 'apps/../../x.ts', 'C:/repo/capacitor.config.ts', 'apps//x.ts']) {
      expect(nativeConfigPath({ source: 'native_config', environment: { configPath: bad } })).toBeNull()
    }
  })
})

describe('the config file is context file #1', () => {
  // GLOT-IT-EC's shape: the report quotes "Something went wrong" (found in
  // many screens), the stack is the sign-in hook, RAG finds auth screens, and
  // the repo map adds their neighbours. capacitor.config.ts is in none of it.
  const evidence = rankContextCandidates({
    literalHits: new Map([
      ['src/components/error-banner.tsx', ['Something went wrong']],
      ['src/app/login/page.tsx', ['Something went wrong']],
    ]),
    framePaths: ['src/hooks/use-google-sign-in.ts'],
    rag: Array.from({ length: 6 }, (_, i) => ({ filePath: `src/auth/screen-${i}.tsx`, preview: 'x', similarity: 0.8 - i / 100 })),
  })
  const ranking = {
    ranked: [
      { path: 'src/lib/native-bridge/google-signin.ts', score: 1 },
      { path: 'src/lib/auth.ts', score: 0.5 },
    ],
    via: new Map([
      ['src/lib/native-bridge/google-signin.ts', { path: 'src/hooks/use-google-sign-in.ts', relation: 'imported by' as const }],
    ]),
    maxBoost: 1.5,
  }

  it('without the pin, the scored list never reaches it', () => {
    const scored = withRepoMapNeighbours(evidence, ranking)
    expect(scored.length).toBeGreaterThan(8)
    expect(scored.some((c) => c.path === CONFIG)).toBe(false)
  })

  it('pinned after the repo map, it is read first and labelled', async () => {
    const candidates = pinContextCandidate(withRepoMapNeighbours(evidence, ranking), nativeConfigPath(report)!, 'the config file the Mushi Mushi check flagged')
    expect(candidates[0].path).toBe(CONFIG)
    // Nothing the search found is lost; it moves down one place.
    expect(candidates.slice(1).map((c) => c.path)).toEqual(withRepoMapNeighbours(evidence, ranking).map((c) => c.path))

    const readFile = vi.fn(async (path: string): Promise<BaseFileState> => ({
      kind: 'exists',
      contents: path === CONFIG ? "plugins: {\n  GoogleAuth: { serverClientId: 'fake.apps.googleusercontent.com' },\n}\n" : 'x\n',
    }))
    const ctx = await buildFullFileContext(candidates, readFile, { maxFiles: 8 })
    expect(readFile.mock.calls[0][0]).toBe(CONFIG)
    expect(ctx.outcomes[0]).toEqual({ path: CONFIG, shown: 'full' })
    expect(ctx.text.startsWith(`--- ${CONFIG} (full file, 3 lines; the config file the Mushi Mushi check flagged) ---`)).toBe(true)
  })

  it('an existing candidate keeps its signals and is never dropped for an unverified literal', async () => {
    const withConfig = rankContextCandidates({
      literalHits: new Map([
        ['src/app/login/page.tsx', ['Something went wrong']],
        [CONFIG, ['serverClientId']],
      ]),
      framePaths: [],
      rag: [],
    })
    const pinned = pinContextCandidate(withConfig, CONFIG, 'flagged')
    expect(pinned.map((c) => c.path)).toEqual([CONFIG, 'src/app/login/page.tsx'])
    expect(pinned[0].literals).toEqual(['serverClientId'])
    expect(pinned).toHaveLength(2)

    // The search said the file contains the key; the base branch no longer
    // does (renamed). An unpinned file would be dropped; the pinned one shows.
    const ctx = await buildFullFileContext(pinned, async () => ({ kind: 'exists', contents: 'plugins: {}\n' }))
    expect(ctx.outcomes[0]).toEqual({ path: CONFIG, shown: 'full' })
  })
})

describe('fix-worker wiring', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')

  it('loads the report source and pins after the repo map re-sorts', () => {
    // The report columns live in one constant since ADR 0111 (the lead and each combined report read them).
    expect(src).toMatch(/const REPORT_FIX_COLUMNS =\s*'id, source, /)
    expect(src).toContain('.select(REPORT_FIX_COLUMNS)')
    const repoMap = src.indexOf('candidates = withRepoMapNeighbours(evidence, ranking)')
    const pin = src.indexOf('candidates = pinContextCandidate(candidates, configPath,')
    const build = src.indexOf('await buildFullFileContext(candidates, readFile')
    expect(repoMap).toBeGreaterThan(0)
    expect(pin).toBeGreaterThan(repoMap)
    expect(build).toBeGreaterThan(pin)
    // Only into the target repo: another linked repo's path is never read, except the file an
    // AI and agents scan read from this repo itself (ADR 0101).
    expect(src).toContain("if (configPath && (configPath === scanPath || attribute(configPath) !== 'other'))")
  })
})

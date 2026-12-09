/**
 * FILE: packages/server/src/__tests__/dependency-advisory-fix-context.test.ts
 * PURPOSE: A dependency advisory's fix sees the app's manifests and lockfiles (F31).
 *
 * Report a3cfe2c9 (kensaur.us, 2026-12-09): "Known security hole in cross-spawn 7.0.6: upgrade to
 * 7.1.0". The fix model answered "The provided code does not include package.json or
 * package-lock.json": no stack frame, literal or RAG hit pointed at them, so none was read.
 */
import { describe, expect, it } from 'vitest'
import {
  buildFullFileContext,
  dependencyFilePins,
  dependencyFilesNote,
  fixPathInScope,
  rankContextCandidates,
} from '../../supabase/functions/_shared/fix-context.ts'
import type { BaseFileState } from '../../supabase/functions/_shared/fix-file-guard.ts'

const advisory = (env: Record<string, unknown>) => ({
  source: 'security_advisory',
  environment: { source: 'vuln-watch', kind: 'package', ecosystem: 'npm', package: 'cross-spawn', ...env },
})

describe('dependencyFilePins', () => {
  it('pins the manifest beside each lockfile the package was found in, the root package.json, then the lockfiles', () => {
    const pins = dependencyFilePins(advisory({ sources: ['pnpm-lock.yaml', 'apps/docs/package-lock.json'] }))
    expect(pins.map((p) => p.path)).toEqual(['package.json', 'apps/docs/package.json', 'pnpm-lock.yaml', 'apps/docs/package-lock.json'])
    expect(pins.every((p) => p.literals?.includes('cross-spawn'))).toBe(true)
    expect(pins[2]!.why).toBe('the lockfile that installs cross-spawn')
  })

  it('with no lockfile named, tries the root manifest and the usual npm lockfiles', () => {
    expect(dependencyFilePins(advisory({ sources: [] })).map((p) => p.path)).toEqual(['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'])
  })

  it('a non-npm advisory pins its own manifest, not package.json', () => {
    const pins = dependencyFilePins(advisory({ ecosystem: 'PyPI', package: 'requests', sources: ['backend/poetry.lock'] }))
    expect(pins.map((p) => p.path)).toEqual(['backend/pyproject.toml', 'backend/poetry.lock'])
  })

  it('drops unsafe paths and pins nothing for any other report', () => {
    // Unsafe names are dropped; with none left it falls back to the root files.
    expect(dependencyFilePins(advisory({ sources: ['../etc/passwd', 'C:/x/package-lock.json'] })).map((p) => p.path)).toEqual(['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'])
    expect(dependencyFilePins({ source: 'sentry', environment: { sources: ['pnpm-lock.yaml'] } })).toEqual([])
  })
})

describe('the fix model reads them', () => {
  it('pinned manifests and lockfiles come first, ahead of RAG hits', () => {
    const pins = dependencyFilePins(advisory({ sources: ['package-lock.json'] }))
    const ranked = rankContextCandidates({
      literalHits: new Map(),
      framePaths: [],
      rag: [{ filePath: 'src/run.ts', preview: 'spawn()', similarity: 0.9 }],
      pinnedPaths: pins,
    })
    expect(ranked.map((c) => c.path)).toEqual(['package.json', 'package-lock.json', 'src/run.ts'])
    expect(ranked[1]!.literals).toContain('cross-spawn')
  })

  it('an oversized lockfile is read around the package, not dropped', async () => {
    const pins = dependencyFilePins(advisory({ sources: ['package-lock.json'] }))
    const ranked = rankContextCandidates({ literalHits: new Map(), framePaths: [], rag: [], pinnedPaths: pins })
    const filler = Array.from({ length: 4000 }, (_, i) => `    "node_modules/pkg-${i}": { "version": "1.0.${i}" },`).join('\n')
    const lock = `{\n  "packages": {\n${filler}\n    "node_modules/cross-spawn": { "version": "7.0.6" },\n${filler}\n  }\n}\n`
    const files: Record<string, string> = { 'package.json': '{ "dependencies": { "execa": "^5.0.0" } }\n', 'package-lock.json': lock }
    const read = async (path: string): Promise<BaseFileState> => (files[path] ? { kind: 'exists', contents: files[path]!, sha: 'x' } as BaseFileState : { kind: 'absent' } as BaseFileState)
    const built = await buildFullFileContext(ranked, read)
    expect(built.outcomes.find((o) => o.path === 'package.json')?.shown).toBe('full')
    expect(built.outcomes.find((o) => o.path === 'package-lock.json')?.shown).toBe('excerpt')
    expect(built.text).toContain('"node_modules/cross-spawn": { "version": "7.0.6" }')
  })

  it('a fix may write them even when the path globs name only source folders', () => {
    const own = dependencyFilePins(advisory({ sources: ['package-lock.json'] })).map((p) => p.path)
    expect(fixPathInScope('package.json', ['src/**'], own)).toBe(true)
    expect(fixPathInScope('package-lock.json', ['src/**'], own)).toBe(true)
    expect(fixPathInScope('scripts/deploy.sh', ['src/**'], own)).toBe(false)
  })
})

describe('a cloud agent is told which files to open (the path report a3cfe2c9 took)', () => {
  it('names the manifests and lockfiles in its prompt; nothing for other reports', async () => {
    const { buildUserPrompt } = await import('../../supabase/functions/_shared/fix-worker-prompt.ts')
    const report = { ...advisory({ sources: ['package-lock.json'] }), summary: 'Known security hole in cross-spawn 7.0.6: upgrade to 7.1.0' }
    const note = dependencyFilesNote(report)
    expect(note).toContain('`package.json`, `package-lock.json`')
    const prompt = buildUserPrompt(report, null, note, { owner: 'acme', repo: 'site', defaultBranch: 'main' })
    expect(prompt).toMatch(/## Relevant Code \(RAG-retrieved\)\nThis is a dependency advisory\./)
    expect(dependencyFilesNote({ source: 'sentry', environment: {} })).toBe('')
  })
})

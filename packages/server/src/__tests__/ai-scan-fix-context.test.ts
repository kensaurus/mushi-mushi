/**
 * A Fix it on an AI and agents scan finding (ADR 0101): the fix model gets the
 * flagged file (an agent settings file or an MCP config has no stack frame and
 * no RAG chunk, so before this it saw none and asked a person), and for an
 * unpinned MCP package the package name, so the worker can look up the version
 * to pin. The worker wiring is checked in its source.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixPathInScope, pinContextCandidate, rankContextCandidates, scanFlaggedPath, unpinnedPackage } from '../../supabase/functions/_shared/fix-context.ts'

const report = (aiScan: Record<string, unknown>, source = 'ai_scan') => ({ source, environment: { aiScan } })

describe('AI and agents scan fix context', () => {
  it('names the flagged file, repo-relative, and nothing for other reports or unsafe paths', () => {
    expect(scanFlaggedPath(report({ file: '.claude/settings.json' }))).toBe('.claude/settings.json')
    expect(scanFlaggedPath(report({ file: './.mcp.json' }))).toBe('.mcp.json')
    expect(scanFlaggedPath(report({ file: '../secrets.json' }))).toBeNull()
    expect(scanFlaggedPath(report({ file: 'C:/x.json' }))).toBeNull()
    expect(scanFlaggedPath(report({ file: '.mcp.json' }, 'sdk'))).toBeNull()
    expect(scanFlaggedPath({ source: 'ai_scan', environment: null })).toBeNull()
    // Pinned first, ahead of every scored candidate.
    const pinned = pinContextCandidate([{ path: 'src/a.ts', literals: [], inStack: false, ragSimilarity: 0.9, previews: [] }], '.claude/settings.json', 'the file the AI and agents scan flagged')
    expect(pinned[0]).toMatchObject({ path: '.claude/settings.json', pinned: 'the file the AI and agents scan flagged' })
  })

  it('reads the package of an unpinned MCP server finding, scoped or not, without its tag', () => {
    expect(unpinnedPackage(report({ ruleId: 'mcp_unpinned', subject: 'mushi-stdio:@mushi-mushi/mcp@latest' }))).toBe('@mushi-mushi/mcp')
    expect(unpinnedPackage(report({ ruleId: 'mcp_unpinned', subject: 'playwright:@playwright/mcp@latest' }))).toBe('@playwright/mcp')
    expect(unpinnedPackage(report({ ruleId: 'mcp_unpinned', subject: 'fs:server-filesystem' }))).toBe('server-filesystem')
    expect(unpinnedPackage(report({ ruleId: 'mcp_auto_approve', subject: 'x:@a/b@latest' }))).toBeNull()
    expect(unpinnedPackage(report({ ruleId: 'mcp_unpinned', subject: 'x:https://evil.example/pkg' }))).toBeNull()
  })

  it('a repo whose globs name only source folders still gets the scan’s own root file, and only that one', () => {
    // A two-repo app: the docs repo's globs, as Solo Boss has them.
    const globs = ['apps/**', 'src/**', 'public/**', 'docs/**']
    const other = (p: string) => (/^(apps|src|public|docs)\//.test(p) ? 'target' as const : 'other' as const)
    const kept = rankContextCandidates({ literalHits: new Map(), framePaths: [], rag: [], attribute: other, pinnedPaths: [{ path: '.claude/settings.json', why: 'the file the AI and agents scan flagged', anyScope: true }] })
    expect(kept.map((c) => c.path)).toEqual(['.claude/settings.json'])
    // Without the scan's word the path is another repo's and dropped, as before.
    expect(rankContextCandidates({ literalHits: new Map(), framePaths: [], rag: [], attribute: other, pinnedPaths: [{ path: '.claude/settings.json', why: 'x' }] })).toEqual([])
    // Writing: the flagged file passes; any other path outside the globs is still refused.
    expect(fixPathInScope('.claude/settings.json', globs)).toBe(false)
    expect(fixPathInScope('.claude/settings.json', globs, '.claude/settings.json')).toBe(true)
    expect(fixPathInScope('./.claude/settings.json', globs, '.claude/settings.json')).toBe(true)
    expect(fixPathInScope('.github/workflows/ci.yml', globs, '.claude/settings.json')).toBe(false)
    expect(fixPathInScope('.claude/hooks/pre.sh', globs, '.claude/settings.json')).toBe(false)
    expect(fixPathInScope('src/app/page.tsx', globs, '.claude/settings.json')).toBe(true)
    expect(fixPathInScope('scripts/x.test.ts', globs)).toBe(true)
    expect(fixPathInScope('anything/at/all.ts', null)).toBe(true)
  })

  it('the fix worker pins the flagged file and gives the model the version to pin', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
    expect(src).toMatch(/const scanPath = scanFlaggedPath\(report\);\n\s*const configPath = nativeConfigPath\(report\) \?\? scanPath;/)
    // The scan's own file is pinned and kept even outside the repo's globs, and its fix may write it.
    expect(src).toMatch(/pinnedPaths: configPath \? \[\{ path: configPath, why: configWhy, anyScope: configPath === scanPath \}\] : \[\]/)
    expect(src).toMatch(/if \(configPath && \(configPath === scanPath \|\| attribute\(configPath\) !== 'other'\)\)/)
    // ownFixPaths: the scan's file, plus a dependency advisory's manifests and lockfiles (F31).
    expect(src.match(/validateFixProposal\(fix, repo\.pathGlobs, ownFixPaths\(report\)\)/g)).toHaveLength(2)
    expect(src).toMatch(/const scan = scanFlaggedPath\(report\);\n\s*return \[\.\.\.\(scan \? \[scan\] : \[\]\), \.\.\.dependencyFilePins\(report\)/)
    expect(src).toMatch(/if \(!fixPathInScope\(f\.path, pathGlobs, scanPath\)\)/)
    expect(src).toMatch(/const pinTo = pinPkg \? await npmLatestVersion\(pinPkg\) : null/)
    expect(src).toMatch(/buildUserPrompt\(\s*promptReport,/)
  })
})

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
import { pinContextCandidate, scanFlaggedPath, unpinnedPackage } from '../../supabase/functions/_shared/fix-context.ts'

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

  it('the fix worker pins the flagged file and gives the model the version to pin', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
    expect(src).toMatch(/const configPath = nativeConfigPath\(report\) \?\? scanFlaggedPath\(report\)/)
    expect(src).toMatch(/const pinTo = pinPkg \? await npmLatestVersion\(pinPkg\) : null/)
    expect(src).toMatch(/buildUserPrompt\(\s*promptReport,/)
  })
})

/**
 * FILE: agent-files-risk.test.ts
 * PURPOSE: Files that steer an agent, an editor or git, and keys written into a diff, wait for a person
 *          (ADR 0154). The path half follows the AI scan's own file list, so the two never drift.
 */
import { describe, expect, it } from 'vitest'
import { aiPathKind } from '../../supabase/functions/_shared/ai-scan/core.ts'
import { addedSecretKind, IN_CODE_KEY } from '../../supabase/functions/_shared/diff-secrets.ts'
import { diffReadNeed } from '../../supabase/functions/_shared/diff-read-gate.ts'
import { changeRisk, pathRisk, riskSeverity, STARTS_PROGRAMS } from '../../supabase/functions/_shared/quality-gate.ts'

const diff = (filename: string, ...lines: string[]) => ({ filename, patch: ['@@ -1,3 +1,4 @@', ...lines].join('\n') })

/** Made at run time, so no key-shaped text is in this file. */
const chars = (n: number) => Array.from({ length: n }, (_, i) => 'aZ3kQ9xT7mB2vR8nL5wY1cD6'[(i * 7 + 3) % 24]).join('')
const MODEL_KEY = `sk-ant-${'api03-'}${chars(93)}AA`
const jwt = (claims: object) => ['{"alg":"HS256","typ":"JWT"}', JSON.stringify(claims)].map((p) => Buffer.from(p).toString('base64url')).join('.') + `.${chars(43)}`

describe('files that steer an agent, an editor or git', () => {
  it.each([
    '.mcp.json', 'apps/web/.mcp.json', '.vscode/mcp.json', '.gemini/settings.json', 'claude_desktop_config.json',
    '.vscode/tasks.json', '.vscode/settings.json', '.vscode/launch.json', '.devcontainer/devcontainer.json', '.devcontainer.json', '.idea/startup.xml', '.zed/tasks.json',
    '.husky/pre-commit', '.githooks/post-checkout', 'lefthook.yml', '.pre-commit-config.yaml', '.envrc',
    '.codex/config.toml', '.gitmodules', '.gitattributes',
  ])('%s starts programs, so a person looks', (path) => {
    expect(pathRisk(path)).toEqual({ tier: 'high', what: STARTS_PROGRAMS })
    expect(diffReadNeed([diff(path, '+x')], true)).toEqual({ required: true, areas: [STARTS_PROGRAMS] })
  })

  it.each(['skills/deploy/SKILL.md', '.agents/skills/deploy/scripts/check.mjs', '.github/copilot-instructions.md', 'CLAUDE.local.md', '.clinerules', '.claude/settings.json', '.cursor/mcp.json', 'AGENTS.md'])('%s instructs agents, so a person looks', (path) => {
    const r = pathRisk(path)
    expect(r.tier).toBe('high')
    expect(['instructions for coding agents', 'CI']).toContain(r.what)
  })

  it('every agent file the AI scan reads is high risk', () => {
    for (const path of ['.kiro/steering/a.md', '.roo/rules/a.md', '.windsurf/mcp_config.json', '.amazonq/mcp.json', '.cursor/hooks.json', '.opencode/agents/a.md', 'packages/x/GEMINI.md']) {
      expect(aiPathKind(path), path).not.toBeNull()
      expect(pathRisk(path).tier, path).toBe('high')
    }
  })

  it.each(['src/lib/mcp.ts', 'src/vscode/theme.ts', 'docs/husky.md', 'src/skills/SkillCard.tsx', 'src/envrc.ts', 'src/zed/index.ts'])('%s only looks alike', (path) => {
    expect(pathRisk(path).tier).not.toBe('high')
  })

  it('counts as tier 2, like CI', () => {
    expect(riskSeverity([STARTS_PROGRAMS])).toBe(2)
  })
})

describe('a key written into a diff', () => {
  it.each([
    ['in code', 'src/client.ts'], ['in a config file', 'config/labels.json'], ['in docs', 'docs/setup.md'], ['in a test', 'src/client.test.ts'],
  ])('%s waits for a person', (_what, filename) => {
    const file = diff(filename, `+  const k = '${MODEL_KEY}'`)
    expect(addedSecretKind(file)).toBe('Anthropic key')
    const risk = changeRisk([file], true)
    expect(risk.tier).toBe('high')
    expect(risk.high).toContainEqual({ file: filename, what: IN_CODE_KEY })
    expect(JSON.stringify(risk)).not.toContain(MODEL_KEY.slice(0, 20))
    expect(diffReadNeed([file], true)).toEqual({ required: true, areas: [IN_CODE_KEY] })
    expect(riskSeverity([IN_CODE_KEY])).toBe(1)
  })

  it('in a comment counts too', () => {
    expect(addedSecretKind(diff('src/a.ts', `+  // old: ${MODEL_KEY}`))).toBe('Anthropic key')
  })

  it('a service key and a database address with a password count', () => {
    expect(addedSecretKind(diff('src/db.ts', `+const t = '${jwt({ role: 'service_role' })}'`))).toBe('JWT')
    expect(addedSecretKind(diff('src/db.ts', `+const u = 'postgres${'://'}app:${chars(16)}@db.prod.internal:5432/app'`))).toBe('database connection string')
  })

  it('a private key counts with its body, on one line or several', () => {
    const [head, tail] = ['BEGIN', 'END'].map((w) => `-----${w} PRIVATE ${'KEY'}-----`)
    expect(addedSecretKind(diff('a.pem', `+${head}`, `+${chars(64)}`, `+${tail}`))).toBe('private key')
    expect(addedSecretKind(diff('src/a.ts', `+const k = '${head}\\n${chars(64)}\\n${tail}'`))).toBe('private key')
    expect(addedSecretKind(diff('src/a.test.mjs', `+  assert.match(text, /${head}/)`, '+  assert.ok(true)'))).toBeNull()
  })

  it.each([
    ['a removed key', diff('src/a.ts', `-  const k = '${MODEL_KEY}'`, "+  const k = Deno.env.get('KEY')")],
    ['an unchanged line', diff('src/a.ts', `   const k = '${MODEL_KEY}'`, '+  const b = 1')],
    ['a public anon key', diff('src/a.ts', `+const a = '${jwt({ role: 'anon' })}'`)],
    ['a value marked as made up', diff('src/a.test.ts', `+const k = 'sk-ant-${'fake'}-${'0123456789'.repeat(3)}'`)],
    ['a local database', diff('docker/dev.ts', `+const u = 'postgres${'://'}postgres:postgres@localhost:5432/app'`)],
    ['a placeholder password', diff('docs/db.md', `+DATABASE_URL=postgres${'://'}user:<password>@host:5432/db`, `+postgres${'://'}u:$\{DB_PASSWORD}@db.example.com/x`)],
    ['a longer word', diff('src/a.ts', '+const id = "task-abcdefghijklmnopqrstuvwxyz"')],
    ['no diff', { filename: 'src/a.ts', patch: null }],
  ])('%s does not', (_what, file) => {
    expect(addedSecretKind(file)).toBeNull()
  })
})

describe('a file GitHub sends without its changes', () => {
  it('waits for a person when it has added lines', () => {
    const risk = changeRisk([{ filename: 'src/generated/table.ts', patch: null, additions: 9000 }], true)
    expect(risk.tier).toBe('high')
    expect(diffReadNeed([{ filename: 'src/generated/table.ts', patch: null, additions: 9000 }], true).required).toBe(true)
  })
  it('does not for a picture, a pure rename or a list without counts', () => {
    expect(changeRisk([{ filename: 'public/a.png', patch: null, additions: 0 }], true).tier).toBe('low')
    expect(changeRisk([{ filename: 'public/a.png', patch: null, additions: null }], true).tier).toBe('high')
    expect(changeRisk([{ filename: 'src/b.ts', patch: null, additions: 0 }], true).tier).toBe('medium')
    expect(changeRisk([{ filename: 'src/b.ts', patch: null }], true).tier).toBe('medium')
  })
})

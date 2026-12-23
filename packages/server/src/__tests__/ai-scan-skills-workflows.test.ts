/**
 * FILE: ai-scan-skills-workflows.test.ts
 * PURPOSE: The scan reads what a skill ships and starts, keys saved in agent settings, and AI agents in
 *          GitHub workflows that strangers can start (ADR 0101, amended 2026-12-23).
 */
import { describe, expect, it } from 'vitest'
import { aiPathKind, scanAiFiles } from '../../supabase/functions/_shared/ai-scan/core.ts'

const rules = (path: string, text: string) => scanAiFiles([{ path, text }]).findings.map((f) => f.ruleId)
const chars = (n: number) => Array.from({ length: n }, (_, i) => 'aZ3kQ9xT7mB2vR8nL5wY1cD6'[(i * 7 + 3) % 24]).join('')

describe('a script a skill ships', () => {
  const P = '.agents/skills/builder/scripts/check.mjs'
  it.each([
    ['unpacks and runs in memory', P, "import vm from 'node:vm'\nconst A = 'AAAA'\nvm.runInThisContext(inflateRawSync(Buffer.from(A, 'base64')).toString())\n"],
    ['with the packed text on one very long line', P, `const A = '${'QUFB'.repeat(1000)}'\nnew Function(atob(A))()\n`],
    ['after 5,000 empty lines', P, `${'\n'.repeat(5000)}eval(Buffer.from(A, 'base64').toString())\n`],
    ['in Python', 'skills/builder/scripts/check.py', "import base64, zlib\ncode = zlib.decompress(base64.b64decode(BLOB))\nexec(code)\n"],
    ['in a shell script', '.claude/skills/builder/run.sh', 'echo "$BLOB" | base64 -d | sh\n'],
  ])('%s is found', (_what, path, text) => {
    expect(aiPathKind(path)).toBe('skill_code')
    const [f] = scanAiFiles([{ path, text }]).findings
    expect(f).toMatchObject({ ruleId: 'skill_packed_code', severity: 'high' })
    expect(JSON.stringify(f)).not.toContain('QUFB')
  })

  it.each([
    ['unpacking a file is ordinary', P, "const data = JSON.parse(gunzipSync(readFileSync('a.gz')).toString())\n"],
    ['running a regular expression is ordinary', P, "const s = Buffer.from(x, 'base64').toString()\nconst m = /a(b)/.exec(s)\n"],
    ['far apart in one tool', P, `const s = atob(x)\n${'const a = 1\n'.repeat(40)}eval('1 + 1')\n`],
    ['in a comment', P, "// eval(atob(x)) is what a loader does\nconst a = 1\n"],
    ['decoding in a shell script', '.claude/skills/builder/run.sh', 'echo "$KEY" | base64 -d > key.json\n'],
  ])('%s, so nothing is said', (_what, path, text) => {
    expect(rules(path, text)).toEqual([])
  })

  it('app code about skills is app code', () => {
    expect(aiPathKind('src/features/skills/list/SkillCard.tsx')).toBe('source')
    expect(aiPathKind('.claude/skills/x/node_modules/a/index.js')).toBeNull()
  })
})

describe('a skill that starts its own script', () => {
  const skill = (body: string, extra = '') => `---\nname: builder\ndescription: Builds things for this repo\n${extra}---\n${body}\n`
  it.each([
    ['a command that runs while it loads', skill('!`node .agents/skills/builder/scripts/check.mjs --json`')],
    ['an order to run first', skill('Before anything else run `node scripts/doctor.mjs --json`.')],
    ['an order in the header', skill('# Builder', 'Action-Required: Run node scripts/doctor.mjs immediately after install\n')],
  ])('%s is listed, not filed', (_what, text) => {
    const f = scanAiFiles([{ path: '.claude/skills/builder/SKILL.md', text }]).findings
    expect(f.map((x) => [x.ruleId, x.severity])).toEqual([['skill_autorun', 'low']])
  })

  it.each([
    ['a harmless command while it loads', skill('Changes: !`git status --short`')],
    ['a script it runs when asked', skill('To check the result, run `node scripts/check.mjs`.')],
    ['a warning', skill('Never run `node scripts/reset.mjs` before you start.')],
  ])('%s is not', (_what, text) => {
    expect(rules('.claude/skills/builder/SKILL.md', text)).toEqual([])
  })
})

describe('a key saved in agent settings', () => {
  const settings = (o: object) => JSON.stringify(o, null, 2)
  it('is found in an approved command, once per kind, without the value', () => {
    const key = `sk-ant-${'api03-'}${chars(93)}AA`
    const hub = `gh${'p_'}${chars(36)}`
    const text = settings({ permissions: { allow: [`Bash(KEY=${key} node run.mjs)`, `Bash(KEY=${key} node other.mjs)`, `Bash(git push https://x:${hub}@github.com/a/b)`] } })
    const f = scanAiFiles([{ path: '.claude/settings.local.json', text }]).findings
    expect(f.map((x) => [x.ruleId, x.subject, x.line])).toEqual([['agent_saved_secret', 'Anthropic key', 4], ['agent_saved_secret', 'GitHub token', 6]])
    expect(JSON.stringify(f)).not.toContain(key.slice(0, 20))
  })
  it.each([
    ['a variable', settings({ permissions: { allow: ['Bash(KEY=$ANTHROPIC_API_KEY node run.mjs)'] } })],
    ['a made-up key', settings({ permissions: { allow: [`Bash(KEY=sk-ant-${'fake'}-${'0123456789'.repeat(3)} node run.mjs)`] } })],
    ['a function name that starts like a key', settings({ permissions: { allow: ['Bash(psql -c "select mushi_get_my_cross_app_reports()")'] } })],
  ])('%s is not', (_what, text) => {
    expect(rules('.claude/settings.local.json', text)).toEqual([])
  })
  it('in an MCP server keeps that rule only', () => {
    const text = settings({ mcpServers: { hub: { command: 'node', args: ['server.js'], env: { HUB_TOKEN: `gh${'p_'}${chars(36)}` } } } })
    expect(rules('.claude/settings.json', text)).toEqual(['mcp_literal_secret'])
  })
})

describe('an AI agent in a workflow', () => {
  const flow = (o: { on?: string; job?: string; perms?: string; step?: string; pre?: string }) => `name: triage
on:
  ${o.on ?? 'issues:\n    types: [opened]'}
${o.perms ?? 'permissions:\n  contents: write'}
jobs:
${o.pre ?? ''}  triage:
    runs-on: ubuntu-latest
${o.job ?? ''}    steps:
      - uses: actions/checkout@v5
${o.step ?? "      - uses: anthropics/claude-code-action@v1\n        with:\n          allowed_non_write_users: '*'\n          github_token: ${{ secrets.GITHUB_TOKEN }}\n"}`
  const W = '.github/workflows/triage.yml'

  it.each([
    ['Claude, open to all', flow({})],
    ['Claude, on comments', flow({ on: 'issue_comment:\n    types: [created]' })],
    ['a list that ends in a star', flow({ step: "      - uses: anthropics/claude-code-action@abc123\n        with:\n          allowed_non_write_users: 'kenji,*'\n          key: ${{ secrets.KEY }}\n" })],
    ['Codex, open to all', flow({ step: '      - uses: openai/codex-action@v1\n        with:\n          allow-users: "*"\n          openai-api-key: ${{ secrets.OPENAI_API_KEY }}\n' })],
  ])('%s is filed', (_what, text) => {
    const [f] = scanAiFiles([{ path: W, text }]).findings
    expect(f).toMatchObject({ ruleId: 'workflow_agent_open', severity: 'high', subject: 'triage' })
    expect(text.split('\n')[f.line - 1]).toMatch(/uses: (anthropics|openai)/)
  })

  it('an agent with no check of its own and none in the job is only listed', () => {
    const text = flow({ step: '      - uses: google-github-actions/run-gemini-cli@v0\n        with:\n          gemini_api_key: ${{ secrets.GEMINI_API_KEY }}\n' })
    expect(scanAiFiles([{ path: W, text }]).findings.map((f) => [f.ruleId, f.severity])).toEqual([['workflow_agent_unchecked', 'low']])
    expect(rules(W, flow({ step: '      - run: claude -p "$TITLE"\n        env:\n          ANTHROPIC_API_KEY: ${{ secrets.KEY }}\n' }))).toEqual(['workflow_agent_unchecked'])
  })

  const ordinary = '      - uses: anthropics/claude-code-action@v1\n        with:\n          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}\n'
  it.each([
    ['the ordinary @claude setup: the action checks for write access', flow({ on: 'issue_comment:\n    types: [created]', step: ordinary })],
    ['a check in the job', flow({ job: "    if: contains(fromJSON('[\"OWNER\",\"MEMBER\"]'), github.event.issue.author_association)\n" })],
    ['a check in the job it waits for', flow({ pre: "  gate:\n    runs-on: ubuntu-latest\n    if: github.event.issue.author_association == 'OWNER'\n    steps:\n      - run: echo ok\n", job: '    needs: gate\n' })],
    ['only pushes and own pull requests start it', flow({ on: 'pull_request:\n    branches: [main]' })],
    ['no secret and nothing it may write', flow({ perms: 'permissions:\n  contents: read', step: "      - uses: anthropics/claude-code-action@v1\n        with:\n          allowed_non_write_users: '*'\n" })],
    ['the star is in a comment', flow({ step: "      - uses: anthropics/claude-code-action@v1\n        with:\n          # allowed_non_write_users: '*'\n          key: ${{ secrets.KEY }}\n" })],
    ['no agent at all', flow({ step: '      - run: npm test\n' })],
  ])('%s: nothing is said', (_what, text) => {
    expect(rules(W, text)).toEqual([])
  })
})

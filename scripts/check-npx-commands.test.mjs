import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetched, problems, runs } from './check-npx-commands.mjs'

const known = { published: new Set(['mushi-mushi', '@mushi-mushi/plugin-sdk']), commands: new Map([['mushi-plugin', '@mushi-mushi/plugin-sdk'], ['mushi-mushi', 'mushi-mushi']]) }
const md = (text) => problems('docs/a.md', text, known)
const fence = (line) => `text\n\n\`\`\`bash\n${line}\n\`\`\`\n`

test('npx fetches the -p packages, or else the first name', () => {
  assert.deepEqual(fetched(['-y', '@a/b@^1.2', 'x']), ['@a/b'])
  assert.deepEqual(fetched(['--yes', '-p', '@a/b@latest', '--package=c', 'cmd', 'arg']), ['@a/b', 'c'])
})

test('a command name of ours is refused in docs and in source, with the right form', () => {
  assert.match(md(fence('npx mushi-plugin simulate x'))[0], /^docs\/a\.md:4 .*npx -p @mushi-mushi\/plugin-sdk mushi-plugin/)
  assert.equal(problems('packages/a/src/run.ts', ' *     npx mushi-plugin simulate', known).length, 1)
  assert.deepEqual(md(fence('npx -p @mushi-mushi/plugin-sdk mushi-plugin simulate x')), [])
})

test('an unknown package is refused in fences, inline code, dlx, workflows and MCP configs', () => {
  for (const text of [fence('FOO=1 npx --yes some-unknown-thing@latest'), 'Run `pnpm dlx some-unknown-thing`.', fence('{ "command": "npx",\n  "args": ["-y", "some-unknown-thing"] }')]) {
    assert.equal(md(text).length, 1, text)
  }
  assert.equal(problems('.github/workflows/a.yml', '  - run: npx some-unknown-thing', known).length, 1)
})

test('our packages, known tools, prose and placeholders pass', () => {
  assert.deepEqual(md(`${fence('npx mushi-mushi@latest doctor && npx playwright install')}Run it with npx and wait. \`npx <package>\`, \`npx\``), [])
  assert.equal(runs('npx --version').length, 0)
})

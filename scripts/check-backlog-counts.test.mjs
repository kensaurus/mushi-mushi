import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { BACKLOG, counted, doubles, problems } from './check-backlog-counts.mjs'

const file = ({ open = 9, closed = 9, classes = '| tech-debt | 9 |\n| ux | 9 |', extra = '' } = {}) => `# Backlog

- **Open items:** ${open} · **Recently closed:** ${closed} (BL-004 on 2026-12-24)

| Class | Open |
|---|---|
${classes}

| Status | Open |
|---|---|
| relevant | 9 |
| stale (propose removal) | 9 |

## Index

| ID | Class | Title | Status |
|---|---|---|---|
| BL-001 | tech-debt | A title with \`a \\| b\` in it | relevant |
| BL-002 | known-bug | Two | relevant |

## Not planned

| ID | Title |
|---|---|
| BL-003 | Three |

## Recently closed

| ID | Title |
|---|---|
| BL-004 | Four |
${extra}
## Keeping this alive
`

test('the counts come from the tables', () => {
  const out = counted(file())
  assert.match(out, /^- \*\*Open items:\*\* 2 · \*\*Not planned:\*\* 1 · \*\*Recently closed:\*\* 1$/m)
  assert.match(out, /\| Class \| Open \|\n\|---\|---\|\n\| tech-debt \| 1 \|\n\| known-bug \| 1 \|\n\n/)
  assert.match(out, /\| relevant \| 2 \|\n\| stale \(propose removal\) \| 0 \|\n\n/)
  assert.equal(counted(out), out)
  assert.deepEqual(problems(out), [])
})

test('wrong counts and an id in two tables are named', () => {
  assert.match(problems(file())[0], /--write/)
  const twice = counted(file({ extra: '| BL-002 | Two |\n' }))
  assert.deepEqual(doubles(twice), ['BL-002'])
  assert.match(problems(twice)[0], /BL-002/)
})

test('a file without its tables is an error, not zero rows', () => {
  assert.throws(() => problems('# Backlog\n'), /no rows/)
})

test('docs/BACKLOG.md itself', () => {
  assert.deepEqual(problems(readFileSync(BACKLOG, 'utf8').replaceAll('\r\n', '\n')), [])
})

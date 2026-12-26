/** The list upkeep works on: what the tools' own output becomes, and what happens when one is missing or fails. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findItems, hostPlace, jscpdItems, knipItems, type FindResult } from './find.js'
import { parseConfig, parseFound } from './job.js'
import { upkeepKey } from './shared/upkeep.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-find-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})
function put(files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true })
    writeFileSync(join(dir, f), text)
  }
}

const SHELF = `import { rail } from './rail'
export { rail }
export function height(rows: number) {
  return rows
}
export const SCALE = 2
export type Row = {
  width: number
}
const wide = (r: Row) => r.width * SCALE
function late() {
  return wide({ width: 1 })
}
// height is a comment here
export { late }
`
const issues = (over: object = {}) => ({
  issues: [
    {
      file: 'src/shelf.ts',
      exports: [{ name: 'height', line: 3, col: 17, pos: 60 }, { name: 'SCALE', line: 6, col: 14, pos: 120 }, { name: 'late', line: 15, col: 10, pos: 300 }],
      types: [{ name: 'Row', line: 7, col: 13, pos: 140 }],
      dependencies: [{ name: 'left-pad' }],
    },
    { file: 'src/old.ts', files: [{ name: 'src/old.ts' }] },
  ],
  ...over,
})
const read = (f: string) => ({ 'src/shelf.ts': SHELF, 'src/old.ts': 'a\nb\n' })[f] ?? null

describe('what Knip says', () => {
  it('becomes one item per name, and a whole file with its own size', () => {
    expect(knipItems(JSON.stringify(issues()), read)).toEqual([
      { tool: 'knip', rule: 'exports', kind: 'unused', names: ['height'], files: ['src/shelf.ts'], size: 3, line: 3 },
      { tool: 'knip', rule: 'exports', kind: 'unused', names: ['SCALE'], files: ['src/shelf.ts'], size: 1, line: 6, usedInFile: true },
      // The export stands apart from the function: both belong to the name.
      { tool: 'knip', rule: 'exports', kind: 'unused', names: ['late'], files: ['src/shelf.ts'], size: 4, line: 15 },
      { tool: 'knip', rule: 'types', kind: 'unused', names: ['Row'], files: ['src/shelf.ts'], size: 3, line: 7, usedInFile: true },
      { tool: 'knip', rule: 'files', kind: 'unused', names: [], files: ['src/old.ts'], size: 2, wholeFile: true },
    ])
  })
  it('is read from version 5 too, and behind lines a settings file printed', () => {
    const five = `loading .env\n${JSON.stringify({ files: ['src/old.ts'], issues: [] })}\n`
    expect(knipItems(five, read)).toMatchObject([{ files: ['src/old.ts'], wholeFile: true }])
  })
  it('is no list when the form is another one', () => {
    for (const bad of ['', 'ERROR: no config', '{}', '{"issues": [{"exports": []}]}', '{"issues": [{"file": "a.ts", "exports": ["old"]}]}']) expect(knipItems(bad, read), bad).toBeNull()
  })
})

const copy = (a: string, b: string, fragment = 'const secret = 1\nuse(secret)', over: object = {}) => ({
  format: 'typescript',
  lines: 14,
  fragment,
  tokens: 120,
  firstFile: { name: a, start: 4, end: 17 },
  secondFile: { name: b, start: 9, end: 22 },
  ...over,
})
const report = (...duplicates: object[]) => JSON.stringify({ duplicates, statistics: { total: { sources: 3 } } })

describe('what jscpd says', () => {
  beforeEach(() => put({ 'src/a.ts': '', 'src/b.ts': '', 'src/c.ts': '', 'README.md': '' }))
  it('becomes one item per copied text, however many places hold it, without the text', () => {
    const items = jscpdItems(report(copy('src/a.ts', 'src/b.ts'), copy('src\\a.ts', 'src\\c.ts', 'const secret = 1\r\n  use(secret)\r\n'), copy('src/a.ts', 'src/a.ts', 'other')), dir)
    expect(items).toMatchObject([
      { tool: 'jscpd', rule: 'copy', kind: 'copied', names: [], files: ['src/a.ts', 'src/b.ts', 'src/c.ts'], size: 14, line: 4 },
      { files: ['src/a.ts'] },
    ])
    expect(JSON.stringify(items)).not.toMatch(/secret|other/)
  })
  it('leaves texts and data out', () => {
    expect(jscpdItems(report(copy('README.md', 'README.md', 'x', { format: 'markdown' })), dir)).toEqual([])
  })
  it('tells "no copies" from "looked at nothing" and from places that are not there', () => {
    expect(jscpdItems(report(), dir)).toEqual([])
    expect(jscpdItems(JSON.stringify({ duplicates: [], statistics: { total: { sources: 0 } } }), dir)).toMatch(/looked at no files/)
    expect(jscpdItems(report(copy('a.ts', 'b.ts')), dir)).toMatch(/names a\.ts, which is not there/)
    expect(jscpdItems('{"clones": []}', dir)).toMatch(/form that this version cannot read/)
  })
})

/** A tool as a package that prints or writes what the test says, and leaves the words it was started with. */
function tool(name: string, code: string): void {
  put({
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, type: 'commonjs', bin: { [name]: 'cli.js' } }),
    [`node_modules/${name}/cli.js`]: `const fs = require('fs'); const args = process.argv.slice(2); fs.writeFileSync('${name}.words', JSON.stringify(args)); ${code}`,
  })
}
const words = (name: string) => JSON.parse(execFileSync(process.execPath, ['-p', `require('fs').readFileSync(${JSON.stringify(join(dir, `${name}.words`))}, 'utf8')`], { encoding: 'utf8' })) as string[]
const knip = (code = 1) => tool('knip', `console.log(${JSON.stringify(JSON.stringify(issues()))}); process.exitCode = ${code}`)
const jscpd = (text = report(copy('src/shelf.ts', 'src/old.ts'))) =>
  tool('jscpd', `const out = args[args.indexOf('--output') + 1]; fs.writeFileSync('jscpd.out', out); fs.writeFileSync(out + '/jscpd-report.json', ${JSON.stringify(text)}); process.exitCode = 1`)
const settings = (over: object = {}) => parseConfig(JSON.stringify(over))
const list = (r: FindResult) => (r.ok ? r.found.map((f) => f.tool) : r.detail)

describe('the list for a folder', () => {
  const lines: string[] = []
  const find = (config: ReturnType<typeof settings> | null = null) => findItems(hostPlace(dir, { ...process.env }), config, (l) => lines.push(l))
  beforeEach(() => {
    lines.length = 0
    put({ 'src/shelf.ts': SHELF, 'src/old.ts': 'a\nb\n' })
  })
  it('comes from the tools the project has, and every item can be read back', async () => {
    knip()
    jscpd()
    const r = await find()
    expect(r).toMatchObject({ ok: true, missing: [] })
    if (!r.ok) return
    expect(parseFound(JSON.stringify({ items: r.found }))).toEqual(r.found)
    expect(new Set(r.found.map(upkeepKey)).size).toBe(r.found.length)
    expect(JSON.stringify(r.found)).not.toContain('secret')
    // The report holds code: it was outside the project and is gone.
    const out = execFileSync(process.execPath, ['-p', `require('fs').readFileSync(${JSON.stringify(join(dir, 'jscpd.out'))}, 'utf8')`], { encoding: 'utf8' }).trim()
    expect(out.startsWith(dir)).toBe(false)
    expect(existsSync(out)).toBe(false)
  })
  it('names a tool that is not there, and is no list when none is', async () => {
    knip(0)
    expect(await find()).toMatchObject({ ok: true, missing: [expect.stringMatching(/^jscpd is not installed/)] })
    rmSync(join(dir, 'node_modules'), { recursive: true })
    const r = await find()
    expect(list(r)).toMatch(/Knip is not installed.*jscpd is not installed.*name a "find" command/)
    expect(readdirSync(dir)).not.toContain('node_modules')
  })
  it('is no list when a tool that is there fails', async () => {
    jscpd()
    tool('knip', "console.error('Error loading vite.config.ts'); process.exitCode = 2")
    expect(list(await find())).toMatch(/^Knip: .*vite\.config\.ts/)
    knip()
    tool('jscpd', "console.error('unexpected argument'); process.exitCode = 2")
    expect(list(await find())).toMatch(/^jscpd: .*unexpected argument/)
  })
  it('gives each tool the project\'s own words, and says when a script has some that are not named', async () => {
    put({ 'package.json': JSON.stringify({ scripts: { dead: 'knip --config tools/knip.json --production' } }) })
    knip()
    jscpd()
    await find()
    expect(lines.join('\n')).toMatch(/Your script "dead" runs Knip with options of its own/)
    expect(words('jscpd').join(' ')).toMatch(/^--min-lines 12 --min-tokens 100 --ignore .*node_modules/)
    lines.length = 0
    await find(settings({ readers: { knip: ['--production'], jscpd: ['--min-lines', '20'] } }))
    expect(words('knip')).toEqual(['--production', '--no-progress', '--reporter', 'json'])
    expect(words('jscpd').slice(0, 4)).toEqual(['--min-lines', '20', '--reporters', 'json'])
    expect(lines.join('\n')).not.toContain('Your script')
    // A project with settings for jscpd gets those, not ours.
    put({ '.jscpd.json': '{}' })
    await find()
    expect(words('jscpd')[0]).toBe('--reporters')
  })
  it('says which items are for a person by the names their file imports and exports, whatever tool found them', async () => {
    knip()
    put({ 'src/shelf.ts': SHELF.replace("import { rail } from './rail'", "import type { LedgerReason } from './reasons'") })
    const r = await find()
    const marked = r.ok ? r.found.filter((f) => f.forPerson) : []
    expect(marked.map((f) => f.files[0])).toEqual(['src/shelf.ts', 'src/shelf.ts', 'src/shelf.ts', 'src/shelf.ts'])
    expect(marked[0]!.forPerson).toEqual({ name: 'LedgerReason', word: 'ledger' })
    expect(parseFound(JSON.stringify({ items: r.ok ? r.found : [] }))).toEqual(r.ok && r.found)
    put({ 'b.py': 'def rows(): pass\n' })
    const own = settings({ neverTouchWords: ['rows'], find: [process.execPath, '-e', "console.log(JSON.stringify({ items: [{ kind: 'unused', names: ['x'], files: ['b.py'], size: 1 }] }))"] })
    expect(await find(own)).toMatchObject({ found: [{ forPerson: { name: 'rows', word: 'rows' } }] })
    // The project's own list of files is known here only, so the entry has to say it too.
    expect(await find({ ...own, neverTouch: ['*.py'] })).toMatchObject({ found: [{ forPerson: { name: 'b.py', word: 'neverTouch' } }] })
  })
  it('comes from the project\'s own command when it names one; inside that, the tools are asked', async () => {
    knip()
    const own = settings({ find: [process.execPath, '-e', "console.log(JSON.stringify({ items: [{ kind: 'unused', names: [process.env.MUSHI_UPKEEP_FIND], files: ['a.py'], size: 1, tool: 'vulture' }] }))"] })
    expect(await find(own)).toEqual({ ok: true, missing: [], found: [{ tool: 'vulture', rule: 'unused', kind: 'unused', names: ['1'], files: ['a.py'], size: 1 }] })
    expect(list(await findItems(hostPlace(dir, { ...process.env, MUSHI_UPKEEP_FIND: '1' }), own, () => undefined))).toContain('knip')
  })
})

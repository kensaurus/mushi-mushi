/**
 * FILE: packages/cli/src/upkeep/find.ts
 * PURPOSE: The list upkeep works on (ADR 0161): what a tool says about the code in a folder.
 *
 *            `mushi code-health find` prints it, and `mushi upkeep prove` makes it again before and after
 *          a change, so both read the same settings and run the same tools: the project's own `find`
 *          command, or else Knip (unused code) and jscpd (copied code) when the project has them.
 *
 *          An item holds names, places and sizes, never code. A copy is known by a hash made here.
 *          Nothing is downloaded. A tool that is not there is named; one that fails fails the whole list,
 *          because "found nothing" and "could not look" are different answers.
 *
 *          An item whose file imports or exports a name with a word such as "payment" says so, whatever
 *          tool found it: the code is here and nowhere else, so nobody else could see it.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { failureTail, runProc, type Proc } from '../commands/work.js'
import { windowsInstaller } from '../package-manager-spawn.js'
import { parseFound, UPKEEP_CONFIG_PATH, type FoundItem, type UpkeepConfig } from './job.js'
import { globToRegExp, norm } from './shared/diff-analysis.ts'
import { personWord, type PersonWord } from './shared/upkeep-names.ts'
import { hiddenInstead, upkeepKey } from './shared/upkeep.ts'

export const COMMAND_TIMEOUT_MS = 30 * 60_000
export const MAX_BYTES = 50_000_000
/** Set for the project's own `find` command: a command that runs `mushi code-health find` gets the built-in tools, not itself. */
export const INSIDE_FIND = 'MUSHI_UPKEEP_FIND'

export type FindResult = { ok: true; found: FoundItem[]; missing: string[] } | { ok: false; detail: string; /** The project has no tool at all; nothing failed. */ noTool?: true }

/** A checkout, with the one way to read and to start things in it: on this machine, or in the worker's sandbox. */
export interface Place {
  folder: string
  run(command: readonly string[], env?: Record<string, string>): Promise<Proc>
  text(file: string): string | null
  /** The words that start a tool the project has installed. */
  tool(name: string): Promise<string[] | null>
  /** Runs a command that writes into the folder it is given, outside the project, and gives one file of it. */
  report(command: (out: string) => string[], file: string): Promise<{ r: Proc; text: string | null }>
  /** This runs inside the project's own `find` command. */
  insideFind?: boolean
}

/** The project's commands run as the person. */
export function hostPlace(folder: string, env: NodeJS.ProcessEnv): Place {
  const run: Place['run'] = (command, more = {}) => runCommand(folder, command, { ...env, ...more })
  return {
    folder,
    run,
    text: (file) => textOf(folder, file),
    tool: async (name) => {
      const bin = toolBin(folder, name)
      return bin ? [process.execPath, bin] : null
    },
    report: async (command, file) => {
      const out = mkdtempSync(join(tmpdir(), 'mushi-report-'))
      try {
        const r = await run(command(out))
        return { r, text: textOf(out, file) }
      } finally {
        rmSync(out, { recursive: true, force: true, maxRetries: 5 })
      }
    },
    insideFind: !!env[INSIDE_FIND],
  }
}

/** Start one of the project's commands without a shell. */
async function runCommand(folder: string, command: readonly string[], env: NodeJS.ProcessEnv): Promise<Proc> {
  const cmd: [string, string[]] = [command[0]!, command.slice(1)]
  const isManager = ['npm', 'pnpm', 'yarn', 'bun'].includes(cmd[0])
  const spawnable = isManager ? windowsInstaller(cmd, process.platform, process.execPath, existsSync, (process.env['PATH'] ?? '').split(';')) : cmd
  if (!spawnable) return { code: null, stdout: '', stderr: `${cmd[0]} was not found next to this Node or on PATH`, timedOut: false }
  return runProc(spawnable[0], spawnable[1], { cwd: folder, env, timeoutMs: COMMAND_TIMEOUT_MS, maxBytes: MAX_BYTES })
}

export const passed = (r: Proc) => r.code === 0 && !r.timedOut
export const tail = (r: Proc) => (r.timedOut ? `stopped after ${COMMAND_TIMEOUT_MS / 60_000} minutes` : failureTail(r))

type FindConfig = Pick<UpkeepConfig, 'find' | 'readers' | 'neverTouch' | 'neverTouchWords'>

export async function findItems(place: Place, config: FindConfig | null, log: (line: string) => void): Promise<FindResult> {
  const r = await readList(place, config, log)
  return r.ok ? { ...r, found: forPersons(place, r.found, config) } : r
}

/** The first of these files on the project's own list of files to leave alone. */
export function ownFile(files: readonly string[], neverTouch: readonly string[]): string | null {
  const own = neverTouch.filter((g) => g.trim()).map(globToRegExp)
  return files.map(norm).find((f) => own.some((re) => re.test(f))) ?? null
}

/** Marks what is for a person. The words and paths a project adds are known here only, so the list has to carry the answer. */
function forPersons(place: Place, found: readonly FoundItem[], config: FindConfig | null): FoundItem[] {
  const words = config?.neverTouchWords ?? []
  const seen = new Map<string, PersonWord | null>()
  const at = (file: string) => {
    if (!seen.has(file)) seen.set(file, personWord(file, place.text(file) ?? '', words))
    return seen.get(file)!
  }
  return found.map((f) => {
    const listed = ownFile(f.files, config?.neverTouch ?? [])
    if (listed) return { ...f, forPerson: { name: listed.slice(0, 200), word: 'neverTouch' } }
    const why = f.kind === 'backlog' ? undefined : f.files.map(at).find((p) => p !== null)
    return why ? { ...f, forPerson: { name: why.name.slice(0, 200), word: why.word } } : f
  })
}

async function readList(place: Place, config: FindConfig | null, log: (line: string) => void): Promise<FindResult> {
  if (config?.find && !place.insideFind) {
    log(`  list: ${config.find.join(' ')}`)
    const r = await place.run(config.find, { [INSIDE_FIND]: '1' })
    // A finder may end with an error code because it found something: the list is what counts.
    const found = r.timedOut ? null : parseFound(r.stdout)
    return found ? { ok: true, found, missing: [] } : { ok: false, detail: passed(r) ? 'It printed no {"items": […]} list.' : tail(r) }
  }
  const found: FoundItem[] = []
  const missing: string[] = []
  for (const t of TOOLS) {
    const start = await place.tool(t.name)
    if (!start) {
      missing.push(`${t.title} is not installed in this project, so nobody looked for ${t.finds}.`)
      continue
    }
    const words = config?.readers[t.name]
    log(`  list: ${[t.name, ...(words ?? [])].join(' ')}`)
    const r = await t.read({ place, start, words, log })
    if (typeof r === 'string') return { ok: false, detail: `${t.title}: ${r}` }
    found.push(...r)
  }
  if (missing.length === TOOLS.length) {
    return { ok: false, noTool: true, detail: `${missing.join(' ')} Install one of them, or name a "find" command in ${UPKEEP_CONFIG_PATH} that prints {"items": […]}.` }
  }
  return { ok: true, found: [...new Map(found.map((f) => [upkeepKey(f), f])).values()], missing }
}

interface ToolRun {
  place: Place
  start: string[]
  /** The project's own words for this tool; undefined when it names none. */
  words: readonly string[] | undefined
  log: (line: string) => void
}

const TOOLS = [
  { name: 'knip', title: 'Knip', finds: 'unused code', read: readKnip },
  { name: 'jscpd', title: 'jscpd', finds: 'copied code', read: readJscpd },
] as const

function packageJson(text: string | null): Record<string, unknown> | null {
  const v = json(text ?? '')
  return isObject(v) ? v : null
}

/** The file that starts a tool the project has installed. Node starts it, so Windows needs no `.cmd`. */
function toolBin(folder: string, name: string): string | null {
  const dir = join(folder, 'node_modules', name)
  const bin = packageJson(textOf(dir, 'package.json'))?.['bin'] as string | Record<string, string> | undefined
  const file = typeof bin === 'string' ? bin : bin?.[name]
  return file && existsSync(join(dir, file)) ? join(dir, file) : null
}

function textOf(folder: string, file: string): string | null {
  try {
    return readFileSync(join(folder, file), 'utf8')
  } catch {
    return null
  }
}

// ── Knip ────────────────────────────────────────────────────────────────────

async function readKnip(t: ToolRun): Promise<FoundItem[] | string> {
  if (!t.words) knipHint(t)
  const r = await t.place.run([...t.start, ...(t.words ?? []), '--no-progress', '--reporter', 'json'])
  // 0: nothing found, 1: found something, anything else: it did not look.
  if (r.timedOut || (r.code !== 0 && r.code !== 1)) return tail(r)
  return knipItems(r.stdout, t.place.text) ?? 'it printed no JSON list that this version can read.'
}

/** Knip run with other settings than the project's own finds other things; its scripts say how it is meant to run. */
function knipHint(t: ToolRun): void {
  const scripts = Object.entries((packageJson(t.place.text('package.json'))?.['scripts'] ?? {}) as Record<string, unknown>)
  const own = scripts.find(([, s]) => typeof s === 'string' && /(?:^|\s)knip\s(?:.*\s)?(?:-c|--config|--production|--strict)(?:[\s=]|$)/.test(s))
  if (own) t.log(`  Your script "${own[0]}" runs Knip with options of its own. To use them here too, name them in ${UPKEEP_CONFIG_PATH}, for example {"readers": {"knip": ["--production"]}}.`)
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** @internal Exported for tests. One item per name, so "leave this one alone" survives any other change to the file. */
export function knipItems(stdout: string, read: (file: string) => string | null): FoundItem[] | null {
  // A settings file that Knip loads may print lines of its own; the list is the last line then.
  const v = json(stdout) ?? json(stdout.trim().split('\n').pop() ?? '')
  if (!isObject(v) || !Array.isArray(v['issues'])) return null
  const items: FoundItem[] = []
  const wholeFile = (file: string) => {
    items.push({ tool: 'knip', rule: 'files', kind: 'unused', names: [], files: [norm(file)], size: lineCount(read(file)), wholeFile: true })
  }
  // Up to version 5 the unused files stand beside the issues.
  if (Array.isArray(v['files'])) for (const f of v['files']) if (typeof f === 'string') wholeFile(f)
  for (const i of v['issues']) {
    if (!isObject(i) || typeof i['file'] !== 'string') return null
    const file = i['file']
    if (Array.isArray(i['files']) && i['files'].length > 0) {
      wholeFile(file)
      continue
    }
    const text = read(file)
    for (const rule of ['exports', 'types'] as const) {
      const list = i[rule]
      if (!Array.isArray(list)) continue
      for (const e of list) {
        if (!isObject(e) || typeof e['name'] !== 'string') return null
        const line = typeof e['line'] === 'number' ? e['line'] : null
        items.push({ tool: 'knip', rule, kind: 'unused', names: [e['name']], files: [norm(file)], ...inItsFile(text, e['name'], line), ...(line === null ? {} : { line }) })
      }
    }
  }
  return items
}

const lineCount = (text: string | null) => (text ? text.replace(/\n$/, '').split('\n').length : 0)
const indent = (l: string) => l.length - l.trimStart().length

/**
 * About how many lines a name takes in its file, and whether the file uses it itself. Knip points at the
 * export, which can stand apart from the declaration (`export { name }`): both belong to the name.
 */
function inItsFile(text: string | null, name: string, line: number | null): { size: number; usedInFile?: true } {
  const lines = text?.split('\n') ?? []
  const declared = new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:function\\s*\\*?|const|let|var|class|type|interface|(?:const\\s+)?enum)\\s+${name.replace(/[^\p{L}\p{N}_]/gu, '\\$&')}(?![\\w$])`, 'u')
  const own = new Set<number>()
  for (const at of [line ?? 0, lines.findIndex((l) => declared.test(l)) + 1]) {
    if (at > 0) for (let i = 0; i < declarationLines(lines, at); i++) own.add(at + i)
  }
  const used = hiddenInstead(name, lines.filter((_, i) => !own.has(i + 1)).join('\n'))
  return { size: Math.max(1, own.size), ...(used ? { usedInFile: true as const } : {}) }
}

/** Up to the line that closes a declaration, read from the indentation. */
function declarationLines(lines: readonly string[], line: number): number {
  const first = lines[line - 1]
  if (first === undefined) return 1
  for (let i = line; i < lines.length; i++) {
    const l = lines[i]!
    if (!l.trim() || indent(l) > indent(first)) continue
    return /^\s*[)}\]>]/.test(l) ? i - line + 2 : 1 + lines.slice(line, i).filter((x) => x.trim()).length
  }
  return 1 + lines.slice(line).filter((x) => x.trim()).length
}

// ── jscpd ───────────────────────────────────────────────────────────────────

/** What a project without settings for jscpd gets: larger copies, in code people write. */
const JSCPD_DEFAULTS = [
  '--min-lines',
  '12',
  '--min-tokens',
  '100',
  '--ignore',
  ['node_modules', 'dist', 'build', 'vendor', 'generated', '__tests__', 'tests', 'test', 'e2e', 'locales', 'i18n', 'messages'].map((d) => `**/${d}/**`).concat('**/*.test.*', '**/*.spec.*', '**/*.generated.*', '**/*.min.*').join(','),
]
/** Texts, data and styles: a copy in them is no code to give one place. */
const NOT_CODE = new Set(['markdown', 'txt', 'json', 'json5', 'yaml', 'toml', 'ini', 'properties', 'csv', 'markup', 'xml', 'svg', 'html', 'css', 'scss', 'sass', 'less', 'sql'])

const jscpdSettings = (place: Place) => ['.jscpd.json', '.config/jscpd.json', '.config/.jscpd.json'].some((f) => existsSync(join(place.folder, f))) || packageJson(place.text('package.json'))?.['jscpd'] !== undefined

async function readJscpd(t: ToolRun): Promise<FoundItem[] | string> {
  // Its report holds the copied code, so it is written outside the project and removed again.
  const words = t.words ?? (jscpdSettings(t.place) ? [] : JSCPD_DEFAULTS)
  const { r, text } = await t.place.report((out) => [...t.start, ...words, '--reporters', 'json', '--output', out], 'jscpd-report.json')
  // It may end with an error code because there are many copies: the report is what counts.
  return r.timedOut || text === null ? tail(r) : jscpdItems(text, t.place.folder)
}

/** @internal Exported for tests. Pairs of the same text are one item: a copy in three files is one thing to solve. */
export function jscpdItems(report: string, folder: string): FoundItem[] | string {
  const v = json(report)
  if (!isObject(v) || !Array.isArray(v['duplicates'])) return 'its report has a form that this version cannot read.'
  const total = isObject(v['statistics']) ? v['statistics']['total'] : null
  if (isObject(total) && total['sources'] === 0) return 'it looked at no files. Check its settings in this project.'
  const byHash = new Map<string, FoundItem>()
  for (const d of v['duplicates']) {
    const places = isObject(d) ? [d['firstFile'], d['secondFile']] : []
    if (!isObject(d) || typeof d['fragment'] !== 'string' || typeof d['lines'] !== 'number' || !places.every((p) => isObject(p) && typeof p['name'] === 'string')) return 'its report has a form that this version cannot read.'
    if (NOT_CODE.has(String(d['format']))) continue
    const files = places.map((p) => {
      const name = (p as { name: string }).name
      return norm(isAbsolute(name) ? relative(folder, name) : name)
    })
    // Given a folder to look in, jscpd names files from there: another file of that name could stand at the top.
    const lost = files.find((f) => !existsSync(join(folder, f)))
    if (lost) return `it names ${lost}, which is not there from the top folder. Leave folders out of its settings here and use its "ignore" or "pattern" instead.`
    const hash = createHash('sha256').update(d['fragment'].replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 32)
    const start = (d['firstFile'] as Record<string, unknown>)['start']
    const item = byHash.get(hash) ?? { tool: 'jscpd', rule: 'copy', kind: 'copied', names: [], files: [], size: d['lines'], hash, ...(typeof start === 'number' ? { line: start } : {}) }
    item.files = [...new Set([...item.files, ...files])].sort()
    byHash.set(hash, item)
  }
  return [...byHash.values()]
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

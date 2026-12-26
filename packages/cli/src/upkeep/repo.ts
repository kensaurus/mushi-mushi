/**
 * FILE: packages/cli/src/upkeep/repo.ts
 * PURPOSE: What an upkeep job reads from git (ADR 0161). `send` and `prove` compare two commits, never a
 *          folder: a folder can change while it is read, and `prove` may run on another machine.
 *
 *          Every option that changes how git prints a difference is given, so a person's own git
 *          settings cannot change what the limits see.
 */

import { MushiCliError } from '../errors.js'
import { filesNamedByReport, judgeNamedCommit, namedCommits, touchesNamedFile } from '../commands/already-fixed-proof.js'
import { failureTail, hostGitRun } from '../commands/work.js'
import type { FoundItem, UpkeepConfig, UpkeepJob } from './job.js'
import { isTestPath, norm, type PrFile } from './shared/diff-analysis.ts'
import { closesOnly, openRows, rowOf, type BacklogRow } from './shared/upkeep-backlog.ts'
import { importsOneOf, personWord, personWordIn, UPKEEP_USED_BY, type PersonWord, type UsedBy } from './shared/upkeep-names.ts'
import { checkUpkeepCommit, checkUpkeepDiff, checkUpkeepScope, hiddenInstead, UPKEEP_LIMITS, type UpkeepItem, type UpkeepNumbers, type UpkeepProblem } from './shared/upkeep.ts'

const MAX_BYTES = 20_000_000
/** Far above any limit: past it the files are only counted. */
const MAX_FILES = 200
const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '-M50%', '--diff-algorithm=myers']
/** A link and another repository inside this one: neither is a file with lines to count. */
const SPECIAL_MODES = new Set(['120000', '160000'])

/** One git answer as it is, or null when git failed or printed more than is read. */
async function read(cwd: string, args: string[]): Promise<string | null> {
  const r = await hostGitRun('git', ['-c', 'core.quotepath=off', ...args], { cwd, maxBytes: MAX_BYTES })
  return r.code === 0 && r.stdout.length < MAX_BYTES ? r.stdout : null
}

async function must(cwd: string, args: string[]): Promise<string> {
  const r = await hostGitRun('git', args, { cwd, maxBytes: MAX_BYTES })
  if (r.code !== 0) throw new MushiCliError('E_INTERNAL', `git ${args[0]} failed: ${failureTail(r)}`)
  return r.stdout.trim()
}

/** A file as it is in a commit; null when it is not there. */
function fileAt(cwd: string, commit: string, path: string): Promise<string | null> {
  return read(cwd, ['cat-file', 'blob', `${commit}:${path}`])
}

/** The changed files between two commits, the way GitHub lists those of a pull request. @internal Exported for tests. */
export async function changedFiles(cwd: string, from: string, to: string): Promise<{ files: PrFile[]; complete: boolean }> {
  const raw = await read(cwd, [...DIFF, '--raw', '-z', from, to, '--'])
  if (raw === null) throw new MushiCliError('E_INTERNAL', 'git could not list the changed files.')
  const parts = raw.split('\0')
  const rows: Array<{ status: string; path: string; before: string | null; special: boolean }> = []
  for (let i = 0; i < parts.length && parts[i]; ) {
    const [modeBefore, modeAfter, , , letter] = parts[i]!.replace(/^:/, '').split(' ') as [string, string, string, string, string]
    const moved = letter[0] === 'R' || letter[0] === 'C'
    const status = { A: 'added', D: 'removed', R: 'renamed', C: 'added' }[letter[0]!] ?? 'modified'
    rows.push({
      status,
      path: parts[i + (moved ? 2 : 1)]!,
      before: letter[0] === 'R' ? parts[i + 1]! : null,
      special: SPECIAL_MODES.has(modeBefore) || SPECIAL_MODES.has(modeAfter) || letter[0] === 'T',
    })
    i += moved ? 3 : 2
  }
  let complete = rows.length <= MAX_FILES
  const files: PrFile[] = []
  for (const r of rows) {
    const text = !complete || r.special ? null : await read(cwd, [...DIFF, '-U3', from, to, '--', ...[r.before, r.path].filter((p) => p !== null).map((p) => `:(literal)${p}`)])
    if (text === null && !r.special) complete = false
    const at = text?.indexOf('\n@@') ?? -1
    const patch = at < 0 ? null : text!.slice(at + 1).replace(/\n$/, '')
    const lines = patch?.split('\n') ?? []
    files.push({
      filename: r.path,
      status: r.status,
      patch,
      additions: lines.filter((l) => l.startsWith('+')).length,
      deletions: lines.filter((l) => l.startsWith('-')).length,
      previous_filename: r.before,
    })
  }
  return { files, complete }
}

const wordRe = (word: string) => new RegExp(`(?<![\\w$])${word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\w$])`)
/** A line that brings code in from elsewhere, in the languages the finders read. */
const BRINGS_IN = /\b(?:import|from|require(?:_relative|_once)?|include(?:_once)?|use|using|mod|source|load)\b/

/** The word other files import a file by: its name, or its folder's for index files and Go packages. */
function importWords(path: string): string[] {
  const parts = path.split('/')
  const base = parts.pop()!.replace(/\.[^.]+$/, '')
  const folder = parts.pop()
  const byFolder = /^(?:index|mod|__init__|main|lib)$/.test(base) || /\.go$/.test(path)
  return byFolder && folder ? [folder] : [base]
}

/** Files that import the item's files at a commit, or name the unused code. @internal Exported for tests. */
export async function importersAt(cwd: string, commit: string, item: UpkeepItem): Promise<Set<string>> {
  const out = new Set<string>()
  const search = async (word: string, keep: (line: string) => boolean) => {
    const found = await read(cwd, ['grep', '-I', '-n', '-z', '-F', '-e', word, commit, '--'])
    for (const row of (found ?? '').split('\n')) {
      const [place, , ...text] = row.split('\0')
      if (place && keep(text.join('\0'))) out.add(norm(place.slice(commit.length + 1)))
    }
  }
  for (const f of item.files) {
    for (const w of importWords(f)) await search(w, (l) => BRINGS_IN.test(l) && wordRe(w).test(l))
  }
  if (item.kind === 'unused') for (const n of item.names) await search(n, (l) => wordRe(n).test(l))
  return out
}

/** The first of the item's files that a person has to change because of a name it imports or exports. */
export async function personAt(cwd: string, commit: string, item: UpkeepItem, words: readonly string[]): Promise<(PersonWord & { file: string }) | null> {
  if (item.kind === 'backlog') return null
  for (const file of item.files) {
    const why = personWord(file, (await fileAt(cwd, commit, file)) ?? '', words)
    if (why) return { ...why, file }
  }
  return null
}

export const personText = (p: PersonWord & { file: string }) => `${p.file} has "${p.word}" in it (${p.name.slice(0, 200)}). A person changes such files.`

/** Files that import the item's files and deal with money, sign-in or the like: for the person who merges, at most three. */
export async function usedByAt(cwd: string, commit: string, item: UpkeepItem, words: readonly string[]): Promise<UsedBy[]> {
  if (item.kind === 'backlog') return []
  const own = new Set(item.files.map(norm))
  const files = [...(await importersAt(cwd, commit, item))].filter((f) => !own.has(f) && !isTestPath(f)).sort()
  const out: UsedBy[] = []
  for (let i = 0; i < files.length && out.length < UPKEEP_USED_BY; i += 8) {
    const some = await Promise.all(
      files.slice(i, i + 8).map(async (file) => {
        const text = (await fileAt(cwd, commit, file)) ?? ''
        const why = importsOneOf(file, text, item.files) ? (personWordIn([file], words) ?? personWord(file, text, words)) : null
        return why ? [{ file, word: why.word }] : []
      }),
    )
    out.push(...some.flat())
  }
  return out.slice(0, UPKEEP_USED_BY)
}

/** The row of a backlog item at a commit; null when it is closed or gone. */
export async function backlogRowAt(cwd: string, commit: string, item: UpkeepItem): Promise<BacklogRow | null> {
  const text = await fileAt(cwd, commit, item.files[0]!)
  return text === null ? null : rowOf(openRows(text), item)
}

const rowFiles = (row: BacklogRow) => filesNamedByReport({ summary: row.text })

/**
 * The open rows that name a file which has changed since the row was written: the ones that may be done
 * already. Gives places and ids, never what a row says.
 */
export async function findBacklog(cwd: string, path: string): Promise<{ found: FoundItem[]; missing: string[] }> {
  const text = await fileAt(cwd, 'HEAD', path)
  if (text === null) return { found: [], missing: [`${path} is not in the last commit, so nobody looked for backlog rows.`] }
  if ((await must(cwd, ['rev-parse', '--is-shallow-repository'])) === 'true') {
    return { found: [], missing: ['This clone holds only part of the history, so nobody looked for backlog rows. Run: git fetch --unshallow'] }
  }
  const [blame, tree] = await Promise.all([read(cwd, ['blame', '-s', '-l', '--root', 'HEAD', '--', path]), read(cwd, ['ls-tree', '-r', '-z', '--name-only', 'HEAD'])])
  if (blame === null || tree === null) throw new MushiCliError('E_INTERNAL', `git could not say when the rows of ${path} were written.`)
  const written = blame.split('\n').map((l) => l.slice(0, 40))
  const files = tree.split('\0').filter(Boolean)
  const found: FoundItem[] = []
  const one = async (row: BacklogRow) => {
    const named = rowFiles(row)
    const places = files.filter((f) => touchesNamedFile([f], named) !== null)
    if (places.length === 0) return
    const changed = await read(cwd, ['rev-list', '-1', `${written[row.line - 1]}..HEAD`, '--', ...places.map((f) => `:(literal)${f}`)])
    if (changed?.trim()) found.push({ tool: 'backlog', rule: 'open-row', kind: 'backlog', names: row.id ? [row.id] : [], files: [path], size: 1, line: row.line, ...(row.id ? {} : { hash: row.print }) })
  }
  const rows = openRows(text)
  for (let i = 0; i < rows.length; i += 8) await Promise.all(rows.slice(i, i + 8).map(one))
  return { found: found.sort((a, b) => a.line! - b.line!), missing: [] }
}

/** A closed row has to name the commit that did the work; the same proof as for "already fixed" (ADR 0082). */
async function checkBacklogRow(cwd: string, job: UpkeepJob, commit: string): Promise<UpkeepProblem[]> {
  const file = job.item.files[0]!
  const no = (code: UpkeepProblem['code'], text: string): UpkeepProblem[] => [{ code, file, text }]
  const [before, after] = await Promise.all([fileAt(cwd, job.start, file), fileAt(cwd, commit, file)])
  const row = before === null ? null : rowOf(openRows(before), job.item)
  if (before === null || row === null) return no('no_change', 'The row was not open when this job started.')
  if (after === null) return no('file_deleted', `It deletes ${file}.`)
  const closed = closesOnly(row, before, after)
  if (!closed.ok) return no('out_of_scope', closed.reason)
  const written = (await must(cwd, ['blame', '-s', '-l', '--root', `-L${row.line},${row.line}`, job.start, '--', file])).slice(0, 40)
  const createdAt = await must(cwd, ['show', '-s', '--format=%cI', written])
  // Commits that the row named itself are part of its story, not of this answer.
  const old = new Set(row.text.match(/\b[0-9a-f]{7,40}\b/g) ?? [])
  const shas = namedCommits(closed.added.join('\n').replace(/\b[0-9a-f]{7,40}\b/g, (s) => (old.has(s) ? '' : s)))
  let reason = 'it names no commit'
  for (const sha of shas) {
    const about = await read(cwd, ['show', '-s', '--format=%cI', `${sha}^{commit}`])
    if (about === null) {
      reason = `commit ${sha} is not in this repository`
      continue
    }
    const onStart = await hostGitRun('git', ['merge-base', '--is-ancestor', sha, job.start], { cwd })
    // Against the first parent, so a merge shows what it brought.
    const files = await read(cwd, ['show', '--first-parent', '--name-only', '-z', '--format=', sha])
    const said = judgeNamedCommit({ sha, committedAt: about.trim(), onDefaultBranch: onStart.code === 0, files: (files ?? '').split('\0').map((f) => f.trim()).filter(Boolean) }, { createdAt, named: rowFiles(row) })
    if (said.ok) return []
    reason = said.reason.replace(/the report/g, 'the row')
  }
  return no('not_shown', `Nothing shows that the row is done: ${reason}.`)
}

/** Whether the item is still in the code. Reads its files only. */
export async function itemThere(cwd: string, commit: string, item: UpkeepItem): Promise<boolean> {
  if (item.kind === 'backlog') return (await backlogRowAt(cwd, commit, item)) !== null
  const texts = await Promise.all(item.files.map((f) => fileAt(cwd, commit, f)))
  if (item.kind !== 'unused') return texts.every((t) => t !== null)
  if (item.wholeFile) return texts.some((t) => t !== null)
  return item.names.some((n) => texts.some((t) => t !== null && hiddenInstead(n, t)))
}

/** Whether a listed name, or a whole listed file (null), was written by the job: it is in none of these files at the start. */
export async function isNewCode(cwd: string, start: string, found: { file: string; name: string | null }, item: UpkeepItem): Promise<boolean> {
  if (found.name === null) return (await fileAt(cwd, start, found.file)) === null
  const texts = await Promise.all([found.file, ...item.files].map((f) => fileAt(cwd, start, f)))
  return !texts.some((t) => t !== null && wordRe(found.name!).test(t))
}

/** The project's own settings at the start commit, so a job cannot change what checks it. */
export async function configAt<T extends UpkeepConfig>(cwd: string, commit: string, path: string, parse: (text: string) => T): Promise<T> {
  const text = await fileAt(cwd, commit, path)
  if (text === null) {
    throw new MushiCliError(
      'E_FILE_NOT_FOUND',
      `${path} is not in the commit this job starts from.`,
      `Add ${path} with the commands that check this project, for example {"typecheck": ["npm", "run", "typecheck"], "test": ["npm", "test"]}, and commit it.`,
    )
  }
  return parse(text)
}

/** Every limit that can be checked without running anything from the repository. */
export async function checkCommit(cwd: string, job: UpkeepJob, commit: string, config: UpkeepConfig): Promise<{ problems: UpkeepProblem[]; numbers: UpkeepNumbers }> {
  const { item, start } = job
  const parents = (await must(cwd, ['rev-list', '--parents', '-n', '1', commit])).split(' ').slice(1)
  const { files, complete } = await changedFiles(cwd, start, commit)
  // What a test imported from the item decides which of its assertions may leave.
  const before = new Map<string, string>()
  if (item.kind === 'unused' && complete) {
    for (const f of files.filter((x) => x.deletions > 0 && isTestPath(x.filename))) {
      const text = await fileAt(cwd, start, f.filename)
      if (text !== null) before.set(norm(f.filename), text)
    }
  }
  const { problems, numbers } = checkUpkeepDiff(item, files, { complete, neverTouch: config.neverTouch, before })
  const parent = checkUpkeepCommit({ parents, expected: start })
  if (parent) problems.unshift(parent)
  const person = await personAt(cwd, start, item, config.neverTouchWords)
  if (person) problems.push({ code: 'never_touch', file: person.file, text: personText(person) })
  if (files.length > 0 && files.length <= UPKEEP_LIMITS[item.kind].files) problems.push(...checkUpkeepScope(item, files, await importersAt(cwd, start, item)))
  if (item.kind === 'backlog' && files.length > 0) problems.push(...(await checkBacklogRow(cwd, job, commit)))
  if (item.kind === 'unused' && files.length > 0) {
    for (const f of item.files) {
      const after = await fileAt(cwd, commit, f)
      if (after === null) continue
      if (item.wholeFile) problems.push({ code: 'still_there', file: f, text: `${f} is still there.` })
      for (const n of item.names) if (hiddenInstead(n, after)) problems.push({ code: 'still_there', file: f, text: `${n} is still in ${f}.` })
    }
  }
  return { problems, numbers }
}

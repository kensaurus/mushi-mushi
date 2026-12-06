/**
 * Nothing that changes an app on its own starts switched on (console consistency pass, 2026-12-06).
 *
 * The skill-run form on /credits started with "Merge each round when the AI review approves and
 * CI passes" already on, so one press of Start could land code on the app's main branch without
 * the person ever choosing it. A choice that merges, ships, deploys, publishes, removes or revokes
 * starts off; the person turns it on. (Mushi check's destructive-preselected rule reads the same
 * shape in pull requests for removals; this covers the console's own form state, merges included.)
 *
 * Read from the source: a `useState(true)` (or `useState<boolean>(true)`) whose state name says one
 * of those actions. A saved setting that loads its value from the server is not a default and is
 * not matched (it starts from the server's value, not from `true`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const CONSEQUENCE = /merge|ship|deploy|publish|release|remove|delete|revoke|purge|wipe|close|dismiss/i
const STARTS_ON = /const\s*\[\s*(\w+)\s*,\s*\w+\s*\]\s*=\s*useState(?:<boolean>)?\(\s*true\s*\)/

/** Lines whose form state for a consequential action starts switched on. */
export function startsOnLines(source: string): number[] {
  const out: number[] = []
  source.split('\n').forEach((line, i) => {
    const m = STARTS_ON.exec(line)
    if (m && CONSEQUENCE.test(m[1]!)) out.push(i + 1)
  })
  return out
}

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('a consequential choice starts off', () => {
  it('no console form starts a merge, ship, deploy, publish or removal switched on', () => {
    const hits = sourceFiles(SRC).flatMap((p) =>
      startsOnLines(readFileSync(p, 'utf8')).map((l) => `${relative(SRC, p).split(sep).join('/')}:${l}`),
    )
    expect(hits).toEqual([])
  })

  // RED on the form the pass found: the skill run's merge switch.
  it('catches the shapes it bans, and leaves the rest alone', () => {
    expect(startsOnLines('  const [autoMerge, setAutoMerge] = useState(true)')).toEqual([1])
    expect(startsOnLines('const [removeOld, setRemoveOld] = useState<boolean>(true)')).toEqual([1])
    expect(startsOnLines('  const [autoMerge, setAutoMerge] = useState(false)')).toEqual([])
    expect(startsOnLines('  const [loading, setLoading] = useState(true)')).toEqual([])
    expect(startsOnLines('  const [enabled, setEnabled] = useState(true)')).toEqual([])
  })
})

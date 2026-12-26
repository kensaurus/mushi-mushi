/**
 * FILE: apps/admin/src/components/inventory/mapActions.ts
 * PURPOSE: One list of the app's actions for /inventory, joined from the two places that know them. The
 *          story tree has the state Mushi Mushi worked out from its checks; the map file has the page, the
 *          API calls, the tables and the tests. The page read each alone and contradicted itself
 *          (2026-12-24): a broken action was green on the page map, and an action with a test said "0 tests".
 */

import type { RunStatus } from '../signal/StatusMark'

export interface StoryNode {
  id: string
  label: string
  metadata?: Record<string, unknown> | null
  actions: Array<{ id: string; label: string; status: string; metadata?: Record<string, unknown> | null }>
}

export interface Story {
  id: string
  title: string
  persona: string | null
  goal: string | null
  description: string | null
  tags: string[]
  actions: MapAction[]
}

export interface MapAction {
  /** The graph node's id, or its name in the map while no story leads to that node. */
  id: string
  /** Null: what the checks and probes stored about it cannot be asked for. */
  nodeId: string | null
  /** `app/page/element#type`, the same in the map file and in the graph. */
  key: string
  title: string
  /** What the checks found; null for an action no story leads to, whose state the server does not send. */
  status: string | null
  /** What the map file says about itself. */
  claimed: string | null
  /** The map file no longer has this action. */
  left: boolean
  pagePath: string | null
  storyId: string | null
  storyTitle: string | null
  calls: Array<{ method: string; path: string }>
  reads: string[]
  writes: Array<{ table: string; operation: string }>
  tests: Array<{ file: string; name: string; framework: string | null }>
  lastVerified: string | null
  expected: string[]
  /** Everything stored about it. */
  raw: Record<string, unknown>
}

interface Word {
  mark: RunStatus
  /** The state in words; it is the row's own second line. */
  word: string
  /** After a number, for a story: "2 stopped working". */
  many: string
  /** What it means and what decides it. */
  means: string
}

const WORDS: Record<string, Word> = {
  regressed: { mark: 'failed', word: 'Stopped working', many: 'stopped working', means: 'It worked before. A test, a live probe or a code check now fails on it.' },
  stub: { mark: 'failed', word: 'No code yet', many: 'with no code yet', means: 'It is on the page and nothing runs when a person uses it.' },
  mocked: { mark: 'slow', word: 'Uses fake data', many: 'with fake data', means: 'It answers with sample data, not with what your backend holds.' },
  unknown: { mark: 'idle', word: 'Not checked yet', many: 'not checked yet', means: 'No check has read it so far.' },
  wired: { mark: 'waiting', word: 'Has code, no proof', many: 'with no proof yet', means: 'It calls your backend. No passing test proves yet that it works.' },
  verified: { mark: 'passed', word: 'Proven by a test', many: 'proven by a test', means: 'A test covers it and passes.' },
}

/** Worst first: what a person has to look at before what is fine. */
const ORDER = ['regressed', 'stub', 'mocked', 'unknown', 'wired', 'verified']

/** How many actions are in each state, the worst first, as the server counts them. */
export const stateCounts = (summary: Record<string, unknown>): Array<{ state: string; mark: RunStatus; words: string; count: number }> =>
  ORDER.map((state) => ({ state, mark: WORDS[state]!.mark, words: WORDS[state]!.many, count: Number(summary[state] ?? 0) })).filter((c) => c.count > 0)

export const statusWord = (status: string | null | undefined): Word => WORDS[(status ?? 'unknown').toLowerCase()] ?? WORDS.unknown!

const rankOf = (a: MapAction) => {
  const at = ORDER.indexOf((a.status ?? 'unknown').toLowerCase())
  return at < 0 ? ORDER.indexOf('unknown') : at
}
const byWorst = (a: MapAction, b: MapAction) => rankOf(a) - rankOf(b)

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object') : [])
const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const tableName = (d: Record<string, unknown>) => (text(d.schema) && d.schema !== 'public' ? `${String(d.schema)}.${String(d.table)}` : String(d.table ?? ''))

/** @internal Exported for tests. What must happen when a person uses it, one short line per thing the map file asks for. */
export function expectedLines(raw: unknown): string[] {
  const o = record(raw)
  if (!o) return []
  const out: string[] = []
  const summary = text(o.summary)
  if (summary) out.push(summary)
  const answer = record(o.response)
  const codes = Array.isArray(answer?.status_in) ? answer.status_in.map(String) : []
  if (codes.length > 0) out.push(`The API answers ${codes.join(' or ')}.`)
  for (const j of list(answer?.json_path)) {
    const value = j.value === undefined ? '' : ` ${typeof j.value === 'string' ? j.value : JSON.stringify(j.value)}`
    out.push(`In the answer, ${String(j.path)} ${String(j.op ?? '').replace(/_/g, ' ')}${value}.`.replace(' .', '.'))
  }
  const db = record(o.database)
  if (db?.table) out.push(`In the table ${tableName(db)}: ${String(db.expect ?? 'row_exists').replace(/_/g, ' ')}${db.min_count == null ? '' : `, at least ${String(db.min_count)}`}.`)
  const ui = record(o.ui)
  const shown = Array.isArray(ui?.visible_text) ? ui.visible_text.map(String) : text(ui?.visible_text) ? [String(ui?.visible_text)] : []
  if (shown.length > 0) out.push(`The page shows ${shown.map((t) => `"${t}"`).join(' and ')}.`)
  if (text(ui?.route_change_to)) out.push(`The page changes to ${String(ui?.route_change_to)}.`)
  return out
}

function fromFile(el: Record<string, unknown>) {
  return {
    calls: list(el.backend).filter((b) => text(b.method) && text(b.path)).map((b) => ({ method: String(b.method), path: String(b.path) })),
    reads: list(el.db_reads).filter((d) => text(d.table)).map(tableName),
    writes: list(el.db_writes).filter((d) => text(d.table)).map((d) => ({ table: tableName(d), operation: text(d.operation) ?? 'write' })),
    tests: list(el.verified_by).filter((t) => text(t.file) && text(t.name)).map((t) => ({ file: String(t.file), name: String(t.name), framework: text(t.framework) })),
  }
}

/** The stories and every action of the map, the worst first in each. */
export function joinMap(parsed: Record<string, unknown> | null | undefined, tree: readonly StoryNode[]): { stories: Story[]; actions: MapAction[] } {
  const appId = text(record(parsed?.app)?.id)
  const named = new Map(tree.map((s) => [s.label, text(s.metadata?.title) ?? s.label]))
  for (const s of list(parsed?.user_stories)) if (text(s.id) && text(s.title)) named.set(String(s.id), String(s.title))

  const inFile = new Map<string, { page: Record<string, unknown>; el: Record<string, unknown> }>()
  for (const page of list(parsed?.pages)) {
    for (const el of list(page.elements)) inFile.set(`${appId ? `${appId}/` : ''}${String(page.id)}/${String(el.id)}#${String(el.type)}`, { page, el })
  }

  const actions: MapAction[] = []
  const stories: Story[] = tree.map((s) => {
    const meta = s.metadata ?? {}
    const story: Story = {
      id: s.id,
      title: named.get(s.label) ?? s.label,
      persona: text(meta.persona),
      goal: text(meta.goal),
      description: text(meta.description),
      tags: Array.isArray(meta.tags) ? meta.tags.filter((t): t is string => typeof t === 'string') : [],
      actions: [],
    }
    for (const a of s.actions) {
      const known = inFile.get(a.label)
      const m = a.metadata ?? {}
      story.actions.push({
        id: a.id,
        nodeId: a.id,
        key: a.label,
        title: text(known?.el.action) ?? text(m.intent) ?? text(m.action) ?? a.label,
        status: a.status,
        // The file's own word when there is a file: the graph keeps the claim of the first save.
        claimed: text(known?.el.status) ?? text(m.claimed_status),
        left: !known && inFile.size > 0,
        pagePath: text(known?.page.path),
        storyId: s.id,
        storyTitle: story.title,
        ...fromFile(known?.el ?? {}),
        lastVerified: text(known?.el.last_verified) ?? text(m.last_verified),
        expected: expectedLines(known?.el.expected_outcome ?? m.expected_outcome),
        raw: { ...m, ...(known ? { map_file: known.el } : {}) },
      })
    }
    story.actions.sort(byWorst)
    actions.push(...story.actions)
    return story
  })

  const seen = new Set(actions.map((a) => a.key))
  for (const [key, { page, el }] of inFile) {
    if (seen.has(key)) continue
    const storyId = text(el.user_story) ?? text(page.user_story)
    actions.push({
      id: key,
      nodeId: null,
      key,
      title: text(el.action) ?? String(el.id),
      status: null,
      claimed: text(el.status),
      left: false,
      pagePath: text(page.path),
      storyId: null,
      storyTitle: storyId ? (named.get(storyId) ?? null) : null,
      ...fromFile(el),
      lastVerified: text(el.last_verified),
      expected: expectedLines(el.expected_outcome),
      raw: el,
    })
  }

  const worst = (s: Story) => (s.actions[0] ? rankOf(s.actions[0]) : ORDER.length)
  return {
    stories: stories.map((s, i) => ({ s, i })).sort((a, b) => worst(a.s) - worst(b.s) || a.i - b.i).map((x) => x.s),
    actions: [...new Map(actions.map((a) => [a.id, a])).values()].sort(byWorst),
  }
}

export interface PageOfActions {
  path: string
  actions: MapAction[]
}

/** The actions page by page, the page with the worst action first. */
export function actionsByPage(actions: readonly MapAction[]): PageOfActions[] {
  const by = new Map<string, MapAction[]>()
  for (const a of actions) {
    const path = a.pagePath ?? NO_PAGE
    by.set(path, [...(by.get(path) ?? []), a])
  }
  return [...by].map(([path, rows]) => ({ path, actions: [...rows].sort(byWorst) }))
    .sort((a, b) => Number(a.path === NO_PAGE) - Number(b.path === NO_PAGE) || rankOf(a.actions[0]!) - rankOf(b.actions[0]!) || a.path.localeCompare(b.path))
}

/** @internal Exported for tests. Where actions stand that the current map file does not have. */
export const NO_PAGE = 'No longer in the map file'

export type StoryFilter = 'all' | 'open' | 'regressed'

export const STORY_FILTERS: Array<{ id: StoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Not proven' },
  { id: 'regressed', label: 'Stopped working' },
]

/** "All" keeps a story with no action linked yet too (outside review §4.11). */
export function storiesFor(stories: readonly Story[], filter: StoryFilter): Story[] {
  if (filter === 'all') return [...stories]
  return stories.filter((s) => s.actions.some((a) => (filter === 'open' ? a.status !== 'verified' : a.status === 'regressed')))
}

/** The one state a story stands for: its worst action's, with how many share it. */
export function storyStanding(story: Story): { mark: RunStatus; label: string } {
  const first = story.actions[0]
  if (!first) return { mark: 'idle', label: 'No actions yet' }
  const { mark, many } = statusWord(first.status)
  const same = story.actions.filter((a) => rankOf(a) === rankOf(first)).length
  if (first.status === 'verified') return { mark, label: same === 1 ? 'Its action is proven by a test' : `All ${same} proven by a test` }
  return { mark, label: `${same} ${many}` }
}

export const isBroken = (story: Story): boolean => story.actions[0] !== undefined && statusWord(story.actions[0].status).mark === 'failed'

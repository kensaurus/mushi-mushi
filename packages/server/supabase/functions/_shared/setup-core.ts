/**
 * FILE: packages/server/supabase/functions/_shared/setup-core.ts
 * PURPOSE: One prompt setup, the part every app shares (ADR 0170): an AI agent
 *          proposes settings, a person sees before and after and presses once,
 *          and one undo puts everything back.
 *
 * Pure functions and no imports, on purpose: this file is meant to move into a
 * package of its own once a second app runs on it. The app brings its list of
 * settings, their values now, and the saving; it also has to prove that a
 * person pressed, which no pure function can.
 *
 *   checkPlan(settings, now, input)  what an agent sent, checked and tidied; changes nothing
 *   pressPlan(settings, rows, now, only?)  what the press writes; a setting changed since is left alone
 *   undoPlan(settings, rows, now)    what the undo writes; what the person changed since is left alone
 */

export type SetupValue = string | boolean | string[]

export interface SetupSetting {
  id: string
  group: string
  /** The setting's name as the person sees it. */
  what: string
  /** What it does, for the agent. */
  does: string
  type: 'switch' | 'choice' | 'text' | 'list'
  choices?: readonly string[]
  /** text: letters; list: letters of one item. */
  max?: number
  /** list: how many items. */
  items?: number
  /** Tidies a text and refuses it with null; `expects` says what it takes. */
  tidy?: (value: string) => string | null
  expects?: string
}

export type SetupRowState = 'set' | 'out' | 'changed' | 'back' | 'kept'

export interface SetupRow {
  set: string
  what: string
  was: SetupValue
  to: SetupValue
  why: string
  /** After the press: set, left out by the person, or changed since the plan. After the undo: back, or kept. */
  state?: SetupRowState
}

export interface SetupPlan {
  /** What the person asked for, in their own words. */
  wish: string
  rows: SetupRow[]
  /** Settings the agent named that already have that value. */
  already: string[]
}

export class SetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SetupError'
  }
}

export const SETUP_MAX_CHANGES = 40
const WISH_MAX = 500
const WHY_MAX = 240

const oneLine = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''

export function sameValue(a: SetupValue | undefined, b: SetupValue | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** One value by its setting's rules. Refuses instead of cutting, so nobody approves a text that is saved shorter. */
function fit(s: SetupSetting, v: unknown): SetupValue {
  const bad = (expects: string) => new SetupError(`${s.id}: ${s.expects ?? expects}`)
  switch (s.type) {
    case 'switch':
      if (typeof v !== 'boolean') throw bad('true or false')
      return v
    case 'choice':
      if (typeof v !== 'string' || !s.choices?.includes(v)) throw bad(`one of ${(s.choices ?? []).join(', ')}`)
      return v
    case 'text': {
      const max = s.max ?? 200
      const text = oneLine(v, max + 1)
      if (typeof v !== 'string' || text.length > max) throw bad(`a text of at most ${max} letters`)
      const tidied = s.tidy ? s.tidy(text) : text
      if (tidied === null) throw bad(`a text of at most ${max} letters`)
      return tidied
    }
    case 'list': {
      const max = s.max ?? 200
      const items = s.items ?? 10
      const expects = `a list of at most ${items} texts, each at most ${max} letters`
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw bad(expects)
      const list = [...new Set(v.map((x) => oneLine(x, max + 1)).filter(Boolean))]
      if (list.length > items || list.some((x) => x.length > max)) throw bad(expects)
      return list
    }
  }
}

/** Check what an agent sent. One bad value refuses the whole plan and names the setting. Changes nothing. */
export function checkPlan(settings: readonly SetupSetting[], now: Record<string, SetupValue>, input: unknown): SetupPlan {
  const body = (input && typeof input === 'object' ? input : {}) as { wish?: unknown; changes?: unknown }
  const wish = oneLine(body.wish, WISH_MAX)
  if (!wish) throw new SetupError('wish: what the person asked for, in their own words')
  if (!Array.isArray(body.changes) || body.changes.length === 0 || body.changes.length > SETUP_MAX_CHANGES) {
    throw new SetupError(`changes: a list of 1 to ${SETUP_MAX_CHANGES} { set, to, why }`)
  }
  const rows: SetupRow[] = []
  const already: string[] = []
  const seen = new Set<string>()
  for (const raw of body.changes as unknown[]) {
    const change = (raw && typeof raw === 'object' ? raw : {}) as { set?: unknown; to?: unknown; why?: unknown }
    const id = typeof change.set === 'string' ? change.set : ''
    const setting = settings.find((s) => s.id === id)
    if (!setting) throw new SetupError(`${id.slice(0, 60) || 'set'}: not a setting that can be set up this way. Read the list of settings first.`)
    if (seen.has(id)) throw new SetupError(`${id}: twice in one plan`)
    seen.add(id)
    const to = fit(setting, change.to)
    if (sameValue(now[id], to)) already.push(id)
    else rows.push({ set: id, what: setting.what, was: now[id]!, to, why: oneLine(change.why, WHY_MAX) })
  }
  if (rows.length === 0) throw new SetupError(`Everything in this plan is set that way already: ${already.join(', ')}.`)
  return { wish, rows, already }
}

/** What to write when the person presses, for the rows they left in. */
export function pressPlan(
  rows: readonly SetupRow[],
  now: Record<string, SetupValue>,
  only?: readonly string[],
): { rows: SetupRow[]; write: Record<string, SetupValue> } {
  const write: Record<string, SetupValue> = {}
  const done = rows.map((row): SetupRow => {
    if (only && !only.includes(row.set)) return { ...row, state: 'out' }
    if (!(row.set in now) || !sameValue(now[row.set], row.was)) return { ...row, state: 'changed' }
    write[row.set] = row.to
    return { ...row, state: 'set' }
  })
  return { rows: done, write }
}

/** What to write when the person presses undo: every row that was set, except what was changed since. */
export function undoPlan(rows: readonly SetupRow[], now: Record<string, SetupValue>): { rows: SetupRow[]; write: Record<string, SetupValue> } {
  const write: Record<string, SetupValue> = {}
  const done = rows.map((row): SetupRow => {
    if (row.state !== 'set') return { ...row }
    if (!(row.set in now) || !sameValue(now[row.set], row.to)) return { ...row, state: 'kept' }
    write[row.set] = row.was
    return { ...row, state: 'back' }
  })
  return { rows: done, write }
}

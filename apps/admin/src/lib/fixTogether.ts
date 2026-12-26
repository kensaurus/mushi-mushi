/**
 * FILE: apps/admin/src/lib/fixTogether.ts
 * PURPOSE: "Fix selected together" (ADR 0111): several findings, one pull
 *          request. The call, and the result panel's words: what went in (one
 *          line per pull request), what was skipped and why, the split.
 */

import { apiFetchMutate } from './supabase'
import { fixAgentKind } from './fixAgentName'

/** Most findings one request takes (the server's TOGETHER_MAX_SELECTED). */
export const FIX_TOGETHER_MAX = 20

interface FixTogetherGroup {
  leadReportId: string
  reportIds: string[]
  dispatchId?: string
}

interface FixTogetherSkip {
  reportId: string
  code: 'not_found' | 'closed' | 'not_fixable' | 'already_fixing' | 'no_repo' | 'different_repo' | 'confirm_first'
  reason: string
}

export interface FixTogetherResult {
  via: 'worker' | 'cloud'
  /** `mine` false: a teammate's machine runs the lane (the app's lanes, 2026-12-10). Absent from an older server: yours. */
  lane: { id: string; name: string; mine?: boolean } | null
  /**
   * Who runs a cloud fix: the app's fix agent as the server resolved it (`claude_code`,
   * `cursor_cloud`, `github_cloud_agent`, ...). Null for a worker lane, and from an older server.
   */
  agent: string | null
  groups: FixTogetherGroup[]
  skipped: FixTogetherSkip[]
  splitReason: string | null
  notStarted: Array<{ reportIds: string[]; reason: string }>
}

export type FixTogetherVia = 'auto' | 'worker' | 'cloud'

export async function startFixTogether(
  projectId: string,
  reportIds: readonly string[],
  opts: { via?: FixTogetherVia; laneId?: string | null } = {},
): Promise<{ ok: true; data: FixTogetherResult } | { ok: false; message: string }> {
  const res = await apiFetchMutate<FixTogetherResult>(`/v1/admin/projects/${encodeURIComponent(projectId)}/fixes/together`, {
    method: 'POST',
    body: JSON.stringify({ reportIds: [...reportIds].slice(0, FIX_TOGETHER_MAX), via: opts.via ?? 'auto', ...(opts.laneId ? { laneId: opts.laneId } : {}) }),
  })
  if (!res.ok || !res.data) return { ok: false, message: res.error?.message ?? 'The fix could not start. Try again.' }
  const d = res.data as Partial<FixTogetherResult>
  return {
    ok: true,
    data: {
      via: d.via === 'worker' ? 'worker' : 'cloud',
      lane: d.lane ?? null,
      agent: typeof d.agent === 'string' && d.agent ? d.agent : null,
      groups: Array.isArray(d.groups) ? d.groups : [],
      skipped: Array.isArray(d.skipped) ? d.skipped : [],
      splitReason: d.splitReason ?? null,
      notStarted: Array.isArray(d.notStarted) ? d.notStarted : [],
    },
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Where a cloud fix runs, by the app's fix agent (fix-agent-choice.ts on the server). Null for an
 * agent this list does not know, or none: the line then says nothing about where rather than guess.
 */
const CLOUD_AGENTS: ReadonlySet<string> = new Set(['claude_code', 'rest_fix_worker', 'llm', 'cursor_cloud', 'github_cloud_agent'])

/**
 * Where a cloud fix runs for this agent, by the agent's one name (lib/fixAgentName; walk r9 NEW 10:
 * this list said "Mushi cloud" and "Cursor" where the attempt rows said other names); null for an
 * unknown agent or none.
 */
export function cloudAgentLabel(agent: string | null | undefined): string | null {
  return agent && CLOUD_AGENTS.has(agent) ? fixAgentKind({ agent }) : null
}

/** The app's fix agent (GET /v1/admin/projects/:id/fix-agent), read before a fix starts. */
export function fixAgentPath(projectId: string): string {
  return `/v1/admin/projects/${encodeURIComponent(projectId)}/fix-agent`
}

/** The cloud choice in a "who fixes it" picker: the app's agent, or a neutral name when unknown. */
export function cloudChoiceLabel(agent: string | null | undefined): string {
  return cloudAgentLabel(agent) ?? 'Cloud agent'
}

/** Who fixes them, in plain words. Null when the server did not say (an older server). @internal Exported for tests. */
function fixTogetherWhere(r: Pick<FixTogetherResult, 'via' | 'lane' | 'agent'>): string | null {
  if (r.via === 'worker') return r.lane ? `${r.lane.mine === false ? "the team's worker lane" : 'your worker lane'} ${r.lane.name}` : null
  return cloudAgentLabel(r.agent)
}

/** ", on <where>" or nothing. */
const onWhere = (r: Pick<FixTogetherResult, 'via' | 'lane' | 'agent'>): string => {
  const where = fixTogetherWhere(r)
  return where ? `, on ${where}` : ''
}

/** The result panel's one status line. */
export function fixTogetherHeadline(r: FixTogetherResult): string {
  const went = r.groups.reduce((n, g) => n + g.reportIds.length, 0)
  if (r.groups.length === 0) {
    return r.notStarted.length ? 'Nothing started. See why below.' : 'Nothing could go in. See why below.'
  }
  const prs = r.groups.length === 1 ? 'One pull request' : `${r.groups.length} pull requests`
  const skipped = r.skipped.length ? ` ${plural(r.skipped.length, 'finding')} skipped.` : ''
  return `${prs} for ${plural(went, 'finding')}${onWhere(r)}.${skipped}`
}

export interface FixTogetherRow {
  reportId: string
  title: string
  outcome: 'started' | 'skipped' | 'failed'
  detail: string
}

/** One row per selected finding, in pull request order, then the skipped and not started ones. */
export function fixTogetherRows(r: FixTogetherResult, titleOf: (id: string) => string): FixTogetherRow[] {
  const rows: FixTogetherRow[] = []
  const many = r.groups.length > 1
  r.groups.forEach((g, i) => {
    const pr = many ? `Pull request ${i + 1} of ${r.groups.length}` : 'The pull request'
    for (const id of g.reportIds) {
      const others = g.reportIds.length - 1
      rows.push({ reportId: id, title: titleOf(id), outcome: 'started', detail: others ? `${pr}, with ${plural(others, 'other finding')}.` : `${pr}, on its own.` })
    }
  })
  for (const s of r.skipped) rows.push({ reportId: s.reportId, title: titleOf(s.reportId), outcome: 'skipped', detail: s.reason })
  for (const n of r.notStarted) for (const id of n.reportIds) rows.push({ reportId: id, title: titleOf(id), outcome: 'failed', detail: n.reason })
  return rows
}

/** What happens next, once something started. */
export function fixTogetherNext(r: FixTogetherResult): string | null {
  if (r.groups.length === 0) return null
  const runner = fixTogetherWhere(r)
  const where = r.via === 'worker'
    ? `${r.lane?.mine === false ? 'That worker' : 'Your worker'} takes it after what it is working on now.`
    : runner ? `${runner} starts it now.` : 'It starts now.'
  return `${where} Each finding shows the pull request on its page and on Fixes. When it merges, every finding in it is marked fixed; if it closes without merging, they all go back to open.`
}

/** Longest text a person can send a coding agent (person-answer.ts PERSON_ANSWER_MAX and PERSON_NOTE_MAX). */
export const AGENT_WORDS_MAX = 8000

export type AskRunner = 'cursor_cloud' | 'worker' | 'builtin'

/** GET .../fixes/:fixId/ask-options (fix-ask.ts): what "Ask for changes" offers on this fix. */
export interface AskOptions {
  /** False: this app's agents cannot add to an open pull request yet. */
  continues: boolean
  /** Why no agent changes this pull request or does it again: then there is no other way to offer. */
  refused?: string
  runner?: AskRunner
  builtin?: boolean
  lanes?: Array<{ id: string; name: string; ready: boolean }>
  laneId?: string | null
  /** The Cursor account that paid for the fix. */
  startWith?: string | null
  repoId?: string | null
}

export const askOptionsPath = (projectId: string, fixId: string) =>
  `/v1/admin/projects/${encodeURIComponent(projectId)}/fixes/${encodeURIComponent(fixId)}/ask-options`

/** "Ask for changes" that continues the pull request (MB-007). It never closes it. */
export async function askForChanges(
  projectId: string,
  body: { fixId: string; answer: string; runner: AskRunner; laneId?: string; cursorKeyId?: string },
): Promise<{ ok: true; lane: string | null } | { ok: false; message: string; startOver: boolean }> {
  const res = await apiFetchMutate<{ lane: { name: string } | null }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/fixes/ask`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  if (res.ok && res.data) return { ok: true, lane: res.data.lane?.name ?? null }
  return { ok: false, message: res.error?.message ?? 'Your changes were not sent. Your text is still in the box.', startOver: res.error?.startOver === true }
}

export interface FixRedoResult extends FixTogetherResult {
  /** The pull request Mushi closed to redo the fix. */
  replaced: { number: number; url: string } | null
}

/**
 * Start over (2026-12-05): close the fix's open pull request and do
 * the fix again, for the same reports, with what the person wants changed.
 * `via: 'auto'` goes back to the worker lane that made it.
 */
export async function startFixRedo(
  projectId: string,
  fixId: string,
  answer: string,
  opts: { via?: FixTogetherVia; cursorKeyId?: string } = {},
): Promise<{ ok: true; data: FixRedoResult } | { ok: false; message: string }> {
  const res = await apiFetchMutate<FixRedoResult>(`/v1/admin/projects/${encodeURIComponent(projectId)}/fixes/redo`, {
    method: 'POST',
    body: JSON.stringify({ fixId, answer, via: opts.via ?? 'auto', ...(opts.cursorKeyId ? { cursorKeyId: opts.cursorKeyId } : {}) }),
  })
  if (!res.ok || !res.data) return { ok: false, message: res.error?.message ?? 'The fix could not start again. Your text is still in the box.' }
  const d = res.data as Partial<FixRedoResult>
  return {
    ok: true,
    data: {
      via: d.via === 'worker' ? 'worker' : 'cloud',
      lane: d.lane ?? null,
      agent: typeof d.agent === 'string' && d.agent ? d.agent : null,
      groups: Array.isArray(d.groups) ? d.groups : [],
      skipped: Array.isArray(d.skipped) ? d.skipped : [],
      splitReason: d.splitReason ?? null,
      notStarted: Array.isArray(d.notStarted) ? d.notStarted : [],
      replaced: d.replaced ?? null,
    },
  }
}

/** The result line after Start over: what closed, what started, where. */
export function fixRedoHeadline(r: FixRedoResult): string {
  const closed = r.replaced ? `Pull request #${r.replaced.number} closed. ` : ''
  const went = r.groups.reduce((n, g) => n + g.reportIds.length, 0)
  if (r.groups.length === 0) return `${closed}Nothing started again: ${[...r.skipped.map((s) => s.reason), ...r.notStarted.map((n) => n.reason)][0] ?? 'see the report.'}`
  return `${closed}Redoing it with your changes for ${plural(went, 'finding')}${onWhere(r)}.`
}

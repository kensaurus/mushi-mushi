/**
 * FILE: apps/admin/src/lib/ciEventFold.ts
 * PURPOSE: One CI row per pushed commit in a fix's timeline (r8 walk #27). Every check_run webhook
 *          is its own fix_events row, so report 17d139cb listed "Standalone example (published
 *          packages) ↗" 14 times, each a "CI queued" or "CI success" row linking to the same
 *          checks page. Between two commits only each check's latest state matters: those fold
 *          into one row ("9 checks passed") that names each check once and links once.
 *          Pure, so the wording is tested.
 */

import type { FixTimelineEvent } from '../components/FixGitGraph'

const isCi = (e: FixTimelineEvent) => e.kind === 'ci_started' || e.kind === 'ci_resolved'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** One check's latest event in a commit window: failed, running, else passed. */
function bucket(e: FixTimelineEvent): 'fail' | 'pending' | 'ok' {
  if (e.status === 'fail') return 'fail'
  if (e.status === 'pending' || e.kind === 'ci_started') return 'pending'
  return 'ok'
}

/** One row for a commit window's checks; a window with a single event keeps that event. */
function fold(window: FixTimelineEvent[]): FixTimelineEvent {
  // Events arrive oldest first: the last one per check name is its state now.
  const latest = new Map<string, FixTimelineEvent>()
  for (const e of window) latest.set(e.detail?.trim() || e.label, e)
  const checks = [...latest.entries()]
  if (window.length === 1) return window[0]!
  const failed = checks.filter(([, e]) => bucket(e) === 'fail').map(([n]) => n)
  const running = checks.filter(([, e]) => bucket(e) === 'pending').map(([n]) => n)
  const passed = checks.filter(([, e]) => bucket(e) === 'ok').map(([n]) => n)
  const total = checks.length
  const label = failed.length
    ? `${failed.length} of ${plural(total, 'check')} failed`
    : running.length
      ? `${running.length} of ${plural(total, 'check')} still running`
      : total === 1
        ? window[window.length - 1]!.label
        : `${plural(total, 'check')} passed`
  return {
    kind: running.length ? 'ci_started' : 'ci_resolved',
    at: window[window.length - 1]!.at,
    label,
    // Failed first, then running, then passed: each check named once.
    detail: [...failed, ...running, ...passed].join(', '),
    status: failed.length ? 'fail' : running.length ? 'pending' : 'ok',
  }
}

/**
 * The timeline with each commit window's CI events folded into one row, placed where the window's
 * last CI event was. A new commit starts a new window; every other event stays where it is.
 */
export function foldCiEvents(events: readonly FixTimelineEvent[]): FixTimelineEvent[] {
  const windows: Array<{ events: FixTimelineEvent[]; last: number }> = []
  let open = false
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!
    if (e.kind === 'commit') open = false
    if (!isCi(e)) continue
    if (!open) {
      windows.push({ events: [], last: i })
      open = true
    }
    const w = windows[windows.length - 1]!
    w.events.push(e)
    w.last = i
  }
  const foldAt = new Map(windows.map((w) => [w.last, w.events]))
  const out: FixTimelineEvent[] = []
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!
    if (!isCi(e)) out.push(e)
    else if (foldAt.has(i)) out.push(fold(foldAt.get(i)!))
  }
  return out
}

import { describe, expect, it } from 'vitest'
import { foldCiEvents } from './ciEventFold'
import type { FixTimelineEvent } from '../components/FixGitGraph'

const ci = (at: string, check: string, state: 'queued' | 'success' | 'failure' | 'cancelled'): FixTimelineEvent =>
  state === 'queued'
    ? { kind: 'ci_started', at, label: 'CI queued', detail: check, status: 'pending' }
    : { kind: 'ci_resolved', at, label: `CI ${state}`, detail: check, status: state === 'success' ? 'ok' : 'fail' }
const ev = (kind: FixTimelineEvent['kind'], at: string, label: string): FixTimelineEvent => ({ kind, at, label, status: 'ok' })

const STANDALONE = 'Standalone example (published packages)'

/** Report 17d139cb's timeline (r8 walk #27), two commits' worth. */
const walk: FixTimelineEvent[] = [
  ev('branch', '11:07', 'Branch created'),
  ci('11:19a', 'Gitleaks', 'queued'),
  ci('11:19b', STANDALONE, 'queued'),
  ev('pr_opened', '11:19c', 'Draft PR opened by cloud agent'),
  ci('11:19d', 'Gitleaks', 'success'),
  ci('11:20', STANDALONE, 'success'),
  ev('reviewed', '11:23', 'GPT review: hold'),
  ev('commit', '11:33', 'Commit 628e053'),
  ci('11:34a', 'Build & Test', 'queued'),
  ci('11:34b', STANDALONE, 'queued'),
  ci('11:34c', 'Build & Test', 'cancelled'),
  ci('11:34d', STANDALONE, 'success'),
  ev('followup', '11:46', 'Follow-up dispatched'),
  ci('11:49', 'Build & Test', 'success'),
]

describe('foldCiEvents', () => {
  it('names each check once per commit, with its latest state (r8 walk #27: "Standalone example" ×14)', () => {
    const out = foldCiEvents(walk)
    const ciRows = out.filter((e) => e.kind === 'ci_started' || e.kind === 'ci_resolved')
    // One CI row per commit window, not one per webhook.
    expect(ciRows).toHaveLength(2)
    expect(ciRows.map((e) => e.label)).toEqual(['2 checks passed', '2 checks passed'])
    expect(out.filter((e) => e.detail?.includes(STANDALONE))).toHaveLength(2)
    // A check cancelled and then re-run green counts by its latest run.
    expect(ciRows[1]).toMatchObject({ status: 'ok', at: '11:49', detail: `Build & Test, ${STANDALONE}` })
    // Other events stay where they were.
    expect(out.map((e) => e.kind)).toEqual(['branch', 'pr_opened', 'ci_resolved', 'reviewed', 'commit', 'followup', 'ci_resolved'])
  })

  it('a failed or running check leads the row and its status', () => {
    const failed = foldCiEvents([ci('1', 'Gitleaks', 'success'), ci('2', 'Build & Test', 'failure'), ci('3', 'Lint', 'queued')])
    expect(failed).toEqual([{ kind: 'ci_started', at: '3', label: '1 of 3 checks failed', detail: 'Build & Test, Lint, Gitleaks', status: 'fail' }])
    const running = foldCiEvents([ci('1', 'Gitleaks', 'success'), ci('2', 'Lint', 'queued')])
    expect(running[0]).toMatchObject({ kind: 'ci_started', label: '1 of 2 checks still running', status: 'pending' })
  })

  it('a lone CI event is left as it is', () => {
    const one = { kind: 'ci_resolved' as const, status: 'fail' as const, label: 'CI failure', at: 't0' }
    expect(foldCiEvents([one])).toEqual([one])
  })
})

/**
 * FILE: apps/admin/src/components/lessons/PatternRows.tsx
 * PURPOSE: Recurring patterns as rows on one time line: from the first to the last report of each, with
 *          its number of reports beside the bar. The bar says when, not how often in between: the data
 *          has the two days only. Identical young patterns without a name share one row and get no bar.
 */

import { Btn, RelativeTime } from '../ui'
import { SpanBar } from '../signal/SpanBar'
import { StatusMark, STATUS_INK, type RunStatus } from '../signal/StatusMark'
import { spanScale } from '../../lib/spanScale'
import { consoleDate, pluralizeWithCount } from '../../lib/format'
import { groupClusters, groupedClustersLabel } from '../../lib/lessonsView'

export interface Cluster {
  id: string
  project_id: string
  cluster_size: number
  severity_distribution: Record<string, number>
  first_seen_at: string
  last_seen_at: string
  status: 'candidate' | 'promoted' | 'retired'
  name: string | null
  summary: string | null
  suggested_rule: string | null
  judge_coherence_score: number | null
}

/** Promote can only succeed with 3+ reports and a suggested rule to promote. */
function canPromote(c: Cluster): boolean {
  return c.status === 'candidate' && c.cluster_size >= 3 && !!c.suggested_rule
}

function patternState(c: Cluster): { status: RunStatus; word: string } {
  if (c.status === 'promoted') return { status: 'passed', word: 'Rule in use' }
  if (c.status === 'retired') return { status: 'cancelled', word: 'Retired' }
  if (canPromote(c)) return { status: 'waiting', word: 'Ready to promote' }
  return { status: 'idle', word: c.cluster_size >= 3 ? 'No rule suggested yet' : 'Still growing' }
}

// mushi-mushi-allowlist: the pattern, its time line, its reports, its state, its button
const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2 @3xl:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_5rem_10rem_6.5rem]'

export function PatternRows({ clusters, promoting, onPromote }: { clusters: readonly Cluster[]; promoting: string | null; /** Absent for who may not change the app. */ onPromote?: (c: Cluster) => void }) {
  if (clusters.length === 0) return null
  const items = groupClusters(clusters)
  const singles = items.flatMap((i) => (i.kind === 'single' ? [i.cluster] : []))
  const scale = spanScale(singles.map((c) => ({ first: c.first_seen_at, last: c.last_seen_at })), Date.now())
  const most = Math.max(1, ...singles.map((c) => c.cluster_size))
  // One filled button in the list: the first pattern that is ready.
  const firstReady = clusters.find(canPromote)
  const weight = (c: Cluster) => (c === firstReady ? 'primary' : 'ghost')

  return (
    <div className="@container">
      {scale ? (
        <div className={`${ROW} hidden text-xs text-fg-secondary @3xl:grid`} data-testid="pattern-scale">
          <span />
          <span className="flex justify-between"><span>{consoleDate(scale.from)}</span><span>today</span></span>
        </div>
      ) : null}
      <ul className="divide-y divide-rule-subtle border-t border-rule-subtle">
        {items.map((item) => {
          if (item.kind === 'group') {
            return (
              // The label says "still growing"; no mark repeats it.
              <li key={item.key} className={ROW} data-testid="lessons-cluster-group">
                <span className="min-w-0 text-sm text-fg-secondary @3xl:col-span-3">{groupedClustersLabel(item.clusters.length, item.size)}</span>
                <span className="whitespace-nowrap text-sm text-fg-secondary @3xl:col-span-2">Last seen <RelativeTime value={item.lastSeenAt} /></span>
              </li>
            )
          }
          const c = item.cluster
          const state = patternState(c)
          const reports = pluralizeWithCount(c.cluster_size, 'report')
          return (
            <li key={c.id} className={`${ROW} hover:bg-surface-hover`} data-testid="pattern-row">
              <div className="col-span-2 min-w-0 @3xl:col-span-1">
                <p className="text-sm font-semibold text-fg" data-testid="pattern-name">{c.name ?? <span className="font-normal text-fg-secondary">Unnamed pattern</span>}</p>
                {c.suggested_rule ? (
                  <p className="line-clamp-2 text-sm text-fg-secondary" title={c.suggested_rule} data-testid="suggested-rule">{c.suggested_rule}</p>
                ) : (
                  <p className="text-sm text-fg-secondary">A rule is suggested once a few more reports arrive.</p>
                )}
              </div>
              {scale ? (
                <SpanBar
                  span={{ first: c.first_seen_at, last: c.last_seen_at }}
                  scale={scale}
                  weight={c.cluster_size / most}
                  label={`${reports}, from ${consoleDate(c.first_seen_at)} to ${consoleDate(c.last_seen_at)}`}
                />
              ) : <span />}
              <span className="whitespace-nowrap text-right text-sm font-semibold tabular-nums text-fg">{reports}</span>
              <span className="text-sm">
                <span className={`flex items-center gap-1.5 whitespace-nowrap ${STATUS_INK[state.status]}`}><StatusMark status={state.status} />{state.word}</span>
                <span className="text-fg-secondary">Last seen <RelativeTime value={c.last_seen_at} /></span>
              </span>
              <span className="text-right">
                {onPromote && canPromote(c) ? (
                  <Btn kind="save" size="sm" variant={weight(c)} loading={promoting === c.id} disabled={promoting !== null} onClick={() => onPromote(c)}>
                    Promote
                  </Btn>
                ) : null}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

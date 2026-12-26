/**
 * FILE: apps/admin/src/components/intelligence/ModernizationFindings.tsx
 * PURPOSE: Pending Library Modernization findings with dispatch + dismiss.
 */

import { Link } from 'react-router-dom'
import { Card, Btn, Badge, RelativeTime, EmptyState } from '../ui'
import { SEVERITY_TONE, type ModernizationFinding } from './types'

interface Props {
  findings: ModernizationFinding[]
  dispatchingId: string | null
  projectName: string | null
  loading?: boolean
  /** `group: 'minor'` sends every pending minor/patch bump of the finding's repo as one report. */
  onDispatch: (id: string, group?: 'minor') => void
  onDismiss: (id: string) => void
  /** False for a viewer: the upgrades are there to read. */
  mayChange: boolean
}

/** Findings grouped by library, in first-seen order. */
function groupByDep(findings: ModernizationFinding[]): Array<[string, ModernizationFinding[]]> {
  const groups = new Map<string, ModernizationFinding[]>()
  for (const f of findings) {
    const list = groups.get(f.dep_name)
    if (list) list.push(f)
    else groups.set(f.dep_name, [f])
  }
  return [...groups.entries()]
}

export function ModernizationFindings({
  findings,
  dispatchingId,
  projectName,
  loading,
  onDispatch,
  onDismiss,
  mayChange,
}: Props) {
  if (loading) return null

  if (findings.length === 0) {
    return (
      <EmptyState
        title="No pending dependency upgrades"
        description={
          projectName
            ? `${projectName} has no open modernization findings. The weekly library-modernizer cron scans manifests and opens findings here.`
            : 'The weekly library-modernizer cron scans dependency manifests and surfaces upgrade recommendations here.'
        }
        hints={[
          '"Start a fix" files a report for the upgrade, then sends it to a fix agent',
          'Minor bumps of one repo can go together as one report',
          'Started fixes appear on the Fixes page',
        ]}
      />
    )
  }

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-edge-subtle px-3 py-2">
        <h3 className="text-xs font-semibold text-fg-secondary">
          Library modernization
          <Badge tone="warn" className="ml-2">{findings.length}</Badge>
        </h3>
        <span className="text-2xs text-fg-faint">Weekly cron · Firecrawl-augmented</span>
      </div>
      {/* text walls round 3 (owner, 2026-12-15): findings for the same library are one row with a
          count; each finding is one line of marks, and the AI's rationale opens per finding ("Why"). */}
      <ul className="divide-y divide-edge-subtle">
        {groupByDep(findings).map(([dep, group]) => (
          <li key={dep} className="px-3 py-2" data-testid="modernization-group">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-fg">{dep}</span>
              {group.length > 1 && (
                <span className="rounded-sm border border-edge-subtle px-1 text-2xs tabular-nums text-fg-secondary">× {group.length}</span>
              )}
            </div>
            <ul className="space-y-1">
              {group.map((f) => (
                <li key={f.id} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-2xs text-fg-faint">
                      <Badge className={SEVERITY_TONE[f.severity]}>{f.severity}</Badge>
                      {f.current_version && f.suggested_version && (
                        <span className="text-fg-muted">
                          {f.current_version} → {f.suggested_version}
                        </span>
                      )}
                      {f.manifest_path && <code>{f.manifest_path}</code>}
                      <RelativeTime value={f.detected_at} />
                      {f.changelog_url && (
                        <a href={f.changelog_url} target="_blank" rel="noreferrer" className="underline hover:text-fg-secondary">
                          changelog
                        </a>
                      )}
                    </div>
                    <details className="text-2xs text-fg-secondary">
                      <summary className="cursor-pointer select-none text-fg-faint hover:text-fg-secondary">Why</summary>
                      <p className="mt-0.5 max-w-prose leading-relaxed">{f.summary}</p>
                    </details>
                  </div>
                  {mayChange ? <div className="flex shrink-0 gap-2">
                    <Btn kind="fix"
                      size="sm"
                      variant="ghost"
                      onClick={() => onDispatch(f.id)}
                      disabled={dispatchingId === f.id}
                      loading={dispatchingId === f.id}
                      title={f.related_report_id ? 'Start a fix' : 'Files a report for this upgrade, then starts a fix'}
                    >
                      Start a fix
                    </Btn>
                    {f.severity === 'minor' && !f.related_report_id && (
                      <Btn kind="fix"
                        size="sm"
                        variant="ghost"
                        onClick={() => onDispatch(f.id, 'minor')}
                        disabled={dispatchingId === f.id}
                        title="One report and one fix for every pending minor or patch bump in this repo"
                      >
                        Bump all minor
                      </Btn>
                    )}
                    <Btn kind="save" glyph="cross" size="sm" variant="cancel" onClick={() => onDismiss(f.id)}>
                      Dismiss
                    </Btn>
                  </div> : null}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <div className="border-t border-edge-subtle bg-surface-raised/30 px-3 py-2 text-2xs text-fg-faint">
        Started fixes show on <Link to="/fixes" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">Fixes</Link>.
      </div>
    </Card>
  )
}

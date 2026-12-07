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
}

export function ModernizationFindings({
  findings,
  dispatchingId,
  projectName,
  loading,
  onDispatch,
  onDismiss,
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
      <ul className="divide-y divide-edge-subtle">
        {findings.map((f) => (
          <li key={f.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <Badge className={SEVERITY_TONE[f.severity]}>{f.severity}</Badge>
                <span className="font-mono text-xs font-medium text-fg">{f.dep_name}</span>
                {f.current_version && f.suggested_version && (
                  <span className="font-mono text-2xs text-fg-muted">
                    {f.current_version} → {f.suggested_version}
                  </span>
                )}
              </div>
              <p className="text-2xs leading-relaxed text-fg-secondary">{f.summary}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-2xs text-fg-faint">
                <RelativeTime value={f.detected_at} />
                {f.changelog_url && (
                  <>
                    <span aria-hidden>·</span>
                    <a
                      href={f.changelog_url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline hover:text-fg-secondary"
                    >
                      changelog
                    </a>
                  </>
                )}
                {f.manifest_path && (
                  <>
                    <span aria-hidden>·</span>
                    <span className="font-mono">{f.manifest_path}</span>
                  </>
                )}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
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
            </div>
          </li>
        ))}
      </ul>
      <div className="border-t border-edge-subtle bg-surface-raised/30 px-3 py-2 text-2xs text-fg-faint">
        Started fixes show on <Link to="/fixes" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">Fixes</Link>.
      </div>
    </Card>
  )
}
